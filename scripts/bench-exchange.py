"""Selection and lossless filtering of one V2 exchange PCB. Never edit native storage."""
from collections import Counter, defaultdict
from hashlib import sha256
from io import BytesIO
import json
from pathlib import PurePosixPath
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def select(z, name=None):
    boards = json.loads(z.read("project.json"))["boards"]
    if name is None:
        check(len(boards) == 1, "BOARD_NAME_REQUIRED")
        name = next(iter(boards))
    check(name in boards, "BOARD_NOT_FOUND")
    board = boards[name]
    check(sum(b["pcb"] == board["pcb"] for b in boards.values()) == 1, "SHARED_PCB_DOCUMENT")
    return name, board, "PCB/"+board["pcb"]+".epcb"


def parse(payload):
    lines = payload.splitlines(keepends=True)
    rows = defaultdict(list)
    active = False
    indexed = []
    for i, raw in enumerate(lines):
        if not raw.strip():
            continue
        row = json.loads(raw.decode("utf-8-sig"))
        if row[0] == "DOCTYPE":
            active = row[1] == "PCB"
        if active:
            rows[row[0]].append(row)
            indexed.append((i, row))
    check(len(rows["DOCTYPE"]) == len(rows["CANVAS"]) == 1, "PCB_DOCUMENT_MISMATCH")
    physical = {r[1] for r in rows["LAYER_PHYS"]}
    check({1, 2} <= physical and not any(r[2] in ("SIGNAL","PLANE") and
          (r[1] in physical or r[4]) for r in rows["LAYER"]), "TWO_LAYER_PTH_ONLY")
    if "RULE_TEMPLATE" in rows:
        labels = rows["RULE_TEMPLATE"]
        check(len(labels)==1 and len(labels[0])==2 and isinstance(labels[0][1],str)
              and 0<len(labels[0][1].strip())<=256 and rows["RULE"], "UNSUPPORTED_RULE_TEMPLATE")
    if rows.get("FPC_FILL"):
        flex_regions(rows)
    check(not (set(rows) - PRESERVE - ROUTES - {"TEARDROP","CONNECT","POURED","RULE_SELECTOR"}),
          "UNKNOWN_PCB_RECORD")
    return lines, rows, indexed


# Only known, independently removable routing records are eligible. An unknown
# primitive, locked track or dangling association invalidates the entire copy.
PRESERVE = set("""DOCTYPE HEAD CANVAS LAYER ACTIVE_LAYER LAYER_PHYS PREFERENCE NET RULE RULE_TEMPLATE
 FPC_FILL PRIMITIVE SILK_OPTS PANELIZE PANELIZE_STAMP PANELIZE_SIDE PROP PAD STRING COMPONENT
 ATTR PAD_NET FONT REGION IMAGE DIMENSION""".split())
ROUTES = {"VIA", "LINE", "ARC", "POUR", "FILL", "POLY"}


def flex_regions(rows):
    """Only axis-aligned rectangular bottom PI patches, with one film per thickness."""
    result=[]
    check(0<len(rows["FPC_FILL"])<=32 and any(r[1:3]==[59,"BOTTOM_STIFFENER"] for r in rows["LAYER"]),
          "FLEX_STIFFENER_REVIEW_REQUIRED")
    for r in rows["FPC_FILL"]:
        check(len(r)==8 and r[2:5]==[0,59,"Polyimide"] and 0<r[5]<=1 and r[7]==0 and
              len(r[6])==1 and r[6][0][0]=="R" and r[6][0][5:]==[0,0],"FLEX_STIFFENER_REVIEW_REQUIRED")
        x,y,w,h=r[6][0][1:5]
        check(0<w<=12000 and 0<h<=12000,"FLEX_STIFFENER_SIZE")
        result.append(dict(id=r[1],boundsMil=[x,y-h,x+w,y],thicknessMM=r[5],layer=59,material=r[4]))
    check(len({r["id"] for r in result})==len(result),"DUPLICATE_STIFFENER")
    return result


