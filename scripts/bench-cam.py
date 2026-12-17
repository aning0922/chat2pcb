# /// script
# requires-python = ">=3.12"
# dependencies = ["gerbonara==1.6.3", "shapely==2.2.0"]
# ///
"""Read-only two-layer benchmark. Never extract or import a project into EDA."""
from collections import Counter, defaultdict
from hashlib import sha256
from io import BytesIO
import json
import math
import re
from pathlib import Path
import runpy
import sys
from zipfile import ZipFile

from gerbonara import GerberFile
from gerbonara.graphic_objects import Arc, Line
from gerbonara.utils import MM
from shapely import Point, unary_union
from shapely.affinity import translate

machining = runpy.run_path(str(Path(__file__).with_name("bench-machining.py")))
exchange = runpy.run_path(str(Path(__file__).with_name("bench-exchange.py")))
cam = runpy.run_path(str(Path(__file__).with_name("review-dfm.py")))
MIL = .0254


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def archive(raw):
    z = ZipFile(BytesIO(raw))
    require(len(z.infolist()) <= 1500 and len(set(z.namelist())) == len(z.namelist())
            and sum(f.file_size for f in z.infolist()) <= 96*1024**2, "ARCHIVE_LIMIT_OR_DUPLICATE")
    return z


def by_id(items):
    result = {}
    for key, value in items:
        require(key and key not in result, "MISSING_OR_DUPLICATE_ID")
        result[key] = value
    return result


def polygon_points(path, transform):
    """V2 paths contain absolute vertices and signed sweep angles in degrees."""
    points = [path[:2]]
    i=2
    while i<len(path):
        if path[i]=="L":
            i+=1
        if path[i]=="ARC":
            theta = math.radians(path[i+1])
            require(0<abs(theta)<2*math.pi,"INVALID_PAD_ARC")
            x,y = points[-1]
            a,b = path[i+2:i+4]
            i+=4
            k=.5/math.tan(theta/2)
            u,v=(x+a)/2-(b-y)*k,(y+b)/2+(a-x)*k
            radius=math.hypot(x-u,y-v)
            require(radius>0, "INVALID_PAD_ARC")
            count=max(2,math.ceil(abs(theta)/(2*math.acos(1-min(1,.002/radius)))))
            require(count<=1024, "PAD_ARC_LIMIT")
            for j in range(1,count):
                t=theta*j/count
                points.append([u+(x-u)*math.cos(t)-(y-v)*math.sin(t),
                               v+(x-u)*math.sin(t)+(y-v)*math.cos(t)])
            points.append([a,b])
        else:
            require(all(isinstance(x,(int,float)) for x in path[i:i+2]),"UNKNOWN_PAD_PATH")
            points.append(path[i:i+2])
            i+=2
        require(len(points)<=2048,"PAD_PATH_LIMIT")
    return [transform(*v) for v in points]


def rectangular_frame(edges):
    """Normalize only a proven single axis-aligned rectangular contour."""
    if len(edges) == 1 and edges[0] and edges[0][0] == "R":
        require(len(edges[0]) == 7 and edges[0][5] == 0, "UNSUPPORTED_OUTLINE")
        _, x, y, w, h, _, radius = edges[0]
        require(w > 0 and h > 0 and 0 <= radius <= min(w, h)/2, "UNSUPPORTED_OUTLINE")
        return [x, y-h, x+w, y], radius
    # Only paths made of L segments, no projection of arcs or slots onto a bounding box.
    require(0 < len(edges) <= 128, "UNSUPPORTED_OUTLINE")
    sides = defaultdict(list)
    for path in edges:
        require(5 <= len(path) <= 512 and path[2] == "L", "UNSUPPORTED_OUTLINE")
        coords = path[:2] + path[3:]
        require(len(coords)%2 == 0 and all(type(v) in (int, float) and math.isfinite(v) for v in coords),
                "UNSUPPORTED_OUTLINE")
        for i in range(0,len(coords)-2,2):
            x,y,u,v = coords[i:i+4]
            require((x == u) != (y == v), "UNSUPPORTED_OUTLINE")
            sides[("x",x) if x==u else ("y",y)].append(sorted((y,v) if x==u else (x,u)))
    xs,ys = [sorted(n for k,n in sides if k==key) for key in ("x","y")]
    require(len(xs) == len(ys) == 2, "UNSUPPORTED_OUTLINE")
    for (axis,_),intervals in sides.items():
        start,end = ys if axis=="x" else xs
        for low,high in sorted(intervals):
            require(low == start, "UNSUPPORTED_OUTLINE")
            start = high
        require(start == end, "UNSUPPORTED_OUTLINE")
    return [xs[0],ys[0],xs[1],ys[1]],0


class OutlineGap(ValueError):
    def __init__(self,endpoints):
        super().__init__("OUTLINE_BRANCH_OR_GAP")
        self.detail=dict(reason=str(self),design=endpoint_evidence(endpoints,MIL),
                         action="核对端点并重新导出闭合的板框，不能按包围框试布。")


def endpoint_evidence(ends,scale):
    # Report the closest endpoint only. Do not merge, snap, or guess a path.
    single=[a for a,v in ends.items() if len(v)==1]
    def point(p):
        return [round(v*scale,8) for v in p]
    pairs=[]
    if 1<len(single)<=256:
        for a in single:
            b=min((b for b in single if b!=a),key=lambda b:math.dist(a,b))
            if a<b and len(pairs)<32:
                pairs.append(dict(fromMM=point(a),toMM=point(b),gapMM=round(math.dist(a,b)*scale,8)))
    return dict(openEnds=len(single),branches=sum(len(x)>2 for x in ends.values()),nearest=pairs)


def manufacturing_endpoints(raw):
    ends=defaultdict(list)
    for i,item in enumerate(GerberFile.from_string(raw.decode()).objects):
        obj=item.converted(MM)
        require(isinstance(obj,(Line,Arc)), "UNSUPPORTED_GKO_PATH")
        for x,y in ((obj.x1,obj.y1),(obj.x2,obj.y2)):
            ends[(round(x,7),round(y,7))].append(i)
    return endpoint_evidence(ends,1)


def outline_frame(edges,review,*,match_cuts=False):
    # A rectangle can be split across multiple records. All other simple
    # loops must be independently matched against the exported GKO below.
    try:
        return rectangular_frame(edges)
    except ValueError:
        pass
    from shapely import Polygon
    require(0 < len(edges) <= 128, "UNSUPPORTED_OUTLINE")
    paths=[]
    ends=defaultdict(list)
    for i,edge in enumerate(edges):
        require(isinstance(edge,list) and 5<=len(edge)<=512 and edge[2] in ("L","ARC","CARC")
                and all(t in ("L","ARC","CARC") if isinstance(t,str) else
                        type(t) in (int,float) and math.isfinite(t) for t in edge),"UNSUPPORTED_OUTLINE")
        p=polygon_points(["ARC" if x=="CARC" else x for x in edge],lambda x,y:(x,y))
        require(all(isinstance(s,(int,float)) and math.isfinite(s) for pt in p for s in pt) and
                all(a!=b for a,b in zip(p,p[1:])), "OUTLINE_DEGENERATE")
        paths.append(p)
        for t in (p[0],p[-1]):
            ends[t].append(i)
    if any(len(v)!=2 for v in ends.values()):
        raise OutlineGap(ends)
    used=set()
    loops=[]
    for i,path in enumerate(paths):
        if i in used:
            continue
        ring=list(path)
        used.add(i)
        while ring[0]!=ring[-1]:
            next_edges=[j for j in ends[ring[-1]] if j not in used]
            require(len(next_edges)==1, "OUTLINE_BRANCH_OR_GAP")
            j=next_edges[0]
            used.add(j)
            q=paths[j]
            ring.extend((q if q[0]==ring[-1] else q[::-1])[1:])
        require(4<=len(ring)<=8192,"OUTLINE_VERTEX_LIMIT")
        area=Polygon(ring)
        require(area.is_valid and area.area>0 and area.exterior.is_simple,"OUTLINE_SELF_INTERSECTION")
        loops.append(area)
    loops.sort(key=lambda g:-g.area)
    area=loops[0]
    if len(loops)>1:
        require(match_cuts and len(loops)<=65 and all(area.contains_properly(g) and
                all(g.disjoint(h) for h in loops[1:i]) for i,g in enumerate(loops[1:],1)), "OUTLINE_MULTIPLE_LOOPS")
        review["cutContoursMil"]=[list(g.normalize().exterior.coords) for g in loops[1:]]
    # A sampling shape is used by the search. Final CAM verification uses
    # the actual outline, never the enclosing search rectangle.
    review["contourMil"]=[list(v) for v in area.normalize().exterior.coords]
    return list(area.bounds),0


def non_land_links(model, obj, pads):
    """Some V2 exports include explicitly empty links to footprint artwork."""
    art = {}
    for row in model:
        if len(row)<5 or row[0] not in ("POLY","FILL"):
            continue
        key=(obj,row[1])
        if key in pads:
            require(key not in art, "AMBIGUOUS_GRAPHIC_MAPPING")
            art[key]=row
    for key,row in art.items():
        link=pads[key]
        if (row[4] in (3,4,7,8,13,48,49,50,51) and row[3]=="" and
            len(link)==6 and link[2:4]==["",""] and link[5]==0):
            del pads[key]


