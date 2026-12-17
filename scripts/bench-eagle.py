"""Read paired EAGLE XML drawings as a non-writable design reference in mils."""
from collections import defaultdict
import math
import re
import xml.etree.ElementTree as ET


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unique(rows, key):
    entries = {}
    for row in rows:
        k = key(row)
        require(k not in entries, "EAGLE_DUPLICATE_ID")
        entries[k] = row
    return entries


def document(raw, kind):
    require(len(raw) <= 8*1024**2 and b"\x00" not in raw and b"<!ENTITY" not in raw and
            not re.search(br"<!DOCTYPE[^>]*\[", raw), "EAGLE_UNSAFE_XML")
    doc = ET.fromstring(raw)
    require(doc.tag == "eagle" and len(doc.findall("drawing/"+kind)) == 1, "EAGLE_DOCUMENT")
    return doc.find("drawing/"+kind)


def mil(text):
    val = float(text[:-3]) if text.endswith("mil") else float(text.removesuffix("mm"))/.0254
    require(math.isfinite(val) and abs(val)<100000, "EAGLE_COORDINATE")
    return round(val, 6)


def angle(o):
    rot = o.get("rot","R0")
    require(re.fullmatch(r"S?M?R-?[\d.]+",rot), "EAGLE_ROTATION")
    return float(rot.split("R")[1])%360, "M" in rot


def outline(board):
    edges = [p for p in board.find("plain") if p.get("layer")=="20"]
    require(len(edges) in (4,8) and all(p.tag=="wire" for p in edges), "EAGLE_CUT_OR_OUTLINE")
    points, radii, sides = defaultdict(int), [], []
    for p in edges:
        x,y,u,v = [mil(p.attrib[k]) for k in ("x1","y1","x2","y2")]
        points[x,y] += 1
        points[u,v] += 1
        if p.get("curve"):
            require(abs(float(p.get("curve")))==90 and abs(abs(u-x)-abs(y-v))<.001, "EAGLE_ARC")
            radii.append(abs(u-x))
        else:
            require((x==u)!=(y==v), "EAGLE_NON_RECTANGULAR")
            sides.append((x,y,u,v))
    require(len(sides)==4 and len(radii) in (0,4) and all(n==2 for n in points.values()),"EAGLE_OUTLINE")
    xs,ys = zip(*points)
    bounds = [min(xs),min(ys),max(xs),max(ys)]
    require(all((x==u and x in (min(xs),max(xs))) or (y==v and y in (min(ys),max(ys)))
                for x,y,u,v in sides) and len(set(round(r,3) for r in radii))<=1, "EAGLE_OUTLINE")
    return bounds, radii[0] if radii else 0


def schematic_pads(sheet):
    parts = unique(sheet.findall("parts/part"), lambda p:p.attrib["name"])
    sets = unique(((l.get("name"), l.get("urn"), d.get("name"), d) for l in sheet.findall("libraries/library")
                   for d in l.findall("devicesets/deviceset")), lambda t:t[:3])
    mapping = {}
    for net in sheet.findall("sheets/sheet/nets/net"):
        for pin in net.findall("segment/pinref"):
            ref = pin.attrib["part"]
            part = parts[ref]
            lib = sets[part.get("library"),part.get("library_urn"),part.get("deviceset")][3]
            device, = [d for d in lib.findall("devices/device") if d.get("name","")==part.get("device","")]
            if not device.get("package"):
                continue  # power and other schematic-only symbols
            conn, = [c for c in device.findall("connects/connect") if
                     c.get("gate")==pin.get("gate") and c.get("pin")==pin.get("pin")]
            for pad in conn.attrib["pad"].split():
                key = (ref,pad)
                row = (net.attrib["name"],device.attrib["package"])
                require(mapping.setdefault(key,row)==row,"EAGLE_AMBIGUOUS_SYMBOL_PIN")
    return mapping


