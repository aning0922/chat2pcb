"""Inspect (never flatten or write) a Pro epru project and all its copper films."""
from collections import defaultdict
import math
import json
from pathlib import Path
import runpy
from gerbonara import GerberFile
from gerbonara.graphic_objects import Arc,Line
from gerbonara.utils import MM
from shapely import Point, LineString, unary_union

cam=runpy.run_path(str(Path(__file__).with_name('review-dfm.py')))
MIL=.0254


def need(ok, message):
    if not ok:
        raise ValueError(message)


def read_docs(z):
    names=[n for n in z.namelist() if n.endswith('.epru')]
    need(len(names)==1 and "project2.json" in z.namelist(),"PRO_ARCHIVE_REQUIRED")
    docs=defaultdict(list)
    for line in z.read(names[0]).decode("utf-8-sig").split("\n"):
        if not line.strip():
            continue
        left,right=line.rstrip("\r").removesuffix("|").split("||",1)
        a,b=json.loads(left),json.loads(right)
        if a["type"]=="DOCHEAD":
            doc=defaultdict(list)
            docs[b["docType"]].append(doc)
        doc[a["type"]].append((a.get("id"),b))
    need(len(docs["PCB"])==len(docs["SCH"])==1 and 1<=len(docs["SCH_PAGE"])<=12,"PRO_ONE_BOARD")
    return docs


def attrs(doc,key):
    pairs=[(o["parentId"],o["value"]) for _,o in doc["ATTR"] if o["key"]==key]
    need(len(pairs)==len(dict(pairs)),"PRO_ATTR_AMBIGUOUS")
    return dict(pairs)


def bind(documents,probe):
    board=documents["PCB"][0]
    sch_id=documents["SCH"][0]["DOCHEAD"][0][1]["uuid"]
    need(all(sheet["META"][0][1]["schematic"]==sch_id for sheet in documents["SCH_PAGE"]),"PRO_SHEET_BINDING")
    logical=[uid for s in documents["SCH_PAGE"] for uid in attrs(s,"Unique ID").values()]
    refs=attrs(board,"Designator")
    models=attrs(board,"Footprint")
    libs={doc["DOCHEAD"][0][1]["uuid"]:doc for doc in documents["FOOTPRINT"]}
    parts=dict(board["COMPONENT"])
    uid=[b["attrs"]["Unique ID"] for b in parts.values()]
    need(len(set(uid))==len(parts)==len(logical) and set(uid)==set(logical),"PRO_SCHEMATIC_ID")
    need(len(refs)==len(parts)==len(set(refs.values())),"PRO_DESIGNATOR")
    need(probe["lengthUnit"]=="mil","PRO_PROBE_UNITS")
    pins,holes,footvias=[],[],[]
    seen,aliases,reverse=set(),{},{}
    data=probe["pins"]["rows"]
    for key,c in parts.items():
        ref=refs[key]
        need(c["layerId"]==1,"PRO_TOP_COMPONENTS_ONLY")
        match=[r for r in probe["components"]["rows"] if r[1]==ref]
        need(len(match)==1 and match[0][2]=="T" and math.dist((c["x"],c["y"]),match[0][3:5])<.02
             and abs((c["angle"]-match[0][5]+180)%360-180)<.01,"PRO_COMPONENT_POSE")
    def physical(c,p):
        a=math.radians(c["angle"])
        x,y=p["centerX"],p["centerY"]
        return (c["x"]+x*math.cos(a)-y*math.sin(a),c["y"]+y*math.cos(a)+x*math.sin(a))
    def pin(name,net,pos,layer,probe_name=None):
        label=probe_name or name
        matches=[r for r in data if r[1]==label and math.dist(pos,r[2:4])<.02]
        need(matches and all(r[4]=="T" for r in matches) and len({r[6] for r in matches})==1,"PRO_PAD_PROBE")
        if net:
            external=matches[0][6]
            need(aliases.setdefault(net,external)==external and reverse.setdefault(external,net)==net,"PRO_NET_ALIAS")
        if layer==12:
            holes.append(pos)
        pins.append((name,net,pos,layer))
    for key,b in board["PAD_NET"]:
        _,instance,num,land=json.loads(key)
        need((instance,land) not in seen,"PRO_DUPLICATE_LAND")
        seen.add((instance,land))
        lib=libs[models[instance]]
        fields=dict(lib["PAD"])
        c=parts[instance]
        net=b["padNet"]
        if land not in fields:
            v=dict(lib["VIA"])[land]
            need(v["viaType"]=="NORMAL","PRO_VIA_TYPE")
            footvias.append((net,*physical(c,v),v["holeDiameter"]))
            continue
        pad=fields[land]
        need(pad["num"]==num and pad["layerId"] in (1,12),"PRO_FOOTPRINT_PIN")
        pin(refs[instance]+"_"+num,net,physical(c,pad),pad["layerId"])
    for key,p in board["PAD"]:
        need(p["layerId"]==1,"PRO_LOCAL_PAD_LAYER")
        pos=(p["centerX"],p["centerY"])
        match=[r for r in data if r[5]=="TP" and math.dist(pos,r[2:4])<.02]
        need(match,"PRO_LOCAL_PAD")
        pin(key,p["netName"],pos,1,match[0][1])
    return pins,holes,footvias,{a:b for a,b in aliases.items() if a!=b}