def project(raw, name=None):
    with archive(raw) as z:
        name, board, key = exchange["select"](z, name)
        sheets = [k for k in z.namelist() if k.startswith("SHEET/"+board["schematic"]+"/") and k.endswith(".esch")]
        require(len(sheets) == 1, "ONE_SHEET_REQUIRED")

        def read(entry):
            return [row for s in z.read(entry).decode("utf-8-sig").splitlines() if s.strip() and (row:=json.loads(s))!=[]]

        sch = read(sheets[0])
        _, rows, _ = exchange["parse"](z.read(key))
        # Do not mistake the blank designator of a pinless title block for a component.
        title=set()
        for obj in {r[2] for r in sch if r[0]=="ATTR" and r[3:5]==["Designator",""]}:
            keys=[r[4] for r in sch if r[0]=="ATTR" and r[2:4]==[obj,"Symbol"]]
            require(len(keys)==1 and re.fullmatch("[a-fA-F0-9]{8,64}",keys[0]),"UNBOUND_SHEET_OBJECT")
            sym=read("SYMBOL/"+keys[0]+".esym")
            require([r[1].get("symbolType") for r in sym if r[0]=="HEAD"]==[20] and
                    not any(r[0]=="PIN" for r in sym),"UNBOUND_SHEET_OBJECT")
            title.add(obj)
        # A project may override a library footprint inside the PCB file.
        models = {}
        current = None
        for row in read(key):
            if row[0] == "DOCTYPE":
                current = [] if row[1] == "FOOTPRINT" else None
            if current is not None:
                if row[0] == "HEAD":
                    fid = row[1]["uuid"]
                    require(fid not in models, "DUPLICATE_FOOTPRINT")
                    models[fid] = current
                current.append(row)
        footprints = by_id((a[3], a[8]) for a in rows["ATTR"] if a[7] == "Footprint")
        catalog=json.loads(z.read("project.json")).get("devices",{})
        devices=by_id((r[3],r[8]) for r in rows["ATTR"] if r[7]=="Device")
        inherited=[]
        for c in rows["COMPONENT"]:
            obj=c[1]
            if obj in footprints:
                continue
            fid=catalog.get(devices.get(obj),{}).get("attributes",{}).get("Footprint")
            require(isinstance(fid,str) and re.fullmatch(r"[a-fA-F0-9]{16,64}",fid) and
                    (fid in models or "FOOTPRINT/"+fid+".efoo" in z.namelist()), "UNRESOLVED_FOOTPRINT")
            footprints[obj]=fid
            inherited.append(obj)
        for fid in set(footprints.values()) - models.keys():
            models[fid] = read("FOOTPRINT/"+fid+".efoo")
        # Embedded footprints can deliberately differ from the project
        # library. Report missing numbers and multiplicities without swapping
        # a device, renumbering pads or assuming an unassigned pin is NC.
        overrides=[]
        for obj,fid in footprints.items():
            device=catalog.get(devices.get(obj),{})
            expected=device.get("attributes",{}).get("Footprint")
            if not isinstance(expected,str) or not expected or expected==fid:
                continue
            entry="FOOTPRINT/"+expected+".efoo"
            record=dict(id=obj,actual=fid,library=expected,libraryPresent=entry in z.namelist())
            if record["libraryPresent"]:
                count=lambda model:Counter(str(p[5]) for p in model if p[0]=="PAD")
                original,local=count(read(entry)),count(models[fid])
                record.update(missingNumbers=sorted(original.keys()-local.keys()),
                              newNumbers=sorted(local.keys()-original.keys()),
                              multiplicity={k:[original[k],local[k]] for k in sorted(original.keys()&local.keys())
                                            if original[k]!=local[k]})
            overrides.append(record)
    ox, oy = rows["CANVAS"][0][1:3]
    refs = by_id((a[3], a[8]) for a in rows["ATTR"] if a[7] == "Designator")
    parts = by_id((refs[c[1]], [*c[4:6], c[6], c[3]]) for c in rows["COMPONENT"])
    ids = by_id((r[2], r[4]) for r in sch if r[0] == "ATTR" and r[3] == "Unique ID" and r[4])
    symbols = by_id({(ids[r[2]], r[4]) for r in sch if r[0] == "ATTR" and r[3] == "Designator" and r[2] not in title})
    instances = by_id((r[7]["Unique ID"], refs[r[1]]) for r in rows["COMPONENT"] if r[7].get("Unique ID"))
    review = dict(componentShapes=[],footprintOverrides=[dict(d,ref=refs[d["id"]]) for d in overrides if d["id"] in refs],
                  aliases=[[symbols[i], ref] for i, ref in instances.items() if i in symbols and ref != symbols[i]],
                  schematicOnly=sorted(symbols[i] for i in symbols.keys()-instances.keys()),
                  pcbOnly=sorted(parts.keys()-{instances[i] for i in instances.keys() & symbols.keys()}),
                  standalonePads=len(rows["PAD"]),standaloneBindings=[
                      dict(id=r[1],number=str(r[5]),net=r[3] or "",xMil=r[6],yMil=r[7])
                      for r in rows["PAD"]])
    empty_links={r[1] for r in rows["CONNECT"] if len(r)==3 and r[2]==[]}
    if empty_links:
        review["unlinkedDrops"]=[r for r in rows["TEARDROP"] if r[1] in empty_links]
    review["roundCuts"]=[r[7][0][1:] for r in rows["FILL"] if exchange["round_cut"](r)]
    if inherited:
        review["inheritedFootprints"] = sorted(refs[obj] for obj in inherited)
    locks = [r[1] for kind in exchange["ROUTES"] for r in rows[kind]
             if (kind == "VIA" or r[4] in (1,2)) and r[2] not in (0,"0")]
    for r in rows["VIA"]:
        if exchange["protected_via"](r):
            review.setdefault("protectedVias",[]).append(dict(id=r[1],x=r[5],y=r[6],hole=r[7],diameter=r[8]))
        elif len(r)>12 and r[12] not in (0,"0"):
            locks.append(r[1])
    review.update(lockedCopper=sorted(set(locks)),boardName=name, gerberOriginMil=[-ox,-oy], standalone=[], embedded=[],
                  regionRecords=[dict(kind="Region",primitiveId=r[1],primitiveLock=bool(int(r[2])),layer=r[3],
                                      lineWidth=r[4],ruleType=r[5],complexPolygon=r[6][0])
                                 for r in rows["REGION"] if (len(r)==8 or len(r)==9 and r[8] is None) and len(r[6])==1 and r[7]==0],
                  regions=len(rows["REGION"]), copperText=sum(t[3] in (1,2,12) for t in rows["STRING"]),
                  extras=dict(Counter(t[0] for k in ("FILL","POLY","TEARDROP") for t in rows[k]
                                      if t[3 if k=="TEARDROP" else 4] in (1,2))))
    pins, via = [], [[r[3], *r[5:9]] for r in rows["VIA"]]
    pads = by_id(((r[1],r[4]), r) for r in rows["PAD_NET"])
    for c in rows["COMPONENT"]:
        ref = refs[c[1]]
        model = models[footprints[c[1]]]
        base = [v[1:3] for v in model if v[0] == "CANVAS"]
        require(len(base) == 1, "FOOTPRINT_ORIGIN")
        theta = math.radians(c[6])
        def position(x,y):
            x,y = x-base[0][0], (y-base[0][1]) * (1 if c[3]==1 else -1)
            return [c[4]+x*math.cos(theta)-y*math.sin(theta),
                    c[5]+x*math.sin(theta)+y*math.cos(theta)]
        contour=machining["body_polygon"](model,position)
        if contour:
            review["componentShapes"].append(dict(ref=ref,side=c[3],polygon=contour))
        for item in model:
            if item[0] not in ("VIA","PAD"):
                continue
            mapping = pads.pop((c[1],item[1]), None)
            require(mapping is not None, "UNMAPPED_FOOTPRINT_LAND")
            net = mapping[3] or ""
            if item[0]=="VIA":
                v = [net,*position(*item[5:7]),*item[7:9]]
                review["embedded"].append([ref,item[1],*v])
                via.append(v)
            else:
                require(str(item[5]) == str(mapping[2]), "FOOTPRINT_LAND_NUMBER")
                shape = item[10]
                polygon = polygon_points(shape[1],position) if shape[0] in ("POLY","POLYGON") else None
                pins.append((ref,str(mapping[2]),net,position(*item[6:8]),polygon))
        non_land_links(model,c[1],pads)
    require(not pads, "UNKNOWN_PAD_MAPPING")
    for i, r in enumerate(rows["PAD"], 1):
        if r[4]==1 and rows.get("FPC_FILL") and not r[9] and r[10][0]=="RECT":
            review.setdefault("contactSource",[]).append(r)
            continue
        ref = "PAD"+str(i)
        require(ref not in parts and r[4] == 12, "UNSUPPORTED_STANDALONE_PAD")
        parts[ref] = [*r[6:8], 0, 1]
        review["standalone"].append(ref)
        pins.append((ref, str(r[5]), r[3] or "", r[6:8],None))
        if not r[3] and r[9][0]=="ROUND" and r[10][0]=="ELLIPSE" and r[9][1:3]==r[10][1:3]:
            review.setdefault("mechanical", {})[ref] = r[9][1]
    lines = [[r[3], r[4], *r[5:10]] for r in rows["LINE"]]
    arcs = [[r[3], r[4], *r[5:9], r[10], r[9]] for r in rows["ARC"]]
    forced = [refs[c[1]] for c in rows["COMPONENT"] if c[2] in (1, "1")]
    forced.extend(review["standalone"])
    edges = [r[6] for r in rows["POLY"] if r[4] == 11]
    bounds, radius = outline_frame(edges,review,match_cuts=True)
    return parts, pins, lines, via, rows["POUR"], review, forced, bounds, radius, {}, arcs


def capture(doc, routing):
    require(doc["status"] == "ok" and not doc["truncated"] and routing["layers"] == 2 and routing["status"]=="ok",
            "UNSUPPORTED_BOARD")
    cs = doc["components"]
    parts = by_id((c["designator"], [c["x"], c["y"], c["rotation"], c["layer"]]) for c in cs)
    pins = [(c["designator"], str(p["number"]), p.get("net") or "", [p["x"], p["y"]],
             polygon_points(p["padShape"][1],lambda x,y:[x,y]) if (p.get("padShape")or[None])[0]=="POLYGON" else None)
            for c in cs for p in c["pins"]]
    forced = [c["designator"] for c in cs if c.get("locked") or c.get("primitiveLock")]
    extents = {c["designator"]: c.get("primitiveBounds") for c in cs}
    lines, via, edges, arcs, pours = [], [], [], [], []
    review = dict(embedded=[],standalone=[],regions=0,extras=Counter(),lockedCopper=[],
                  edgeRulesMM=machining["edge_rules"](routing.get("ruleConfiguration")),
                  slotRulesMM=machining["spacings"](routing.get("ruleConfiguration")))
    owners = {c.get("id"): c["designator"] for c in cs}
    for o in routing["objects"]:
        kind = o["kind"]
        if o.get("primitiveLock") and (kind=="Via" or o.get("layer") in (1,2)):
            if (kind=="Via" and o.get("primitiveLock") is True and o.get("net")=="" and
                not o.get("componentOwnership") and o.get("viaType")==0 and 0<o["holeDiameter"]<o["diameter"]):
                review.setdefault("protectedVias",[]).append(dict(id=o["primitiveId"],x=o["x"],y=o["y"],
                                                                hole=o["holeDiameter"],diameter=o["diameter"]))
            else:
                review["lockedCopper"].append(o["primitiveId"])
        if kind in ("Line","Arc"):
            path = [o[k] for k in ("net", "layer", "startX", "startY", "endX", "endY", "lineWidth")]
            if kind=="Line":
                lines.append(path)
            else:
                arcs.append([*path, o["arcAngle"]])
        elif kind=="Via":
            v = [o[k] for k in ("net", "x", "y", "holeDiameter", "diameter")]
            via.append(v)
            if owner:=o.get("componentOwnership"):
                review["embedded"].append([owners[owner["componentId"]],owner["sourceViaId"],*v])
        elif kind=="Polyline" and o["layer"]==11:
            edges.append(o["polygon"])
        elif kind=="Fill" and o.get("layer")==12:
            geom=o.get("complexPolygon") or []
            require(not o.get("net") and o.get("fillMode")==0 and len(geom)==4 and geom[0]=="CIRCLE",
                    "UNKNOWN_MULTILAYER_CUT")
            review.setdefault("roundCuts",[]).append(geom[1:])
        elif kind=="Pour":
            pours.append(o)
        elif kind=="Region":
            review["regions"] += 1
        elif kind in ("Fill","Polyline","Poured"):
            if o.get("layer") in (1,2):
                review["extras"][kind] += 1
        else:
            raise ValueError("UNSUPPORTED_ROUTING_OBJECT")
    status = routing.get("footprintVias",{})
    require((not status or status["status"]=="matched") and
            status.get("expectedCount",0)==len(review["embedded"]), "FOOTPRINT_VIA_COUNT")
    bounds, radius = outline_frame(edges,review,match_cuts=True)
    return parts, pins, lines, via, pours, review, forced, bounds, radius, extents, arcs