def track_bindings(rows):
    """Only retain an unambiguous class if every assigned net confirms it."""
    by_net,classes={},{}
    for r in rows["RULE_SELECTOR"]:
        check(len(r)>=2 and isinstance(r[1],list) and len(r[1])==2,"UNSUPPORTED_SELECTOR")
        if r[1][0] not in ("NET_CLASS","NET"):
            continue
        check(len(r)==4 and r[2]==4 and isinstance(r[1][1],str), "UNSUPPORTED_SELECTOR")
        # Copper-zone/plane selections are preserved, not track overrides.
        if r[1][0]=="NET" and isinstance(r[3],dict) and set(r[3])<={"6","7"}:
            continue
        check(r[2]==4 and isinstance(r[3],dict) and set(r[3])<={"3","6","7"} and "3" in r[3] and
              isinstance(r[3]["3"],str) and r[3]["3"], "UNSUPPORTED_SELECTOR")
        target=classes if r[1][0]=="NET_CLASS" else by_net
        check(r[1][1] not in target,"AMBIGUOUS_SELECTOR")
        target[r[1][1]]=r[3]["3"]
    for group,profile in classes.items():
        nets=[v[1] for v in rows["NET"] if len(v)>2 and v[2]==group]
        check(nets and all(n and by_net.get(n)==profile for n in nets),"UNRESOLVED_NET_CLASS")
    out={}
    for net,profile in by_net.items():
        rules=[r for r in rows["RULE"] if r[1:3]==["3",profile]]
        check(net and sum(1 for v in rows["NET"] if v[1]==net)==1 and len(rules)==1 and
              len(rules[0])==5 and len(rules[0][4])==4,"UNRESOLVED_TRACK_PROFILE")
        unit,lo,pref,hi=rules[0][4]
        check(unit in ("mm","mil") and all(type(v) in (int,float) for v in (lo,pref,hi)) and
              0<lo<=pref<=hi<10000,"INVALID_TRACK_PROFILE")
        out[net]=dict(profile=profile,**{k:round(v/(.0254 if unit=="mm" else 1),6)
                         for k,v in [("min",lo),("default",pref),("max",hi)]})
    return out


def differential_pairs(rows):
    groups=defaultdict(dict)
    used=set()
    for r in rows["NET"]:
        if len(r)<=5 or not r[5]:
            continue
        check(len(r)==8 and isinstance(r[5],str) and isinstance(r[1],str) and r[1] and r[1] not in used and
              r[6] in (0,1) and r[6] not in groups[r[5]],"AMBIGUOUS_DIFFERENTIAL_PAIR")
        groups[r[5]][r[6]]=r[1]
        used.add(r[1])
    selected=[]
    for r in rows["RULE_SELECTOR"]:
        if r[1][0]=="DIFF_PAIR":
            check(len(r)==4 and r[2]==4 and r[3]=={},"UNSUPPORTED_DIFFERENTIAL_RULE")
            selected.append(r[1][1])
    check(sorted(selected)==sorted(groups) and all(len(g)==2 for g in groups.values()),
          "UNRESOLVED_DIFFERENTIAL_PAIR")
    return [dict(name=k,negative=g[0],positive=g[1]) for k,g in sorted(groups.items())]


def round_cut(row):
    return (len(row)==9 and row[0]=="FILL" and not row[3] and row[4]==12 and row[6]==0 and
            len(row[7])==1 and len(row[7][0])==4 and row[7][0][0]=="CIRCLE" and
            all(type(v) in (int,float) for v in row[7][0][1:]) and row[7][0][3]>0)


def protected_via(row):
    # V2 through vias carry the primitive lock at field 12, separately
    # from the group link at field 2. Never reclassify a routed via.
    return (len(row)==14 and row[0]=="VIA" and row[2] in (0,"0") and row[3:5]==["",""] and
            row[9:]==[0,None,None,1,[]] and all(type(v) in (int,float) for v in row[5:9]) and
            0 < row[7] < row[8])