def extract(board_bytes, schematic_bytes):
    b = document(board_bytes,"board")
    s = document(schematic_bytes,"schematic")
    require(len(s.findall("sheets/sheet"))==1,"ONE_SHEET_REQUIRED")
    params = {r.get("name"):r.get("value") for r in b.findall("designrules/param")}
    require(params.get("layerSetup")=="(1*16)", "EAGLE_TWO_LAYERS_REQUIRED")
    actual, lines, vias, fills = {}, [], [], []
    elements = unique(b.findall("elements/element"),lambda e:e.attrib["name"])
    def annulus(o,what):
        drill = mil(o.attrib["drill"])
        ring = min(mil(params["rlMax"+what]),max(mil(params["rlMin"+what]),drill*float(params["rv"+what])))
        return drill, max(mil(o.get("diameter","0")),drill+2*ring)
    for sig in b.findall("signals/signal"):
        net = sig.attrib["name"]
        for item in sig:
            if item.tag=="contactref":
                key = (item.attrib["element"],item.attrib["pad"])
                link = (net,elements[key[0]].attrib["package"])
                require(actual.setdefault(key,link)==link,"EAGLE_AMBIGUOUS_PAD")
            elif item.tag=="via":
                require(item.get("extent")=="1-16","EAGLE_BLIND_VIA")
                vias.append([net,mil(item.get("x")),mil(item.get("y")),*annulus(item,"ViaOuter")])
            elif item.tag=="wire":
                require(not item.get("curve") and item.get("layer") in ("1","16"),"EAGLE_WIRE_LAYER_OR_ARC")
                lines.append([net,1 if item.get("layer")=="1" else 2,
                              *[mil(item.attrib[k]) for k in ("x1","y1","x2","y2","width")]])
            elif item.tag=="polygon":
                fills.append(net)
            else:
                raise ValueError("EAGLE_SIGNAL_PRIMITIVE")
    expect = schematic_pads(s)
    require(actual==expect,"EAGLE_SCHEMATIC_BOARD_MISMATCH")
    problems=set()
    try:
        bounds,radius = outline(b)
    except ValueError as err:
        problems.add(str(err))
    for p in b.find("plain"):
        if p.get("layer") in ("41","42","43","46") or p.tag=="hole":
            problems.add("BOARD_RESTRICT_OR_MILLING")
        if p.get("layer") in ("1","16") and p.tag!="text":
            problems.add("BOARD_LOCAL_COPPER")
    packs = unique(((l.get("name"), p.get("name"), p) for l in b.findall("libraries/library")
                    for p in l.findall("packages/package")),lambda v:v[:2])
    parts, forced, consumed = [], [], set()
    for ref,e in sorted(elements.items()):
        package = packs[e.get("library"),e.get("package")][2]
        a,mirror = angle(e)
        x,y = mil(e.get("x")),mil(e.get("y"))
        cos,sin = math.cos(math.radians(a)),math.sin(math.radians(a))
        pads, protect = [], 0
        def xy(px,py):
            u,v=mil(px)*(-1 if mirror else 1),mil(py)
            return round(x+cos*u-sin*v,6),round(y+cos*v+sin*u,6)
        for p in package:
            layer = p.get("layer")
            if layer in ("20","46","43"):
                problems.add("PACKAGE_CUT_OR_VIA_RESTRICT")
            if layer in ("1","16") and p.tag!="smd":
                problems.add("PACKAGE_LOCAL_COPPER")
            if layer in ("41","42"):
                # Enclose a concentric mounting/fiducial keepout in a locked
                # square on both layers. Reject unsupported complex keepouts.
                margin=mil(p.get("width","0"))/2
                if p.tag=="circle":
                    extent=math.hypot(mil(p.get("x")),mil(p.get("y")))+mil(p.get("radius"))
                elif p.tag=="wire" and abs(float(p.get("curve","0"))) in (0,90,180):
                    extent=max(math.hypot(mil(p.get(u)),mil(p.get(v))) for u,v in (("x1","y1"),("x2","y2")))
                elif p.tag=="polygon" and (not any(t.get("curve") for t in p) or
                     len(p)==4 and all(abs(float(t.get("curve","0")))==90 for t in p)
                     and len({round(math.hypot(mil(t.get("x")),mil(t.get("y"))),5) for t in p})==1):
                    extent=max(math.hypot(mil(t.get("x")),mil(t.get("y"))) for t in p)
                else:
                    problems.add("PACKAGE_RESTRICT");continue
                protect=max(protect,2*(margin+extent))
            if p.tag not in ("smd","pad","hole"):
                continue
            num=p.get("name","@hole")
            pa,_=angle(p)
            rot=(a+(-pa if mirror else pa))%360
            px,py=xy(p.attrib["x"],p.attrib["y"])
            net=actual.get((ref,num),("",))[0]
            if net:
                consumed.add((ref,num))
            if p.tag=="smd":
                require(layer in ("1","16"),"EAGLE_LAND_LAYER")
                side=1 if (layer=="1")!=mirror else 2
                w,h=mil(p.get("dx")),mil(p.get("dy"))
                form="O" if float(p.get("roundness","0"))==100 else "R"
                drill=0
            elif p.tag=="hole":
                drill=w=h=mil(p.get("drill"))
                form="C"
                side=12
            else:
                drill,w=annulus(p,"PadTop")
                h,side=w,12
                form={"square":"R","round":"C","octagon":"octagon","long":"O"}.get(p.get("shape","round"))
                require(form,"EAGLE_PAD_SHAPE")
                if form=="O":
                    w*=2
            t=dict(x=px,y=py,number=num,rotation=rot,width=w,height=h,net=net,
                   shape=form,layer=side,hole=drill)
            if drill:
                t["drill"]=[drill,0,0]
            pads.append(t)
        if not pads:
            if protect: problems.add("UNBOUND_RESTRICT")
            continue
        if protect:
            if len(pads)!=1 or pads[0]["net"] or math.dist((pads[0]["x"],pads[0]["y"]),(x,y))>.001:
                problems.add("UNBOUND_RESTRICT")
            else:
                pads[0]["restrict"]=protect
        if e.get("locked")=="yes" or protect or any(p["hole"] for p in pads) or not any(p["net"] for p in pads):
            forced.append(ref)
        parts.append(dict(ref=ref,x=x,y=y,rotation=a,layer=2 if mirror else 1,pads=pads,bounds=None))
    require(consumed==actual.keys(),"EAGLE_MISSING_LAND")
    if not 3<=len(parts)<=30 or sum(len(c["pads"]) for c in parts)>240:
        problems.add("BOARD_SIZE_LIMIT")
    if problems:
        raise ValueError("EAGLE_REVIEW "+str(len(consumed))+" endpoints matched: "+", ".join(sorted(problems)))
    return dict(components=parts, bounds=bounds, radius=radius, lines=lines, vias=vias, pours=len(fills),
                identity=dict(source="eagle-xml",mappedPads=len(actual),boardArtworkIgnored=True,
                              sourceMinWidth=mil(params["msWidth"]),sourceMinDrill=mil(params["msDrill"]),
                              sourceEdge=mil(params["mdCopperDimension"]),sourceClearance=mil(params["mdWireWire"])),
                forced=forced,films=None,
                connectivity=dict(verified=False,opens=None,shorts=None,unresolved=None,
                                  floatingIslands=None,holesWithoutAnnulus=[]))