def terminals(fp, parts, pins, review, forced, captured):
    require(fp["lengthUnit"] == "mil", "UNSUPPORTED_PROBE_UNIT")
    probe = defaultdict(list)
    for row in fp["components"]["rows"]:
        probe[row[1]].append(row)
    # The native document omits standalone lands. Only infer explicit paired
    # drill records with a unique probe name. Verify these against NC below.
    if captured:
        for ref in sorted(probe.keys()-parts.keys()):
            require(re.fullmatch("PAD[1-9][0-9]*",ref) and len(probe[ref])==2, "FAB_COMPONENT_SET")
            lands = [v for v in fp["pins"]["rows"] if v[1].startswith(ref+"_")]
            require(len(lands)==2 and lands[0][5]=="DIP", "UNBOUND_STANDALONE")
            pin = lands[0]
            parts[ref] = [*pin[2:4],0,1]
            pins.append((ref,pin[1][len(ref)+1:],pin[6],pin[2:4],None))
            review["standalone"].append(ref)
            forced.append(ref)
    standalone = set(review["standalone"])
    hidden = set(review.get("mechanical",{}))-probe.keys()
    require(set(probe) == parts.keys()-hidden, "FAB_COMPONENT_SET")
    for ref, (x,y,a,l) in parts.items():
        if ref in hidden:
            continue
        faces = sorted(r[2] for r in probe[ref])
        require(faces in (["B","T"],["T","T"]) if ref in standalone else faces==[{1:"T", 2:"B"}[l]],
                "FAB_COMPONENT_FACE")
        for _, _, layer, px, py, angle in probe[ref]:
            require(math.dist([x,y], [px,py]) < .02 and
                    abs((a-angle+180) % 360-180) < .01, "FAB_PLACEMENT_MISMATCH")
    fields = fp["pins"]["fields"]
    indexed = defaultdict(list)
    dip = defaultdict(list)
    for row in fp["pins"]["rows"]:
        r = dict(zip(fields, row, strict=True))
        kind = r["PIN_TYPE"]
        require(kind in ("SMD", "DIP") and r["PAD_SHAPE"] in ("C","R","O","P"), "UNSUPPORTED_PROBE_PAD")
        if kind == "DIP":
            # v2 lists both faces. Some v3 exports label both rows "T".
            dip[tuple((k,v) for k,v in r.items() if k not in ("PIN_NO","LAYER"))].append(r)
        else:
            indexed[r["PIN_NAME"]].append(r)
    for pair in dip.values():
        require(len(pair) in (1,2), "PROBE_DRILL_DUPLICATE")
        indexed[pair[0]["PIN_NAME"]].append(pair[0])
    counts = Counter((ref, no) for ref,no,_,_,_ in pins)
    used = Counter()
    out = defaultdict(list)
    for ref, no, net, loc, polygon in pins:
        if ref in hidden:
            size = review["mechanical"][ref]
            out[ref].append(dict(number=no,net="",layer=12,x=loc[0],y=loc[1],rotation=0,
                                 width=size,height=size,hole=size,shape="C"))
            continue
        key = ref+"_"+no
        choices = indexed[key]
        matches = [i for i,r in enumerate(choices) if (not net or net == r["NET_NAME"]) and
                   (not loc or math.dist(loc, (r["PIN_X"], r["PIN_Y"])) < .12)]
        require(matches, "FAB_PAD_NET_OR_POSITION_MISMATCH")
        r = choices.pop(matches[0])
        used[ref,no] += 1
        number = no if counts[ref,no] == 1 else no+"~"+str(used[ref,no])
        layer = 12 if r["PIN_TYPE"] == "DIP" else {"T":1, "B":2}[r["LAYER"]]
        out[ref].append(dict(number=number, net=net, layer=layer, x=r["PIN_X"], y=r["PIN_Y"],
                             rotation=r["PAD_ANGLE"], width=r["PAD_SIZEX"], height=r["PAD_SIZEY"],
                             hole=r["HOLE_SIZE"], shape=r["PAD_SHAPE"]))
        if not net and counts[ref,no]>1:
            out[ref][-1]["sourceNumber"] = no
        if r["PAD_SHAPE"]=="P":
            # Route with a symmetric enclosure. Check actual transformed
            # vertices separately so an off-centre pin cannot shift the pad.
            require(polygon, "POLYGON_MODEL_REQUIRED")
            theta=math.radians(-r["PAD_ANGLE"])
            c,s=math.cos(theta),math.sin(theta)
            local=[(u-r["PIN_X"],v-r["PIN_Y"]) for u,v in polygon]
            points=[[x*c-y*s,x*s+y*c] for x,y in local]
            width,height=[max(abs(v) for v in axis)*2+.0042 for axis in zip(*points)]
            out[ref][-1].update(shape="R",width=width,height=height,polygon=points)
            review.setdefault("conservative",[]).append(ref+"."+number)
            if not net and ref not in forced:
                forced.append(ref)
    require(not any(indexed.values()) and set(out) == set(parts), "UNMATCHED_PROBE_PIN")
    return out


def copper_reference(pieces, root, groups, nets, setup, bound=None):
    # Opposite-layer overlap is a geometric indicator, not field simulation.
    # Never count unanchored copper, a same-name split or a shorted island.
    from shapely import LineString, get_parts, prepare
    ground=setup["net"]
    if len(nets.get(ground, ()))!=1 or any(groups[k]!={ground} for k in nets[ground]):
        return dict(status="unresolved_reference", net=ground)
    ground_key=next(iter(nets[ground]))
    actual, trial, dropped = {}, {}, 0
    excluded=setup.get("skip")
    for side in (1,2):
        layer=pieces[side]
        known=[p for i,p in enumerate(layer) if root((side,i))==ground_key]
        copper=unary_union(known)
        actual[side]=copper
        if excluded:
            continue
        # Conceptual solid fill over fixed tracks only. Keep all existing
        # obstacles and copper. Seed each surviving island on its own layer.
        gap=setup["gap"]
        barrier=unary_union([p for i,p in enumerate(layer) if root((side,i))!=ground_key]+setup["holes"])
        region=setup["board"].buffer(-gap).difference(barrier.buffer(gap))
        narrow=setup["neck"]/2
        region=region.buffer(-narrow).buffer(narrow).intersection(region)
        keep=[]
        for shape in get_parts(region):
            if shape.area<=1e-6:
                continue
            if shape.intersection(copper).area<.001:
                dropped+=1
                continue
            keep.append(shape)
        trial[side]=unary_union([copper,*keep])

    def measure(layers):
        paths=defaultdict(list)
        for net,side,x,y,u,v,*_ in setup["lines"]:
            if net and net!=ground and side in (1,2) and (x!=u or y!=v):
                paths[net].append((3-side,LineString([(x*MIL,y*MIL),(u*MIL,v*MIL)])))
        for poly in layers.values():
            prepare(poly)
        def stats(side,line):
            ref=layers[side]
            if ref.disjoint(line):
                return line.length,line.length,line.length
            if ref.covers(line):
                return line.length,0,0
            gap=line.difference(ref)
            return line.length,gap.length,max((p.length for p in get_parts(gap)),default=0)
        paths={n:[stats(side,line) for side,line in lines] for n,lines in paths.items()}
        def one(lines):
            length=sum(p[0] for p in lines)
            miss=sum(p[1] for p in lines)
            worst=max((p[2] for p in lines),default=0)
            return dict(mm=round(length,5),uncoveredMM=round(miss,5),maxSegmentGapMM=round(worst,5),
                        coveredPercent=round(100*(1-miss/length),3) if length else None)
        summary=one([p for net in paths.values() for p in net])
        summary.update(byNet={n:one(entries) for n,entries in sorted(paths.items())},
                       groundedAreaMM2=[round(layers[k].area,5) for k in (1,2)])
        return summary
    result=dict(status="measured",net=ground,projection="straight-segments-only",actual=measure(actual),
                skipped=excluded,productionApproved=False)
    if setup.get("locate"):
        gaps=[]
        for name,layer,x,y,u,v,*_ in setup["lines"]:
            if not name or name==ground:continue
            line=LineString([(x*MIL,y*MIL),(u*MIL,v*MIL)])
            for part in get_parts(line.difference(actual[3-layer])):
                if part.length>.00001:
                    gaps.append(dict(net=name,layer=layer,mm=round(part.length,5),points=list(part.coords)))
        # A neck risk is a connection lost when each margin recedes by
        # half the test width. No claim is made about electrical current.
        def count(poly):
            return sum(p.area>.01 for p in get_parts(poly))
        necks=[]
        for side,copper in actual.items():
            for part in get_parts(copper):
                thin=part.buffer(-.125)
                if count(thin)>1:
                    necks.append(dict(layer=side,boundsMM=list(part.bounds),fragments=count(thin)))
        roots={root((l,i)) for l,polys in pieces.items() for i in range(len(polys))}
        contacted=bound if bound is not None else set(groups)
        result.update(gaps=sorted(gaps,key=lambda x:-x["mm"]),neckWidthMM=.25,neckRisks=necks,
            unboundIslands=len(roots-contacted),unnamedContacts=len(contacted-set(groups)))
    if not excluded:
        result.update(preview=measure(trial),gapMM=setup["gap"],neckMM=setup["neck"],discarded=dropped)
    return result

def signal_contacts(names, components, lines, holes, pieces, root, groups, nets):
    """Witness a plated landing only on faces with an actual radial trace.
    Copper on the unused annulus alone is not an incoming route."""
    from shapely import LineString
    require(isinstance(names, list) and 1<=len(names)<=32 and
            all(isinstance(n,str) and n and n != "GND" for n in names) and
            len(set(names))==len(names), "CONTACT_NETS")
    result=[]
    for c in components:
        for pad in c["pads"]:
            net=pad["net"]
            if net not in names or pad["layer"]!=12:
                continue
            point=Point(pad["x"]*MIL,pad["y"]*MIL)
            hits=[h for pos,h,_ in holes if pos.distance(point)<.004]
            require(not pad.get("unplated") and len(hits)==1 and len(nets.get(net,()))==1,
                    "CONTACT_DRILL")
            k=next(iter(nets[net]))
            require(groups[k]=={net}, "CONTACT_SHORT")
            hole=hits[0]
            # Probe 0.06 mm of trace just outside the plated wall. The
            # centreline is compared directly to subtractively drilled film.
            strip=hole.buffer(.065).difference(hole.buffer(.005))
            landing=[]
            for layer in (1,2):
                material=[poly for i,poly in enumerate(pieces[layer]) if root((layer,i))==k and poly.intersects(strip)]
                require(len(material)==1 and material[0].intersects(hole.buffer(.0003)), "CONTACT_ANNULUS")
                length=0
                for n,l,x,y,u,v,*_ in lines:
                    if n!=net or l!=layer:
                        continue
                    seg=LineString([(x*MIL,y*MIL),(u*MIL,v*MIL)])
                    part=seg.intersection(strip)
                    if part.length<=.00001:
                        continue
                    require(material[0].buffer(.00002).covers(part), "CONTACT_COPPER")
                    length+=part.length
                if length>.04:
                    landing.append(layer)
            require(landing,"CONTACT_UNRESOLVED")
            result.append(dict(net=net,pin=c["ref"]+"."+pad["number"],layers=landing,
                               drill=[round(hole.centroid.x,5),round(hole.centroid.y,5)]))
    return sorted(result,key=lambda p:(p["net"],p["pin"]))