def remove_routes(payload, witnessed=(), flex=None):
    lines, rows, indexed = parse(payload)
    if rows.get("FPC_FILL"):
        check(flex==flex_regions(rows),"FLEX_STIFFENER_REVIEW_REQUIRED")
    track_bindings(rows)
    ids, drops, connections = {}, {}, {}
    removed, counts = set(), Counter()

    def discard(i, record):
        removed.add(i)
        counts[record[0]] += 1

    for i, row in indexed:
        kind, obj = row[:2]
        if kind in ("IMAGE","DIMENSION"):
            check(row[3] not in (1,2,12), "COPPER_GRAPHIC")
        if kind in ROUTES | {"TEARDROP","POURED","PAD","COMPONENT"}:
            check(obj and obj not in ids, "DUPLICATE_PRIMITIVE")
            ids[obj] = row
        if kind in ROUTES:
            if round_cut(row) or protected_via(row):
                continue
            if kind=="VIA" and len(row)>12:
                check(row[12] in (0,"0"), "PROTECTED_COPPER")
            if kind in ("POLY","FILL") and row[4] not in (1,2):
                check(row[4] in range(3, 16) and row[4] != 12, "UNSUPPORTED_GRAPHIC_LAYER")
                continue
            check(kind == "VIA" or row[4] in (1,2), "UNSUPPORTED_COPPER_LAYER")
            if len(row)=={"LINE":11,"ARC":12,"POLY":8,"FILL":9}.get(kind):
                check(row[-1] in (0,"0"),"PROTECTED_COPPER")
            check(row[2] in (0, "0"), "PROTECTED_COPPER")
            discard(i, row)
        elif kind == "TEARDROP":
            check((len(row)==5 or len(row)==6 and row[5]==0) and row[3] in (1,2) and row[4],
                  "UNSUPPORTED_TEARDROP")
            drops[obj] = row
            discard(i, row)
        elif kind == "CONNECT":
            check(len(row) == 3 and obj not in connections and isinstance(row[2],list), "UNKNOWN_ASSOCIATION")
            connections[obj] = row[2]
            discard(i, row)
    check(drops.keys() == connections.keys(), "UNPAIRED_TEARDROP")
    for key, targets in connections.items():
        if not targets and key in witnessed and len(drops[key])==6 and drops[key][5]==0:
            continue
        check(any(t in ids and ids[t][0] in ("LINE","ARC","VIA") and
                  ids[t][3] == drops[key][2] and (ids[t][0] == "VIA" or ids[t][4] == drops[key][3])
                  for t in targets), "UNBOUND_TEARDROP")
    for i,row in indexed:
        if row[0] == "POURED":
            check(ids.get(row[2], [None])[0] == "POUR", "ORPHANED_POUR")
            discard(i, row)
        if row[0] == "RULE_SELECTOR" and row[1][0] not in ("NET","NET_CLASS"):
            if row[1][0]=="DIFF_PAIR" and len(row)==4 and row[2]==4 and row[3]=={}:
                continue
            check(row[1][0] == "POUR" and ids.get(row[1][1], [None])[0] == "POUR",
                  "UNSUPPORTED_SELECTOR")
            discard(i, row)
        if row[0] == "PROP":
            check(ids.get(row[1], [None])[0] not in ROUTES | {"TEARDROP","POURED"}, "ROUTE_PROPERTY")
    return b"".join(raw for i,raw in enumerate(lines) if i not in removed), dict(counts)