def geometry(doc,stack,z):
    films,tracks,counts,coverage={},defaultdict(list),{},{}
    for i,layer in enumerate(stack):
        name = "Gerber_TopLayer.GTL" if i==0 else "Gerber_BottomLayer.GBL" if i==len(stack)-1 else f"Gerber_InnerLayer{i}.G{i}"
        raw=z.read(name)
        films[layer]=cam["read_film"](raw)[0]
        for o in GerberFile.from_string(raw.decode()).objects:
            if isinstance(o,(Line,Arc)) and o.polarity_dark and hasattr(o.aperture,"diameter"):
                tracks[layer].append(o.converted(MM))
        counts[layer]={"layer":layer,"file":name,"arcs":0,"lines":0,"lengthMM":0.0}
    for typ in ("LINE","ARC"):
        for _,o in doc[typ]:
            l=o["layerId"]
            a,b=[(o[k+"X"]*MIL,o[k+"Y"]*MIL) for k in ("start","end")]
            def ok(t):
                if isinstance(t,Arc)!=(typ=="ARC") or abs(o["width"]*MIL-t.aperture.diameter)>.0001:
                    return False
                x,y=(t.x1,t.y1),(t.x2,t.y2)
                return min(max(math.dist(a,x),math.dist(b,y)),max(math.dist(b,x),math.dist(a,y)))<.001
            candidates=[i for i,t in enumerate(tracks[l]) if ok(t)]
            need(candidates,"PRO_TRACE_MISMATCH")
            t=tracks[l].pop(candidates[0])
            if typ=="ARC":
                angle=abs(math.radians(o["angle"]))
                radius=math.hypot(t.cx,t.cy)
                need(0<angle<2*math.pi and abs(radius*2*math.sin(angle/2)-math.dist(a,b))<.002,"PRO_ARC_RADIUS")
                need((t.clockwise==(o["angle"]<0))==(math.dist((t.x1,t.y1),a)<.001),"PRO_ARC_DIRECTION")
                path=LineString([(t.x1,t.y1)]+[(v.x2,v.y2) for v in t.approximate(max_error=.0005,unit=MM)])
                distance=angle*radius
            else:
                path=LineString([a,b])
                distance=path.length
            counts[l]["arcs" if typ=="ARC" else "lines"]+=1
            counts[l]["lengthMM"]+=distance
            coverage.setdefault(l,[]).append((o["netName"],path,distance))
    return films,list(counts.values()),coverage