def islands(films, holes, components, drops=(), witnessed=None, reference=None):
    # Rebuild connectivity from manufacturing copper, then apply the source labels.
    removed = unary_union([h for _,h,_ in holes])
    pieces = {i:cam["polygons"](shape.difference(removed)) for i,shape in films.items()}
    parent = {(l,i):(l,i) for l,row in pieces.items() for i in range(len(row))}

    def root(k):
        while parent[k] != k:
            parent[k] = parent[parent[k]]
            k = parent[k]
        return k

    def touch(layer, shape):
        hits = [(layer,i) for i,geom in enumerate(pieces[layer]) if geom.intersects(shape)]
        return hits[0] if len(hits) == 1 else None

    ring_map = []
    for center, hole, _ in holes:
        ring = hole.buffer(.0003).difference(hole)
        a,b = [touch(layer,ring) for layer in (1,2)]
        if a and b:
            parent[root(a)] = root(b)
        ring_map.append((center, a or b))
    groups, nets, unknown = defaultdict(set), defaultdict(set), []
    holes_only, off_center = [], []
    contacts = defaultdict(list)
    bound = set()
    for c in components:
        for t in c["pads"]:
            point = Point(t["x"]*MIL, t["y"]*MIL)
            name = c["ref"]+"."+t["number"]
            if t.get("unplated"):
                holes_only.append(name)
                continue
            if t["layer"] == 12:
                hit = [key for pos,key in ring_map if pos.distance(point)<.004]
                key = hit[0] if len(hit)==1 else None
                if (len(hit)==1 and key is None and not t["net"] and
                        max(t["width"],t["height"]) <= t["hole"]+.01):
                    holes_only.append(name)
                    continue
            else:
                key = touch(t["layer"], point)
                # A via in a large pad can remove the centre entirely. Only
                # accept a unique surviving island inside its inscribed disk.
                if key is None and removed.covers(point):
                    disk = point.buffer(min(t["width"],t["height"])*MIL*.46)
                    key = touch(t["layer"],disk)
                    if key:
                        off_center.append(name)
            if not key:
                unknown.append(name)
                continue
            bound.add(root(key))
            if not t["net"]:
                if "sourceNumber" in t:
                    contacts[c["ref"], t["sourceNumber"], root(key)].append(t)
                continue
            net = t["net"]
            groups[root(key)].add(net)
            nets[net].add(root(key))
    # Some exporters emit an explicit empty CONNECT. Only generated,
    # unlocked teardrops on a single, labelled physical island qualify.
    for drop in drops:
        if len(drop)!=6 or drop[5]!=0 or drop[3] not in (1,2) or not drop[2]:
            continue
        from shapely import Polygon
        poly=Polygon(polygon_points(drop[4],lambda x,y:[x*MIL,y*MIL]))
        if poly.is_empty or not poly.is_valid or poly.area<=0:
            continue
        key=touch(drop[3],poly)
        if key and groups.get(root(key))=={drop[2]} and pieces[key[0]][key[1]].buffer(.0002).covers(poly):
            witnessed.append(drop[1])
    # Multiple pieces of one unnetted mechanical land may touch. Bind
    # them only to a shared, unnamed island in the paired manufacturing data.
    compound = []
    for (ref,no,island),members in contacts.items():
        if island in groups or len(members)<2 or not any(t["layer"]==12 for t in members):
            continue
        if not any(t.get("polygon") for t in members):
            continue
        compound.append([ref+"."+t["number"] for t in members])
    # Preserve isolated artwork on both faces. Normalize ring winding and
    # start point before hashing, and exclude all pads including NC contacts.
    isolated=sorted((l,sha256(poly.normalize().wkb).hexdigest()) for l,layer in pieces.items()
                    for i,poly in enumerate(layer) if root((l,i)) not in bound)
    survey={}
    if reference:
        survey["reference"]=copper_reference(pieces, root, groups, nets, reference, bound)
    if reference and reference.get("signalNets"):
        survey["reference"]["contacts"]=signal_contacts(reference["signalNets"],components,
            reference["lines"],holes,pieces,root,groups,nets)
    if reference and reference.get("returnPairs"):
        paths=runpy.run_path(str(Path(__file__).with_name("bench-planes.py")))["board_returns"]
        from shapely.affinity import scale
        # All film geometry here has already been drilled. Convert millimetres
        # to the router's coordinate convention only for the geometric witness.
        ground=reference["net"]
        require(ground=="GND" and len(nets.get(ground,()))==1 and all(groups[k]=={ground} for k in nets[ground]),"GROUND_REFERENCE_MISSING")
        match=next(iter(nets[ground]))
        faces=[scale(unary_union([poly for i,poly in enumerate(pieces[l]) if root((l,i))==match]),
                 xfact=1/MIL,yfact=1/MIL,origin=(0,0)) for l in (1,2)]
        drills=[scale(cut,xfact=1/MIL,yfact=1/MIL,origin=(0,0))
            for (_,cut,_),(_,key) in zip(holes,ring_map) if key and root(key)==match]
        lookup={c["ref"]+"."+p["number"]:p for c in components for p in c["pads"]}
        survey["reference"]["returnPaths"]=paths(faces,lookup,drills,reference["returnPairs"])
    return dict(**survey,isolatedCopper=isolated,compoundLands=compound, holesWithoutAnnulus=holes_only, drilledPadCenters=off_center,
                unresolved=unknown, opens=sorted(net for net,g in nets.items() if len(g)>1),
                shorts=[sorted(n) for n in groups.values() if len(n)>1],
                floatingIslands=len({root(k) for k in parent}-groups.keys()))


def match_strokes(lines, arcs, strokes, ox, oy, captured):
    # Snapshots round independent endpoints to 0.1 mil. Match the export
    # one-to-one, including width, arc direction and sweep, before drawing A.
    tolerance = .0025 if captured else .001
    for net,l,x,y,u,v,w,*angle in [*lines,*arcs]:
        require(l in (1,2) and w>0, "LINE_LAYER")
        a,b = [(x+ox)*MIL,(y+oy)*MIL],[(u+ox)*MIL,(v+oy)*MIL]
        def score(t):
            if isinstance(t,Arc)!=bool(angle) or abs(t.aperture.diameter-w*MIL)>.001:
                return math.inf
            p,q = (t.x1,t.y1),(t.x2,t.y2)
            f,r = max(math.dist(a,p),math.dist(b,q)),max(math.dist(b,p),math.dist(a,q))
            if angle and (t.clockwise==(angle[0]<0))!=(f<=r):
                return math.inf
            return min(f,r)
        candidates = strokes[l]
        require(candidates, "FAB_STROKE_COUNT")
        i = min(range(len(candidates)),key=lambda i:score(candidates[i]))
        if not math.isfinite(score(candidates[i])) or score(candidates[i])>=tolerance:
            # Very short arcs can be emitted as two straight strokes. Require
            # both endpoints, shared midpoint, width and signed sagitta.
            require(angle and 0<abs(angle[0])<180, "FAB_STROKE_MISMATCH")
            sag = math.tan(math.radians(angle[0])/4)/2
            mid = ((a[0]+b[0])/2+(b[1]-a[1])*sag,(a[1]+b[1])/2-(b[0]-a[0])*sag)
            def segment(p,q):
                for j,t in enumerate(candidates):
                    if isinstance(t,Arc) or abs(t.aperture.diameter-w*MIL)>.001:
                        continue
                    for m,n in [((t.x1,t.y1),(t.x2,t.y2)), ((t.x2,t.y2),(t.x1,t.y1))]:
                        if max(math.dist(p,m),math.dist(q,n))<tolerance:
                            yield j,m,n
            pairs = [(j,k,p,m,q) for j,p,m in segment(a,mid) for k,n,q in segment(mid,b)
                     if j!=k and math.dist(m,n)<.00002]
            # Single chord only if the arc's deviation is below 1 micron.
            # Reject multiple alignments, even when the line is very short.
            chords = list(segment(a,b)) if math.dist(a,b)*abs(sag) <= .001 else []
            if chords:
                require(not pairs and len(chords)==1,"FAB_CHORD_AMBIGUOUS")
                j,p,q = chords[0]
                chord = candidates.pop(j)
                lines.append([net,l,p[0]/MIL-ox,p[1]/MIL-oy,q[0]/MIL-ox,q[1]/MIL-oy,
                              chord.aperture.diameter/MIL])
                continue
            require(len(pairs)==1,"FAB_SPLIT_ARC_MISMATCH")
            j,k,p,m,q = pairs[0]
            for idx in sorted((j,k),reverse=True):
                candidates.pop(idx)
            for s,e in ((p,m),(m,q)):
                lines.append([net,l,s[0]/MIL-ox,s[1]/MIL-oy,e[0]/MIL-ox,e[1]/MIL-oy,w])
            continue
        t = candidates.pop(i)
        if angle:
            theta = abs(math.radians(angle[0]))
            require(0<theta<2*math.pi and abs(math.hypot(t.cx,t.cy)*2*math.sin(theta/2)-
                    math.dist((t.x1,t.y1),(t.x2,t.y2)))<.002, "FAB_ARC_RADIUS")
            points = [(t.x1,t.y1)]+[(v.x2,v.y2) for v in t.approximate(max_error=.0005,unit=MM)]
            lines.extend([net,l,a/MIL-ox,b/MIL-oy,c/MIL-ox,d/MIL-oy,w]
                         for (a,b),(c,d) in zip(points,points[1:]))


def review_cutouts(raw,q):
    """Read-only validation of named cutouts, independently of open outer profiles."""
    from shapely import LineString, Polygon, STRtree, polygonize_full
    from shapely.ops import nearest_points
    proof=q["films"]
    with archive(raw) as z:
        names=[proof[k] for k in ("outline","top","bottom")]+proof["drills"]
        require(len(set(names))==len(names) and set(names)<=set(z.namelist()),"CUTOUT_FILES")
        require(set(proof["drills"])=={n for n in z.namelist() if n.lower().endswith((".drl",".xln"))},
                "CUTOUT_DRILL_SET")
        payload=z.read(proof["outline"])
        films=[cam["read_film"](z.read(proof[k]))[0] for k in ("top","bottom")]
        drills=[cut for n in proof["drills"] for _,cut,_ in cam["drill_table"](z.read(n))]
        require(drills and all(not g.is_empty and g.is_valid for g in films),"CUTOUT_FILMS_REQUIRED")
        paths=[]
        for o in GerberFile.from_string(payload.decode()).objects:
            v=o.converted(MM)
            require(isinstance(v,(Arc,Line)),"UNSUPPORTED_GKO_PATH")
            coords=[(v.x1,v.y1),(v.x2,v.y2)]
            if isinstance(v,Arc):
                coords[1:1]=[(t.x2,t.y2)for t in v.approximate(max_error=.0001,unit=MM)]
            paths.append(LineString([(round(x,7),round(y,7)) for x,y in coords]))
        require(len(paths)<=12000,"CUTOUT_PATH_LIMIT")
        loops,cuts,dangles,invalid=polygonize_full(paths)
        rings=[Polygon(p.exterior)for p in loops.geoms]
        require(rings and len(rings)<=2048,"NO_CLOSED_CUTOUT")
        tree=STRtree(drills);index=STRtree(rings)
        used=set();values=[]
        for target in q["targets"]:
            contour=target["contourMM"];expected=Polygon(contour)
            require(contour[0]==contour[-1] and expected.is_valid and expected.area>0,"CUTOUT_TARGET")
            ids=[int(i) for i in index.query(expected) if
                 rings[i].exterior.hausdorff_distance(expected.exterior)<.0002 and
                 rings[i].symmetric_difference(expected).area<.0002*expected.length]
            require(len(ids)==1 and ids[0] not in used,"CUTOUT_NOT_UNIQUE")
            i=ids[0];used.add(i);region=rings[i]
            require(all(t.disjoint(region)for t in (cuts,dangles,invalid)) and
                    all(j==i or rings[j].exterior.disjoint(region) for j in index.query(region)),
                    "CUTOUT_BRANCH_OR_NESTED")
            slot=machining["outline_slot"](region.exterior)
            require(slot.get("contourMM"),"CUTOUT_POLYGON_REQUIRED")
            # Same exact shape as the trial validator, no assumed cutter radius.
            geom=machining["axis_geometry"](slot)
            distances={}
            for key,obj in zip(("top","bottom","drill"),[*films,drills[tree.nearest(geom)]]):
                a,b=nearest_points(geom,obj)
                gap=a.distance(b)
                distances[key]=dict(mm=round(gap,8),cut=list(a.coords[0]),object=list(b.coords[0]),
                    passGap=bool(gap>0 and (key=="drill" or gap+1e-7>=q["minimumMM"])))
            values.append(dict(ref=target["ref"],polygonMM=slot["contourMM"],areaMM2=region.area,
              errorMM=geom.exterior.hausdorff_distance(expected.exterior),distances=distances,
              passed=all(v["passGap"]for v in distances.values())))
        return dict(cutouts=values,unselectedClosedLoops=len(rings)-len(values),drills=len(drills),
                    outlineEnds=manufacturing_endpoints(payload),wholeBoardApproved=False,
                    passed=sum(x["passed"]for x in values),minimumMM=q["minimumMM"])