def align_refs(cleaned, board, archive, alignment):
    """Use schematic IDs and labels from this same archive. No pad edits."""
    check(alignment.get("canAlign") and alignment["aliases"] and
          alignment["documentUuid"] == board["pcb"], "ALIGNMENT_SOURCE")
    sheets = [n for n in archive.namelist() if n.startswith("SHEET/"+board["schematic"]+"/")
              and n.endswith(".esch")]
    check(len(sheets) == 1, "ALIGNMENT_SHEET")
    sheet = [json.loads(s.decode("utf-8-sig")) for s in archive.read(sheets[0]).splitlines() if s.strip()]
    lines, rows, indexed = parse(cleaned)
    names = [r[8].upper() for r in rows["ATTR"] if r[7] == "Designator"]
    check(len(set(names)) == len(names), "ALIGNMENT_NAMES")
    changed = set()
    for a in alignment["aliases"]:
        uid, obj = a["uniqueId"], a["id"]
        comp = [r for r in rows["COMPONENT"] if r[7].get("Unique ID") == uid]
        check(len(comp) == 1 and comp[0][1] == obj and comp[0][2] in (0,"0"), "ALIGNMENT_ID")
        sym = [r[2] for r in sheet if r[0] == "ATTR" and r[3] == "Unique ID" and r[4] == uid]
        check(len(sym) == 1, "ALIGNMENT_SYMBOL")
        sch = lambda field: [r[4] for r in sheet if r[0]=="ATTR" and r[2]==sym[0] and r[3]==field]
        pcb = lambda field: [r[8] for r in rows["ATTR"] if r[3]==obj and r[7]==field]
        check(sch("Designator") == [a["to"]] and pcb("Designator") == [a["from"]] and
              a["to"].upper() not in names and pcb("Footprint") == [a["footprint"]] and
              len(sch("Device")) == 1 and sch("Device") == pcb("Device"), "ALIGNMENT_MODEL")
        check(sorted([[str(r[2]),r[3] or ""] for r in rows["PAD_NET"] if r[1]==obj]) ==
              sorted(a["pins"]), "ALIGNMENT_NETS")
        names.append(a["to"].upper())
        i, row = next((i,r) for i,r in indexed if r[0]=="ATTR" and r[3]==obj and r[7]=="Designator")
        check(i not in changed and row[2] in (0,"0"), "ALIGNMENT_LOCKED_LABEL")
        changed.add(i)
        old = lines[i]
        token = json.dumps(a["from"],ensure_ascii=False).encode()
        check(old.count(token)==1, "ALIGNMENT_TOKEN")
        lines[i] = old.replace(token,json.dumps(a["to"],ensure_ascii=False).encode())
        check(json.loads(lines[i]) == row[:8]+[a["to"]]+row[9:], "ALIGNMENT_DELTA")
    return b"".join(lines)


def prepare(raw, name, archive, alignment=None, witnessed=(), flex=None):
    buf = BytesIO()
    with archive(raw) as z:
        name, board, target = select(z, name)
        cleaned, removed = remove_routes(z.read(target),witnessed,flex)
        check(removed, "NO_ROUTING_TO_REMOVE")
        if alignment:
            cleaned = align_refs(cleaned,board,z,alignment)
        graphics = [r[1] for r in parse(cleaned)[1]["STRING"] if r[3] in (1,2,12)]
        with ZipFile(buf, "w", compression=ZIP_DEFLATED) as out:
            for k in z.namelist():
                check(not PurePosixPath(k).is_absolute() and ".." not in PurePosixPath(k).parts
                      and "\\" not in k and ":" not in k, "UNSAFE_ENTRY")
                # Keep the archive hash stable across runs and locations.
                entry = ZipInfo(k)
                entry.create_system = 3
                entry.external_attr = ((0o40700 if k.endswith("/") else 0o100600) << 16)
                out.writestr(entry, cleaned if k == target else z.read(k), compress_type=ZIP_DEFLATED)
        copy = buf.getvalue()
        with archive(copy) as other:
            check(other.namelist() == z.namelist() and all(other.read(k) ==
                  (cleaned if k == target else z.read(k)) for k in z.namelist()), "COPY_CONTENT_CHANGED")
            check(not remove_routes(other.read(target),flex=flex)[1], "RESIDUAL_ROUTING")
        return copy, dict(preservedCopperText=graphics, boardName=name, board=target, removed=removed, preservedEntries=len(z.namelist())-1,
                          sourceSha256=sha256(raw).hexdigest(), copySha256=sha256(copy).hexdigest(),
                          retainedPcbSha256=sha256(cleaned).hexdigest())