def read_reference(project,fab,archive):
    with archive(project) as z:
        documents=read_docs(z)
    doc=documents["PCB"][0]
    layer_ids={json.loads(key)[1] for key,layer in doc["LAYER"] if layer.get("use") and layer["layerType"] in ("TOP","BOTTOM","SIGNAL","PLANE")}
    stack=[json.loads(k)[1] for k,r in sorted(doc["LAYER_PHYS"],key=lambda pair:pair[1]["zIndex"]) if json.loads(k)[1] in layer_ids]
    need(len(stack) in (2,4,6) and stack[0]==1 and stack[-1]==2 and len(set(stack))==len(stack),"PRO_LAYER_STACK")
    with archive(fab) as z:
        need(len([k for k in z.namelist() if k.startswith("Gerber_InnerLayer")])==len(stack)-2,"PRO_FAB_LAYERS")
        pins,landholes,footvias,aliases=bind(documents,json.loads(z.read("FlyingProbeTesting.json")))
        films,layers,coverage=geometry(doc,stack,z)
        drills=lambda name:cam["drill_table"](z.read(name)) if name in z.namelist() else []
        holes=drills("Drill_PTH_Through.DRL")
        npth=drills("Drill_NPTH_Through.DRL")
        separate=drills("Drill_PTH_Through_Via.DRL")
        outline=cam["board_outline"](z.read("Gerber_BoardOutlineLayer.GKO"))
    vias=[(p["netName"],p["centerX"],p["centerY"],p["holeDiameter"]) for _,p in doc["VIA"]]
    need(all(p["viaType"]=="NORMAL" for _,p in doc["VIA"]),"PRO_VIA_TYPE")
    def match(pool,x,y,d=None):
        ids=[i for i,(p,g,size) in enumerate(pool) if p.distance(Point(x*MIL,y*MIL))<.002 and (d is None or abs(d*MIL-size)<.001)]
        need(len(ids)==1,"PRO_DRILL_MATCH")
        return pool.pop(ids[0])
    remainder=list(holes)
    for x,y in landholes:
        match(remainder,x,y)
    for _,x,y,d in vias+footvias:
        match(remainder,x,y,d)
        match(separate,x,y,d)
    need(not remainder and not separate,"PRO_UNMAPPED_DRILLS")
    removed=unary_union([g for _,g,_ in holes+npth])
    parts={l:cam["polygons"](g.difference(removed)) for l,g in films.items()}
    parent={(l,i):(l,i) for l,gs in parts.items() for i in range(len(gs))}
    def find(i):
        while i!=parent[i]:
            parent[i]=parent[parent[i]]
            i=parent[i]
        return i
    def pick(l,g):
        return [(l,i) for i,p in enumerate(parts[l]) if p.intersects(g)]
    wall={}
    for c,hole,_ in holes:
        ring=hole.buffer(.0003).difference(hole)
        hits=[i for l in stack for i in pick(l,ring)]
        need(hits,"PRO_DRY_HOLE")
        for i in hits[1:]:
            parent[find(i)]=find(hits[0])
        wall[c.x,c.y]=hits[0]
    sizes=defaultdict(set)
    nodes=defaultdict(set)
    unknown=[]
    def label(name,net,x,y,l):
        q=Point(x*MIL,y*MIL)
        hits=pick(l,q) if l!=12 else [k for p,k in wall.items() if math.dist(p,(q.x,q.y))<.002]
        if not hits and l!=12 and films[l].covers(q):
            # A plated via through a pad removes its centre. Use only a
            # verified plated wall in contact with that specific copper face.
            hits=[idx for c,hole,_ in holes if hole.covers(q)
                  for idx in pick(l,hole.buffer(.0003).difference(hole))]
        if len(hits)!=1:
            unknown.append(name)
            return
        key=find(hits[0])
        sizes[net].add(key)
        nodes[key].add(net)
    for i,(name,net,(x,y),l) in enumerate(pins):
        label(name,net or "NC@"+str(i),x,y,l)
    for i,(net,x,y,_) in enumerate(vias+footvias):
        label("via"+str(i),net,x,y,12)
    opens=[n for n,v in sizes.items() if len(v)>1]
    shorts=[sorted(v) for v in nodes.values() if len(v)>1]
    pours=defaultdict(set)
    for _,p in doc["POUR"]:
        pours[p["layerId"]].add(p["netName"])
    # A layer with several unrelated pours is not one reference plane.
    planes={l:next(iter(nets)) for l,nets in pours.items() if len(nets)==1}
    per_net={}
    for l,lines in coverage.items():
        for n,path,distance in lines:
            row=per_net.setdefault(n,dict(lengthMM=0,byLayerMM=defaultdict(float),adjacentGaps=[]))
            row["lengthMM"]+=distance
            row["byLayerMM"][l]+=distance
    for n,row in per_net.items():
        row["lengthMM"]=round(row["lengthMM"],5)
        row["byLayerMM"]={l:round(v,5) for l,v in row["byLayerMM"].items()}
        row["vias"]=sum(k==n for k,*_ in vias)
        row["pins"]=[dict(label=k,xyMM=[round(x*MIL,4),round(y*MIL,4)],layer=l)
                     for k,v,(x,y),l in pins if n==v]
    for idx,item in enumerate(layers):
        layer=item["layer"]
        item["lengthMM"]=round(item["lengthMM"],5)
        item["copperAreaMM2"]=round(sum(p.area for p in parts[layer]),5)
        choices=[k for k in stack[max(0,idx-1):idx+2] if k!=layer and k in planes]
        refs={}
        for ref in choices:
            net=planes[ref]
            if net not in sizes or len(sizes[net])!=1:
                continue
            surface=unary_union([p for i,p in enumerate(parts[ref]) if find((ref,i)) in sizes[net]])
            paths=[]
            gaps=defaultdict(float)
            for n,p,_ in coverage.get(layer,[]):
                if n==net:
                    continue
                paths.append(p)
                gaps[n]+=p.difference(surface).length
            for n,length in gaps.items():
                per_net[n]["adjacentGaps"].append(dict(layer=layer,reference=ref,net=net,mm=round(length,5)))
            refs[ref]=dict(net=net,projectedMM=round(sum(p.length for p in paths),5),
                           gapMM=round(sum(gaps.values()),5))
        item["adjacent"]=refs
    polygons=runpy.run_path(str(Path(__file__).with_name("bench-planes.py")))["polygons"]
    artwork=[[[[round(x,4),round(y,4)] for x,y in loop.coords]
              for piece in polygons(films[layer].difference(removed).simplify(.004))
              for loop in (piece.exterior,*piece.interiors)] for layer in stack]
    return dict(artwork=artwork,byNet=per_net,stack=stack,layers=layers,sheets=len(documents["SCH_PAGE"]),components=len(doc["COMPONENT"]),pins=len(pins),
                nets=len({n for _,n,*_ in pins if n}),aliases=aliases,
                nativeVias=len(vias),footprintVias=len(footvias),platedHoles=len(holes),
                nonPlatedHoles=len(npth),boundsMM=list(outline.bounds),opens=opens,shorts=shorts,
                unresolved=unknown,unboundIslands=len({find(i) for i in parent}-nodes.keys()),
                strictDrc=None,writable=False,manufacturingReady=False,scope="reference-only")