def contact_array(z,fp,parts,pins,review,forced,captured,ox,oy):
    """Bind identical collinear SMD fingers by position. Probe numbers can change
    on import. A trailing floating finger needs an independent rectangular flash."""
    names={r[1] for r in fp["components"]["rows"] if r[1] not in parts and r[2]=="T"}
    rows=[r for r in fp["pins"]["rows"] if r[1].rsplit("_",1)[0] in names and r[5]=="SMD"]
    if not rows and not review.get("contactSource"):
        return []
    require(any(n.endswith(".GBSL") for n in z.namelist()) and 2<=len(rows)<=64 and
            all(re.fullmatch("PAD[1-9][0-9]*",ref) for ref in names) and
            len({r[1].rsplit("_",1)[0] for r in rows})==len(rows)==len(names),"FLEX_PROBE_ARRAY")
    x,y,rotation=rows[0][9],rows[0][10],rows[0][13]
    require(rotation in (0,90,180,270) and all(r[4]=="T" and r[8]=="R" and
            r[9:]==rows[0][9:] and not r[11] and not r[12] for r in rows),"FLEX_PROBE_SHAPE")
    dx,dy=(y,x) if rotation%180 else (x,y)
    axis=0 if dx>dy else 1
    origin=rows[0][2+axis]
    require(all(abs(p[2+axis]-origin)<.001 for p in rows) and max(dx,dy)>2*min(dx,dy),"FLEX_PROBE_AXIS")
    values=sorted(r[3-axis] for r in rows)
    pitch=min(b-a for a,b in zip(values,values[1:]))
    require(pitch>min(dx,dy),"FLEX_PROBE_PITCH")
    flashes=[]
    for obj in GerberFile.from_string(z.read("Gerber_TopLayer.GTL").decode()).objects:
        if type(obj).__name__!="Flash" or not obj.polarity_dark:
            continue
        a=obj.converted(MM)
        if type(a.aperture).__name__!="RectangleAperture" or not all(
                abs(v/MIL-w)<.002 for v,w in zip([a.aperture.w,a.aperture.h],[dx,dy])):
            continue
        pt=[a.x/MIL-ox,a.y/MIL-oy]
        if abs(pt[axis]-origin)<.002:
            flashes.append(pt)
    flashes.sort(key=lambda p:p[1-axis])
    require(len(flashes) in (len(rows),len(rows)+1) and all(abs(math.dist(a,b)-pitch)<.003
            for a,b in zip(flashes,flashes[1:])),"FLEX_FLASH_PATTERN")
    original=review.pop("contactSource",[])
    require(captured or len(original)==len(flashes),"FLEX_CONTACT_COUNT")
    result=[];used=set()
    for i,point in enumerate(flashes):
        matches=[r for r in rows if math.dist(r[2:4],point)<.002]
        require(len(matches)<=1,"FLEX_FLASH_DUPLICATE")
        if matches:
            t=matches[0]
            ref,no=t[1].rsplit("_",1)
            components=[p for p in fp["components"]["rows"] if p[1]==ref]
            require(len(components)==1 and math.dist(components[0][3:5],point)<.002 and ref not in used,
                    "FLEX_PROBE_IDENTITY")
            used.add(ref);net=t[6];xy=t[2:4]
        else:
            require(i in (0,len(flashes)-1),"FLEX_INTERNAL_UNKNOWN")
            no=rows[0][1].rsplit("_",1)[1];net="";xy=[round(n,4) for n in point]
        if not captured:
            require(sum(r[3]==net and str(r[5])==no and math.dist(r[6:8],point)<.002 and
                    r[8]==rotation and r[10][1:3]==[x,y] for r in original)==1,"FLEX_ARCHIVE_CONTACT")
        label="FINGER"+str(i+1)
        require(label not in parts,"FLEX_CONTACT_NAME")
        parts[label]=[*xy,0,1]
        review["standalone"].append(label)
        forced.append(label)
        result.append((label,dict(number=no,net=net,layer=1,x=xy[0],y=xy[1],
                                  rotation=rotation,width=x,height=y,hole=0,shape="R")))
    require(used==names,"FLEX_PROBE_COUNT")
    fp["components"]["rows"]=[r for r in fp["components"]["rows"] if r[1] not in used]
    fp["pins"]["rows"]=[r for r in fp["pins"]["rows"] if r not in rows]
    return result


def flex_evidence(records,z):
    """Prove shape, layer, PI type and thickness by independent fabrication films."""
    from shapely import box
    regions=exchange["flex_regions"](records)
    expected=defaultdict(list)
    for a in regions:
        name="Gerber_BottomStiffenerLayer_pib_"+format(a["thicknessMM"],"g")+".GBSL"
        expected[name].append(box(*(n*MIL for n in a["boundsMil"])))
    require(set(expected)=={name for name in z.namelist() if "stiffener" in name.lower() or
            name.upper().endswith((".GBSL",".GTSL"))},"FLEX_FILM_SET")
    films={}
    for name,boxes in expected.items():
        raw=z.read(name)
        film=cam["read_film"](raw)[0]
        target=unary_union(boxes)
        error=target.symmetric_difference(film).area
        require(film.is_valid and abs(sum(p.area for p in boxes)-target.area)<1e-8 and
                target.boundary.hausdorff_distance(film.boundary)<.00002 and error<.002,"FLEX_FILM_GEOMETRY")
        films[name]=dict(areaMM2=film.area,differenceMM2=error)
    return dict(regions=regions,films=films)


def drill_inventory(records):
    # For these native exports the via drill file is an index into PTH.
    # Count a slot by its complete axis and tool, not its centre alone.
    def cuts(name):
        result=Counter()
        for x,y,u,v,d in records.get(name,[]):
            result[(*sorted(((x,y),(u,v))),d)]+=1
        require(all(n==1 for n in result.values()),"NC_DUPLICATE_CUT")
        return result
    plated=cuts("Drill_PTH_Through.DRL")
    vias=cuts("Drill_PTH_Through_Via.DRL")
    bare=cuts("Drill_NPTH_Through.DRL")
    require(not (vias-plated),"NC_VIA_NOT_IN_PTH")
    require(not (bare&plated),"NC_PLATING_CONFLICT")
    return dict(plated=len(plated),viaSubset=len(vias),nonPlated=len(bare),
                unique=len(plated)+len(bare),scope="through drill and slot records")

def extract(request):
    hashes = {}

    def read(k, path):
        f = Path(path)
        require(f.is_file() and f.stat().st_size <= 32*1024**2, "INPUT_LIMIT")
        payload = f.read_bytes()
        hashes[k] = sha256(payload).hexdigest()
        return payload

    if request.get("comparePaths"):
        from shapely import LineString
        def traces(lines):
            grouped=defaultdict(list)
            for net,layer,x,y,u,v,w in lines:
                require(net and layer in (1,2) and 0<w<=300 and math.hypot(u-x,v-y)>.0001,"LINE_SCOPE")
                grouped[(net,layer,w)].append(LineString([(x,y),(u,v)]))
            return {k:unary_union(v) for k,v in grouped.items()}
        a,b=map(traces,request["comparePaths"])
        require(a and a.keys()==b.keys(),"LINE_SET_CHANGED")
        result=[]
        for (n,l,w),first in a.items():
            second=b[n,l,w]
            # Screen only, never pass an altered trace as an unchanged one.
            # A different path still needs a separate write and fresh readback.
            # Keep the candidate centreline within the original copper
            # on both passes, with one third of its radius in reserve.
            limit=w/3
            if not first.buffer(limit).covers(second) or not second.buffer(limit).covers(first):
                return dict(bounded=False,net=n,layer=l)
            if not first.equals(second):
                result.append(dict(net=n,layer=l,width=w,envelopeMil=limit,
                              previousMil=first.length,proposedMil=second.length))
        return dict(bounded=True,changes=result)
    if request.get("cutoutReview"):
        result=review_cutouts(read("fabrication",request["fabrication"]),request)
        return dict(**result,hashes=hashes)
    if request.get("flexEvidence"):
        with archive(read("source",request["source"])) as source, archive(read("fabrication",request["fabrication"])) as z:
            name,_,entry=exchange["select"](source,request.get("boardName"))
            _,records,_=exchange["parse"](source.read(entry))
            return dict(boardName=name,hashes=hashes,flex=flex_evidence(records,z),
                        gerber=manufacturing_endpoints(z.read("Gerber_BoardOutlineLayer.GKO")))
    if request.get("trackBindings"):
        with archive(read("source",request["source"])) as z:
            name,_,target = exchange["select"](z,request.get("boardName"))
            _,records,_ = exchange["parse"](z.read(target))
            return dict(bindings=exchange["track_bindings"](records),pairs=exchange["differential_pairs"](records),
                        boardName=name,sha256=hashes["source"])
    if request.get("compareFabrication"):
        original = read("original",request["original"])
        reopened = read("reopened",request["reopened"])
        deltas={}
        additions={}
        pour_layers=request.get("newGroundLayers",[])
        require(isinstance(pour_layers,list) and all(l in (1,2) for l in pour_layers),"CAM_POUR_LAYERS")
        with archive(original) as a, archive(reopened) as b:
            require(set(a.namelist())==set(b.namelist()),"EDGE_CAM_FILES")
            extra=[]
            if request.get("assemblyLayers"):
                extra=sorted(n for n in a.namelist() if n.upper().endswith((".GTO",".GBO",".GTP",".GBP",".GDD")))
                require(any(n.upper().endswith(".GTO") for n in extra) and
                        any(n.upper().endswith(".GTP") for n in extra),"CAM_ASSEMBLY_FILMS_REQUIRED")
            for layer in ["Gerber_TopLayer.GTL","Gerber_BottomLayer.GBL","Gerber_TopSolderMaskLayer.GTS",
                          "Gerber_BottomSolderMaskLayer.GBS","Gerber_BoardOutlineLayer.GKO",*extra,
                          *sorted(name for name in a.namelist() if name.upper().endswith((".GBSL",".GTSL")))]:
                if layer not in a.namelist() and layer.endswith((".GTS",".GBS")):
                    continue
                load = cam["board_outline"] if layer.endswith(".GKO") else lambda raw: cam["read_film"](raw)[0]
                before,after=load(a.read(layer)),load(b.read(layer))
                area=before.symmetric_difference(after).area
                side={"Gerber_TopLayer.GTL":1,"Gerber_BottomLayer.GBL":2}.get(layer)
                if side in pour_layers:
                    lost=before.difference(after).area
                    require(math.isfinite(area) and area>.00001 and lost<1e-7,"CAM_POUR_LOST_OR_EMPTY")
                    additions[side]=round(after.difference(before).area,6)
                else:
                    require(math.isfinite(area) and area<1e-8,"EDGE_CAM_GEOMETRY")
                deltas[layer]=area
            drills={}
            indices={}
            for k in sorted(n for n in a.namelist() if n.upper().endswith(".DRL")):
                cuts=lambda raw:sorted((*c["axisMM"],c["diameterMM"]) for c in machining["drill_axes"](raw,0,0))
                old,new=cuts(a.read(k)),cuts(b.read(k))
                require(old==new,"EDGE_NC_CHANGED")
                drills[k]=len(old)
                indices[k]=old
            require(drills.get("Drill_PTH_Through.DRL"),"EDGE_PTH_REQUIRED")
            return dict(hashes=hashes,differenceMM2=deltas,drills=drills,nc=drill_inventory(indices),
                        **(dict(addedMM2=additions) if pour_layers else {}))
    if request.get("assemblyScreen"):
        return machining["assembly_screen"](request)
    if request.get("compatibility"):
        compat=runpy.run_path(str(Path(__file__).with_name("bench-compat.py")))
        return compat["prepare"](read("source",request["source"]),request,archive,exchange)
    if request.get("prepareReroute"):
        from base64 import b64encode
        raw=read("source",request["source"])
        proven=[]
        flex=None
        if request.get("pairedFabrication"):
            witness=extract(dict(source=request["source"],boardName=request.get("boardName"),
                                 fabrication=request["pairedFabrication"]))
            require(witness["hashes"]["source"]==hashes["source"] and
                    witness["hashes"]["fabrication"]==request.get("fabricationSha256"),"TEARDROP_SOURCE_CHANGED")
            proven=witness["identity"].get("witnessedDrops",[])
            flex=witness["identity"].get("flex",{}).get("regions")
        buf, info = exchange["prepare"](raw, request.get("boardName"), archive, request.get("alignment"),proven,flex)
        if proven:
            info["witnessedDrops"]=proven
            info["fabricationSha256"]=request["fabricationSha256"]
        return dict(info, payload=b64encode(buf).decode("ascii"))
    if request.get("referenceOnly"):
        inspect=runpy.run_path(str(Path(__file__).with_name("bench-pro.py")))["read_reference"]
        observed=inspect(read("source",request["source"]),read("fabrication",request["fabrication"]),archive)
        return dict(sourceHashes=hashes,**observed)
    if "eagleBoard" in request:
        reader=runpy.run_path(str(Path(__file__).with_name("bench-eagle.py")))
        data=reader["extract"](read("eagleBoard", request["eagleBoard"]),
                               read("eagleSchematic", request["eagleSchematic"]))
        return dict(hashes=hashes,**data)
    if "source" in request:
        raw = read("source", request["source"])
        if "boardName" not in request:
            with archive(raw) as z:
                boards = json.loads(z.read("project.json"))["boards"]
            if len(boards)>1:
                require(len(boards)<=8, "BOARD_NAME_REQUIRED")
                matched = []
                for name in boards:
                    try:
                        match = extract(dict(request, boardName=name))
                    except (LookupError,ValueError,TypeError):
                        continue
                    require(match["hashes"]["source"]==hashes["source"], "SOURCE_CHANGED")
                    matched.append(match)
                require(len(matched)==1, "BOARD_NAME_REQUIRED")
                return matched[0]
        data = project(raw,request.get("boardName"))
        fab = request["fabrication"]
    else:
        folder = Path(request["captureDirectory"])
        doc, routing = [json.loads(read(f, folder/f)) for f in ("pcb-document.json", "routing.json")]
        try:
            data = capture(doc,routing)
        except OutlineGap as error:
            with archive(read("fabrication",folder/"fabrication.zip")) as z:
                error.detail["gerber"]=manufacturing_endpoints(z.read("Gerber_BoardOutlineLayer.GKO"))
            raise
        if request.get("nativeSpacing"):
            data[5]["spacingMil"] = machining["spacing_matrix"](routing["ruleConfiguration"])
        fab = folder/"fabrication.zip"
    parts, pins, lines, via, pours, review, forced, bounds, radius, extents, arcs = data
    captured = "captureDirectory" in request
    require(3 <= len(parts)-len(review["standalone"]) <= 40 and len(pins)<=240 and len(lines)+len(arcs)<=2500
            and len(via)<=500, "BOARD_SIZE_LIMIT")
    with archive(read("fabrication", fab)) as z:
        require(not any(k.upper().endswith(".DRL") and k not in
                        ("Drill_PTH_Through.DRL","Drill_PTH_Through_Via.DRL","Drill_NPTH_Through.DRL") or
                        "INNER" in k.upper() or Path(k).suffix.upper().startswith(".G") and Path(k).suffix[2:].isdigit()
                        for k in z.namelist()), "TWO_LAYER_PTH_ONLY")
        if not captured and "source" in request:
            with archive(raw) as src:
                _,_,entry=exchange["select"](src,review["boardName"])
                _,records,_=exchange["parse"](src.read(entry))
                if records.get("FPC_FILL"):
                    review["flex"]=flex_evidence(records,z)
        shape = cam["board_outline"](z.read("Gerber_BoardOutlineLayer.GKO"))
        if captured:
            review["gerberOriginMil"] = [round(shape.bounds[j]/MIL-bounds[j],1) for j in range(2)]
        ox,oy = review["gerberOriginMil"]
        def local(geom):
            return translate(geom,-ox*MIL,-oy*MIL)
        shape = local(shape)
        probe = json.loads(z.read("FlyingProbeTesting.json"))
        for name,i in (("components",3),("pins",2)):
            for row in probe[name]["rows"]:
                row[i] -= ox
                row[i+1] -= oy
        stiff=[name for name in z.namelist() if name.upper().endswith((".GBSL",".GTSL")) or "stiffener" in name.lower()]
        if stiff:
            from shapely import get_parts
            regions=[]
            for name in stiff:
                require(re.fullmatch(r"Gerber_BottomStiffenerLayer_pib_[0-9.]+\.GBSL",name),"FLEX_UNVERIFIED_FILM")
                for part in get_parts(local(cam["read_film"](z.read(name))[0])):
                    require(part.geom_type=="Polygon" and part.equals(part.envelope),"FLEX_REGION_SHAPE")
                    regions.append([round(x/MIL,5) for x in part.bounds])
            require(0<len(regions)<=32,"FLEX_REGION_COUNT")
            review["viaRegionsMil"]=sorted(regions)
        contacts=contact_array(z,probe,parts,pins,review,forced,captured,ox,oy)
        packages={k:v for k,v in parts.items() if not any(label==k for label,_ in contacts)}
        pads = terminals(probe,packages,pins,review,forced,captured)
        parts.update(packages)
        if contacts:
            review["surfaceContacts"]=[name for name,_ in contacts]
            for name,t in contacts:
                pads[name]=[t]
        components = [dict(ref=ref, x=x, y=y, rotation=a%360, layer=l, pads=pads[ref], bounds=extents.get(ref))
                      for ref,(x,y,a,l) in sorted(parts.items())]
        require(shape.geom_type=="Polygon" and
                math.dist([v*MIL for v in bounds], shape.bounds)<.001, "FAB_OUTLINE_MISMATCH")
        from shapely import Polygon
        outline_slots=[machining["outline_slot"](hole) for hole in shape.interiors]
        available=[Polygon(h) for h in shape.interiors]
        for ring in review.get("cutContoursMil",[]):
            expected=Polygon([(x*MIL,y*MIL) for x,y in ring])
            matches=[i for i,h in enumerate(available) if h.exterior.hausdorff_distance(expected.exterior)<.002
                     and h.symmetric_difference(expected).area<.01]
            require(len(matches)==1,"FAB_CUT_CONTOUR_MISMATCH")
            available.pop(matches[0])
        if review.get("contourMil"):
            actual=Polygon(shape.exterior)
            expected=Polygon([(x*MIL,y*MIL) for x,y in review["contourMil"]])
            require(actual.is_valid and actual.exterior.hausdorff_distance(expected.exterior)<.002 and
                    actual.symmetric_difference(expected).area<.01,"FAB_CONTOUR_MISMATCH")
            review["contourBodies"]={c["ref"]:c["bounds"] for c in components if c.get("bounds")}
        else:
            require(abs(Polygon(shape.exterior).area-((bounds[2]-bounds[0])*(bounds[3]-bounds[1])-(4-math.pi)*radius**2)*MIL**2)<.01,
                    "FAB_CORNER_MISMATCH")
        def drill(name):
            if name not in z.namelist():
                return []
            return [(local(p),local(g),d) for p,g,d in cam["drill_table"](z.read(name))]
        holes = drill("Drill_PTH_Through.DRL")
        drills = drill("Drill_PTH_Through_Via.DRL")
        npth = drill("Drill_NPTH_Through.DRL")
        axes = machining["drill_axes"](z.read("Drill_NPTH_Through.DRL"),ox,oy) if npth else []
        plated_axes = machining["drill_axes"](z.read("Drill_PTH_Through.DRL"),ox,oy) if holes else []
        review.update(edgeContacts=[],mechanicalHoles=[],slots=[],platedSlots=[],outlineSlots=len(outline_slots))
        require(len(axes)==len(npth) and len(plated_axes)==len(holes),"DRILL_AXIS_COUNT")
        for slot in outline_slots:
            axis=machining["axis_geometry"](slot)
            dia=slot["diameterMM"]
            cut=axis.buffer(slot.get("marginMM",dia/2),quad_segs=512)
            require(not any(cut.intersects(g) for _,g,_ in holes+npth),"DUPLICATE_OUTLINE_CUT")
            axes.append(slot)
            npth.append((cut.envelope.centroid if slot.get("contourMM") else axis.centroid,cut,dia))
        for x,y,radius_mil in review.get("roundCuts",[]):
            cuts=[poly for _,poly,_ in npth if math.dist(poly.centroid.coords[0],(x*MIL,y*MIL))<.002
                  and poly.hausdorff_distance(Point(x*MIL,y*MIL).buffer(radius_mil*MIL,quad_segs=512))<.005]
            require(len(cuts)==1, "MULTILAYER_CUT_NOT_WITNESSED")
        review.update(pth=len(holes),npth=len(npth)-len(outline_slots),arcs=len(arcs))
        require(len(drills)==len(via), "FAB_VIA_COUNT")
        require(len(holes)+len(npth)<=len(pins)+len(via)+64, "EXCESS_HOLES")
        for _,x,y,d,_ in via:
            matches = [i for i,(pt,_,dia) in enumerate(drills) if math.dist((pt.x,pt.y,dia),(x*MIL,y*MIL,d*MIL))<.004]
            require(len(matches)==1, "FAB_VIA_POSITION")
            drills.pop(matches[0])
        films, strokes = {}, {1:[],2:[]}
        for side,k in enumerate(("Gerber_TopLayer.GTL", "Gerber_BottomLayer.GBL"), 1):
            raw = z.read(k)
            films[side] = local(cam["read_film"](raw)[0]).difference(unary_union([g for _,g,_ in npth]))
            for o in GerberFile.from_string(raw.decode()).objects:
                if isinstance(o,(Line,Arc)) and o.polarity_dark and hasattr(o.aperture,"diameter"):
                    strokes[side].append(o.converted(MM))
    remaining = list(holes)
    for ref,t in [(c["ref"],p) for c in components for p in c["pads"] if p["layer"] == 12]:
        ids = [i for i,(pt,_,_) in enumerate(remaining) if math.dist((pt.x,pt.y),(t["x"]*MIL,t["y"]*MIL))<.004]
        require(len(ids)==1, "FAB_COMPONENT_DRILL_MISMATCH")
        center, cut, diameter = remaining.pop(ids[0])
        axis=plated_axes.pop(ids[0])
        if not t["net"] and max(t["height"],t["width"])*MIL<=diameter+.0005:
            review["mechanicalHoles"].append(dict(ref=ref,number=t["number"],plated=True,
                xMil=t["x"],yMil=t["y"],diameterMM=diameter,gapMM=round(cut.distance(shape.exterior),7),
                crossesOutline=not shape.covers(cut)))
        edge=machining["edge_contact"](shape,films,center,cut,diameter,t,ref)
        if edge:
            review["edgeContacts"].append(edge)
            if ref not in forced:
                forced.append(ref)
            if "portMil" in edge:
                t["escape"]=edge["portMil"]
        x0,y0,x1,y1 = cut.bounds
        # The old probe field HOLE_SIZE is the overall length of a slot,
        # not its tool diameter. Keep the drill outline relative to the pad.
        require(max(x1-x0,y1-y0)/MIL <= max(t["width"],t["height"])+.2, "DRILL_OUTSIDE_PAD")
        theta = math.radians(t["rotation"])
        a,b,u,v=axis["axisMM"]
        dx,dy = (u-a)/MIL/2,(v-b)/MIL/2
        if math.hypot(dx,dy)>.0001:
            review["platedSlots"].append(dict(ref=ref,number=t["number"],net=t["net"],**axis))
        t["drill"] = [round(diameter/MIL,5), round(dx*math.cos(theta)+dy*math.sin(theta),5),
                      round(dy*math.cos(theta)-dx*math.sin(theta),5)]
    for _,x,y,d,_ in via:
        ids = [i for i,(pt,_,dia) in enumerate(remaining) if math.dist((pt.x,pt.y,dia),(x*MIL,y*MIL,d*MIL))<.004]
        require(len(ids)==1, "FAB_PRIMARY_VIA_POSITION")
        remaining.pop(ids[0])
    secured=review.get("protectedVias",[])
    if secured:
        require(len({v["id"] for v in secured})==len(secured),"LOCKED_VIA_DUPLICATE")
        secured.sort(key=lambda v:(v["x"],v["y"],v["id"]))
        for i,v in enumerate(secured,1):
            x,y,d,w=(v[k] for k in ("x","y","hole","diameter"))
            ref="FIXEDVIA"+str(i)
            require(ref not in parts and ref not in review["standalone"],"AMBIGUOUS_DRILL_ID")
            same=[j for j,t in enumerate(via) if t==["",x,y,d,w]]
            require(len(same)==1, "LOCKED_VIA_UNBOUND")
            center=Point(x*MIL,y*MIL)
            ring=center.buffer(w*MIL/2-.001,quad_segs=128).difference(center.buffer(d*MIL/2+.001,quad_segs=128))
            require(ring.area>0 and shape.covers(ring) and all(f.covers(ring) for f in films.values()),
                    "LOCKED_VIA_ANNULUS")
            via.pop(same[0])
            v.update(ref=ref)
            review["standalone"].append(ref)
            forced.append(ref)
            components.append(dict(ref=ref,x=x,y=y,rotation=0,layer=1,bounds=None,pads=[
                dict(number="1",net="",layer=12,x=x,y=y,rotation=0,width=w,height=w,hole=d,shape="C",
                     protectedVia=True,drill=[d,0,0])]))
    # Some hole-only standalone pads have no flying probe row. Never turn a
    # copper-bearing, unidentified plated hole into a mechanical exclusion.
    for i,(pt,cut,dia) in enumerate(remaining+npth):
        if i<len(remaining):
            require(captured and all(film.intersection(cut.buffer(.0003).difference(cut)).area<1e-10
                                     for film in films.values()),
                    "UNBOUND_PLATED_HOLE")
        ref = "DRILL"+str(i+1)
        review["mechanicalHoles"].append(dict(ref=ref,number="1",plated=i<len(remaining),
            xMil=pt.x/MIL,yMil=pt.y/MIL,diameterMM=dia,gapMM=round(cut.distance(shape.exterior),7),
            crossesOutline=not shape.covers(cut)))
        require(ref not in parts and ref not in review["standalone"], "AMBIGUOUS_DRILL_ID")
        x,y = pt.x/MIL,pt.y/MIL
        x0,y0,x1,y1 = cut.bounds
        land = dict(x=x,y=y,number="1",layer=12,net="",rotation=0,width=(x1-x0)/MIL,
                    height=(y1-y0)/MIL,shape="O",hole=dia/MIL,unplated=i>=len(remaining))
        if i>=len(remaining):
            slot = dict(ref=ref,gapsMM=review.get("slotRulesMM") or {},**axes[i-len(remaining)])
            review["slots"].append(slot)
            if slot.get("contourMM"):
                land.update(shape="R",slot=slot)
            else:
                a,b,u,v=slot["axisMM"]
                length=math.hypot(u-a,v-b)
                land.update(width=(dia+length)/MIL,height=dia/MIL,rotation=math.degrees(math.atan2(v-b,u-a))%360,
                            drill=[dia/MIL,length/MIL/2,0],slot=slot)
        components.append(dict(ref=ref,x=x,y=y,rotation=0,layer=1,pads=[land],bounds=None))
        forced.append(ref)
        review["standalone"].append(ref)
    review.update(standalonePads=len(review["standalone"]),
                  physicalStandalonePads=len(review["standalone"])-len(npth))
    require(len(review["standalone"])<=64 and len(pins)<=240, "BOARD_SIZE_LIMIT")
    for ref, key, net, x, y, drill, diameter in review["embedded"]:
        # Keep a real, component-relative through contact even when moving
        # its package. It is neither a free route via nor a separate body.
        require(net and 0<drill<diameter, "UNBOUND_EMBEDDED_VIA")
        pads[ref].append(dict(number="@via-"+key,net=net,layer=12,x=x,y=y,rotation=0,width=diameter,
                              height=diameter,shape="C",hole=drill,drill=[drill,0,0],embedded=True))
    match_strokes(lines,arcs,strokes,ox,oy,captured)
    require(all(ref and len(ref)<=100 and isinstance(ref,str) for ref in parts), "INVALID_DESIGNATOR")
    require(all(t["layer"] in (1,2,12) and isinstance(t["net"],str) for c in components for t in c["pads"]),
            "PAD_BINDING")
    require(all(layer in (1,2) for _,layer,*_ in lines), "LINE_LAYER")
    if review.get("spacingMil"):
        review["padCategories"]={c["ref"]:{p["number"]:machining["pad_kind"](p) for p in c["pads"]} for c in components}
    if review.get("componentShapes"):
        review["pinProjection"]=machining["pin_projection"](components,review["componentShapes"])
    if review["edgeContacts"]:
        require(not review.get("contourMil"),"CONTOUR_EDGE_PROCESS_REQUIRED")
        review["castellations"]=machining["castellation_screen"](review["edgeContacts"],bounds,radius)
        films={layer:film.intersection(shape) for layer,film in films.items()}
    witnessed=[]
    reference=None
    if request.get("referenceNet"):
        require(captured and isinstance(request["referenceNet"],str) and not request.get("trials"),"REFERENCE_CAPTURE_ONLY")
        # No implicit fill across unknown mechanical/flex/no-pour restrictions.
        skip=next((name for value,name in [(pours,"existing_pours"),(review.get("regions"),"restricted_region"),
            (review.get("edgeContacts"),"edge_process"),(review.get("viaRegionsMil"),"flex"),
            (review.get("extras"),"special_copper"),(arcs,"curved_routes")] if value),None)
        reference=dict(net=request["referenceNet"],returnPairs=request.get("returnPairs"),signalNets=request.get("signalNets"),board=shape,lines=lines,holes=[h for _,h,_ in holes+npth],
                       gap=.30,neck=.25,skip=skip,locate=request.get("locateGaps",False))
    connectivity = islands(films, holes, components,review.get("unlinkedDrops",[]),witnessed,reference)
    if witnessed:
        review["witnessedDrops"]=witnessed
    connectivity["slotGaps"] = machining["slot_gaps"](review["slots"],lines,via)
    # Manufacturing copper is background context in A only. Never expose the
    # artwork to the blind placer or reuse it in a detached route trial.
    def artwork(film):
        loops = []
        for polygon in cam["polygons"](film.simplify(.003)):
            for ring in [polygon.exterior, *polygon.interiors]:
                loops.append([[round(x/MIL,3),round(y/MIL,3)] for x,y in ring.coords])
        return loops
    return dict(hashes=hashes, components=components, bounds=bounds, radius=radius,
                films=[artwork(films[l]) for l in (1,2)] if (pours or review["extras"]) and "trials" not in request else None,
                forced=forced, lines=lines, vias=via, pours=len(pours), identity=review, connectivity=connectivity)



def drill_contact_check(items, group):
    """Independently subtract the NC bore from nets with no reliable annulus.

    A centreline junction hidden inside the cut can look connected in the
    object graph. Reconstruct surviving islands from pads, traces and vias.
    No connection is credited for the removed disk itself.
    """
    from shapely.affinity import scale
    from shapely import LineString
    pads = [p for c in group["components"] for p in c["pads"]]
    suspect = {p["net"] for p in pads if p["net"] and p["layer"] == 12 and p.get("drill")
               and min(p["width"], p["height"]) <= p["drill"][0]+.01}
    if not suspect:
        return None
    pins, cuts = [], []
    for c in group["components"]:
        selected = [p for p in c["pads"] if p["net"] in suspect]
        if selected:
            pins.append(dict(ref=c["ref"], pads=selected))
        for p in selected:
            if p["layer"] != 12 or not p.get("drill"):
                continue
            diameter, dx, dy = p["drill"]
            a = math.radians(p["rotation"])
            u = (dx*math.cos(a)-dy*math.sin(a))*MIL
            v = (dx*math.sin(a)+dy*math.cos(a))*MIL
            x, y = p["x"]*MIL, p["y"]*MIL
            axis = LineString([(x-u,y-v),(x+u,y+v)]) if u or v else Point(x,y)
            # Do not credit a sub-resolution annulus due to export rounding.
            cuts.append((Point(x,y), axis.buffer((diameter+.01)*MIL/2, quad_segs=96), diameter*MIL))
    for net,x,y,drill,_ in group["vias"]:
        if net in suspect:
            centre=Point(x*MIL,y*MIL)
            cuts.append((centre,centre.buffer(drill*MIL/2,quad_segs=96),drill*MIL))
    films = {side:scale(unary_union([s for _,n,layer,s,_ in items if n in suspect and layer in (12,side)]),
                        xfact=MIL,yfact=MIL,origin=(0,0)) for side in (1,2)}
    checked=islands(films,cuts,pins)
    return {k:checked[k] for k in ("opens","unresolved","shorts")}


def validate(data, rules, group, plane=None, compound=(), geometry=None, trial=None, tune=False, shadow=None):
    """Independent geometric check of a detached candidate, in mils."""
    from shapely import LineString, STRtree, box
    from shapely.affinity import rotate

    x0,y0,x1,y1 = data["bounds"]
    r = data["radius"]
    outline = box(x0+r,y0+r,x1-r,y1-r)
    if r:
        outline = outline.buffer(r,quad_segs=48)
    if (geometry or {}).get("contourMil"):
        from shapely import Polygon
        require(not plane, "CONTOUR_PLANE_UNSUPPORTED")
        outline=Polygon(geometry["contourMil"])
        require(outline.is_valid and outline.area>0, "INVALID_CONTOUR")
    border = outline.buffer(-rules["edge"]+.0001)
    items, parent, failures = [], [], []
    geo=geometry or {}
    slots=geo.get("slots",[])
    edges={r["land"]:r for r in geo.get("edgeContacts",[])}
    matrix=geo.get("spacingMil")
    slot_gaps=machining["slot_gaps"](slots,group["lines"],group["vias"],None if matrix else rules["clearance"])
    edge_approaches=[]
    for row in slot_gaps:
        if not row["passGap"]:
            failures.append(["SLOT_CLEARANCE",row["slot"],row["net"],row["kind"],row["gapMM"],row["requiredMM"]])
    inherited, exclusions, package_of = [], [], {}
    joined = {name:i for i,lands in enumerate(compound) for name in lands}
    nets = defaultdict(list)

    categories,bores=[],[]
    def add(kind, net, layer, shape, name, category=None):
        categories.append(category or ("track" if kind=="line" else kind))
        i = len(items)
        parent.append(i)
        items.append((kind,net,layer,shape,name))
        if not border.covers(shape):
            failures.append(["PLATED_EDGE_REVIEW" if kind=="pad" and name in edges else "EDGE", name])
        if kind=="pad" and net:
            nets[net].append(i)

    def root(i):
        while parent[i]!=i:
            parent[i]=parent[parent[i]]
            i=parent[i]
        return i

    original = {c["ref"]:c for c in data["groups"][0]["components"]}
    require(len(group["components"])==len(original), "MISSING_COMPONENT")
    for c in group["components"]:
        prev = original.pop(c["ref"])
        require(c["layer"]==prev["layer"] and len(c["pads"])==len(prev["pads"]), "FOOTPRINT_CHANGED")
        control=group["tag"]=="B" or (group.get("congestion") or {}).get("base")=="B"
        if trial and c["ref"]==trial["ref"] and not control:
            require(prev["locked"] and c["locked"] and [prev["x"],prev["y"]]==trial["before"] and
                    prev["rotation"]==c["rotation"] and [c["x"],c["y"]]==trial["after"] and
                    0<math.dist(trial["before"],trial["after"])*MIL<=trial["maxMM"]+1e-7,
                    "MECHANICAL_TRIAL_MOVED")
        elif prev["locked"] or group["tag"]=="B":
            require(all(prev[k]==c[k] for k in ("x","y","rotation")), "LOCK_CHANGED")
        delta = math.radians(c["rotation"]-prev["rotation"])
        if geo.get("contourMil") and any(c[k]!=prev[k] for k in ("x","y","rotation")):
            from shapely.affinity import translate
            b=geo.get("contourBodies",{}).get(c["ref"])
            if not b:
                failures.append(["BODY_EXTENTS_REQUIRED",c["ref"]])
            else:
                body=box(b["minX"],b["minY"],b["maxX"],b["maxY"])
                moved=translate(rotate(body,delta,origin=(prev["x"],prev["y"]),use_radians=True),
                                c["x"]-prev["x"],c["y"]-prev["y"])
                if not outline.covers(moved):
                    failures.append(["BODY_OUTSIDE_CONTOUR",c["ref"]])
        for p,t in zip(c["pads"],prev["pads"],strict=True):
            name = c["ref"]+"."+p["number"]
            x,y,w,h = (p[k] for k in ("x","y","width","height"))
            dx,dy = t["x"]-prev["x"],t["y"]-prev["y"]
            expected = [c["x"]+math.cos(delta)*dx-math.sin(delta)*dy,
                        c["y"]+math.sin(delta)*dx+math.cos(delta)*dy]
            require(p.get("drill")==t.get("drill") and p.get("polygon")==t.get("polygon") and all(p[k]==t[k] for k in ("number","net","layer","shape","width","height","hole"))
                    and math.dist((x,y),expected)<.0001 and
                    abs((p["rotation"]-t["rotation"]-math.degrees(delta)+180)%360-180)<.0001,
                    "PAD_TRANSFORM")
            package_of[name]=c["ref"]
            if (t.get("slot") or {}).get("contourMM"):
                from shapely import Polygon
                slot=t["slot"]
                require(prev["locked"] and p.get("slot")==slot,"OUTLINE_SLOT_CHANGED")
                shape=Polygon([(u/MIL,v/MIL) for u,v in slot["contourMM"]]).buffer(slot["marginMM"]/MIL)
            elif p.get("polygon"):
                from shapely import Polygon
                shape=Polygon([(x+u,y+v) for u,v in p["polygon"]])
                require(shape.is_valid and shape.covers(Point(x,y)), "PAD_POLYGON_INVALID")
                shape=shape.buffer(.0021)
            elif p["shape"]=="octagon":
                from shapely import Polygon
                shape=Polygon([(x+w/2*math.cos((i+.5)*math.pi/4)/math.cos(math.pi/8),
                                y+h/2*math.sin((i+.5)*math.pi/4)/math.cos(math.pi/8)) for i in range(8)])
            elif p["shape"]=="C":
                require(abs(w-h)<.01,"ELLIPTICAL_CIRCLE")
                shape = Point(x,y).buffer(w/2,quad_segs=48)
            elif p["shape"]=="O":
                a,b=max(0,w-h)/2,max(0,h-w)/2
                shape = LineString([(x-a,y-b),(x+a,y+b)]).buffer(min(w,h)/2,quad_segs=48)
            else:
                shape = box(x-w/2,y-h/2,x+w/2,y+h/2)
            if p.get("restrict"):
                extent=p["restrict"]/2
                exclusions.append((name,Point(x,y).buffer(extent,quad_segs=48)))
            shape=rotate(shape,p["rotation"],origin=(x,y))
            if name in edges:
                edge=edges[name]
                require(prev["locked"] and math.dist((x,y),(edge["xMil"],edge["yMil"]))<.001 and
                        p["net"]==edge["net"],"EDGE_CONTACT_CHANGED")
                if edge.get("portMil"):
                    port=Point(*edge["portMil"])
                    require(p.get("escape")==edge["portMil"] and shape.contains(port) and
                            port.distance(Point(x,y))>edge["diameterMM"]/MIL/2,"EDGE_PORT_CHANGED")
                    edge_approaches.append(dict(land=name,net=p["net"],port=edge["portMil"],
                      insetMM=round(port.distance(outline.exterior)*MIL,6),
                      landed=any(layer in (1,2) and net==p["net"] and
                                 min(port.distance(Point(a,b)),port.distance(Point(u,v)))<.0001
                                 for net,layer,a,b,u,v,_ in group["lines"])))
                    shape=shape.intersection(outline).difference(Point(x,y).buffer(edge["diameterMM"]/MIL/2))
            category=geo.get("padCategories",{}).get(c["ref"],{}).get(t["number"],machining["pad_kind"](t)) if matrix else None
            if matrix and t.get("drill") and category not in ("slot","hole"):
                dia,dx,dy=t["drill"]
                cut=LineString([(x-dx,y-dy),(x+dx,y+dy)]).buffer(dia/2,quad_segs=48)
                bores.append((len(items),rotate(cut,p["rotation"],origin=(x,y))))
            add("pad",p["net"],p["layer"],shape,name,category)
    for i,(net,layer,x,y,u,v,w) in enumerate(group["lines"]):
        require(net in nets and layer in (1,2) and w==rules["widths"].get(net,rules["width"]), "BAD_TRACK")
        add("line",net,layer,LineString([(x,y),(u,v)]).buffer(w/2,quad_segs=48),"L"+str(i))
    for i,(net,x,y,drill,dia) in enumerate(group["vias"]):
        require(net in nets and (drill,dia)==(rules["viaDrill"],rules["viaDiameter"]), "BAD_VIA")
        if geo.get("viaRegionsMil") and not any(min(x-a,y-b,c-x,d-y)>=dia/2 for a,b,c,d in geo["viaRegionsMil"]):
            failures.append(["VIA_OUTSIDE_STIFFENER",i,net,x,y])
        if matrix:
            bores.append((len(items),Point(x,y).buffer(drill/2,quad_segs=48)))
        add("via",net,12,Point(x,y).buffer(dia/2,quad_segs=48),"V"+str(i))
    if tune:
        require(matrix and not plane and len(group["lines"])<=2400,"PAIR_TUNING_SCOPE")
        return machining["tune_pairs"](group["lines"],rules["differentialPairs"],border,items,categories,bores,
                                       matrix,rules,exclusions)
    lengths=machining["pair_lengths"](group["lines"],rules.get("differentialPairs",[]))
    index = STRtree([r[3] for r in items])
    pair_gaps={frozenset((p["positive"],p["negative"])):p["minGapMil"] for p in rules.get("differentialPairs",[])}
    radius = max([rules["clearance"],*pair_gaps.values()])
    if matrix:
        radius=max(radius,max(v for row in matrix.values() for v in row.values()))
    for label,area in exclusions:
        for i in index.query(area,predicate="intersects"):
            kind,_,_,_,name=items[i]
            if kind!="pad":
                failures.append(["RESTRICT",label,name])
    for i,(kind,net,layer,shape,name) in enumerate(items):
        for j in index.query(shape,predicate="dwithin",distance=radius+.0001):
            if j>=i:
                continue
            other,n,l,g,label = items[j]
            if layer!=12 and l!=12 and layer!=l:
                continue
            gap=shape.distance(g)
            clearance=machining["pair_limit"](matrix,categories[i],categories[j],rules["clearance"])
            if kind==other=="line" and pair_gaps:
                clearance=max(clearance,pair_gaps.get(frozenset((net,n)),0))
            if (kind==other=="pad" and not net and not n and gap==0 and name in joined and
                    package_of[name]==package_of[label] and joined[name]==joined.get(label)):
                continue
            if not net or net!=n:
                if gap<clearance-.0001:
                    if gap>0 and kind==other=="pad" and package_of[name]==package_of[label]:
                        inherited.append(["FOOTPRINT_INTERNAL_GAP",name,label,round(gap,5)])
                    detail=[clearance,categories[i],categories[j]] if matrix else []
                    failures.append(["SHORT" if gap==0 else "GAP",name,label,round(gap,5),*detail])
            elif kind=="via" and other!="line" and gap<clearance-.0001:
                failures.append(["VIA_CLEARANCE",name,label])
            elif gap==0:
                parent[root(i)]=root(int(j))
    for i,cut in bores:
        _,net,_,_,name=items[i]
        for j in index.query(cut,predicate="dwithin",distance=radius+.0001):
            _,other,_,copper,ref=items[j]
            if i==j or (net and net==other) or categories[j] in ("slot","hole"):
                continue
            required=matrix["hole"][categories[j]]
            gap=cut.distance(copper)
            if gap<required-.0001:
                failures.append(["HOLE_GAP",name,ref,round(gap,5),required])
    missing={net:len({root(i) for i in ids})-1 for net,ids in nets.items()}
    copper=None
    if plane:
        builder=runpy.run_path(str(Path(__file__).with_name("bench-planes.py")))["ground_fill"]
        copper=builder(plane,rules,group,outline,items,exclusions)
        if copper["stitches"]:
            changed=dict(group,lines=group["lines"]+copper["spokes"],vias=group["vias"]+copper["stitches"])
            report=validate(data,rules,changed,dict(plane,stitchLimit=0),compound,geometry)
            report["plane"].update(copper)
            return report
        missing[plane["net"]]=max(0,copper["returnGroups"]-1)+len(copper["missing"])
        if copper["missing"]:
            failures.append(["UNRESOLVED_PLANE_CONTACT",*copper["missing"]])
    drill_check=drill_contact_check(items,group)
    if drill_check:
        for net in drill_check["opens"]:
            missing[net]=max(1,missing[net])
            failures.append(["OPEN_AFTER_DRILL",net])
        for pin in drill_check["unresolved"]:
            failures.append(["UNRESOLVED_AFTER_DRILL",pin])
        for nets_in_short in drill_check["shorts"]:
            failures.append(["SHORT_AFTER_DRILL",*nets_in_short])
    remaining=sum(missing.values())
    if not failures and not remaining and group["status"]=="found":
        for p in lengths:
            if not p["passed"]:
                failures.append(["DIFFERENTIAL_LENGTH",p["name"],p["deltaMil"],p["toleranceMil"]])
    analysis={}
    if shadow and not failures and not remaining and group["status"]=="found":
        require(not plane and not trial and not group.get("deferred") and not geo.get("regions") and not geo.get("contourMil"),"GAP_SCOPE")
        builder=runpy.run_path(str(Path(__file__).with_name("bench-planes.py")))["ground_fill"]
        probe=builder(dict(net=shadow,gap=max(6.0,rules["clearance"]),neck=max(10,rules["width"]),
                     stitchLimit=0,monitor=[]),rules,group,outline,items,exclusions)
        if probe["returnGroups"]==1 and not probe["missing"]:
            by_net=defaultdict(float)
            for gap in probe["gaps"]:
                by_net[gap["net"]]+=gap["mm"]
            analysis["referenceTrial"]=dict(mm=probe["monitoredMM"],uncoveredMM=probe["unsupportedMM"],
                largestMM=probe["longestGapMM"],byNet=by_net,discarded=probe["discardedIslands"])
    return dict(**analysis,**({"pairLengths":lengths} if lengths else {}),plane=copper,slotGaps=slot_gaps,edgeApproaches=edge_approaches,remaining=remaining,disconnected={k:v for k,v in missing.items() if v},
                issues=failures[:20],issueCount=len(failures),internalGaps=inherited,
                eligible=group["status"]=="found" and not failures and not remaining)


def evaluate(request):
    if set(request)=={"referenceTrials"}:
        cases=request["referenceTrials"]
        require(isinstance(cases,list) and 1<=len(cases)<=24,"REFERENCE_TRIAL_COUNT")
        trial=runpy.run_path(str(Path(__file__).with_name("bench-planes.py")))["controller_trial"]
        return [trial(case, projection_only=True) for case in cases]
    if set(request)=={"controllerTrials"}:
        cases=request["controllerTrials"]
        require(isinstance(cases,list) and 1<=len(cases)<=4,"CONTROLLER_TRIAL_COUNT")
        trial=runpy.run_path(str(Path(__file__).with_name("bench-planes.py")))["controller_trial"]
        return [trial(case) for case in cases]
    if request == {"checkRuntime": True}:
        # Imports above load the same CAM, drill and geometry readers as a live review.
        return {"runtime": "ready", "designOpened": False}
    data=extract(request)
    if "trials" not in request:
        return data
    test=request["trials"]
    require(data["hashes"]==test["sourceHashes"] and data["bounds"]==test["bounds"]
            and data["radius"]==test["radius"], "SOURCE_CHANGED")
    trial=request.get("mechanicalTrial")
    if trial:
        require("captureDirectory" in request and not request.get("groundPlane") and trial["ref"] in request["locked"]
                and trial["ref"] not in data["forced"] and 0<trial["maxMM"]<=8 and
                len([c for c in data["components"] if c["ref"]==trial["ref"] and
                     [c["x"],c["y"]]==trial["before"]])==1, "MECHANICAL_TRIAL_LOCKED")
    return [validate(test,request["rules"],g,request.get("groundPlane"),
                     data["connectivity"].get("compoundLands",[]),data["identity"],trial,request.get("tunePairs",False),request.get("scoreGround")) for g in test["groups"][1:]]


if __name__ == "__main__":
    try:
        print(json.dumps(evaluate(json.load(sys.stdin)), allow_nan=False))
    except Exception as exc:
        print(json.dumps({"error":exc.detail if isinstance(exc,OutlineGap) else str(exc)[:160], "kind":type(exc).__name__}))
        sys.exit(1)
