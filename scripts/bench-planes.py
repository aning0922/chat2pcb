"""Rebuild two solid ground fills on a detached routing candidate (mil units)."""
import math
from collections import defaultdict
from shapely import Point, LineString, unary_union
from shapely.ops import polylabel

MM=.0254


def polygons(geometry):
    if geometry.is_empty:
        return []
    if geometry.geom_type=="Polygon":
        return [geometry]
    return [p for g in getattr(geometry,"geoms",[]) for p in polygons(g)]


def drawing(geometry):
    return [[[round(x,2),round(y,2)] for x,y in loop.coords]
            for p in polygons(geometry.simplify(.22)) for loop in [p.exterior,*p.interiors]]


def ground_fill(plan, rules, group, outline, items, exclusions):
    """Construct islands, remove holes, join only plated contacts and verify projected support."""
    net=plan["net"]
    clearance=plan["gap"]
    if clearance < rules["clearance"] or plan["neck"] < rules["width"]:
        raise ValueError("PLANE_UNDER_MINIMUM_RULE")
    inset=outline.buffer(-rules["edge"])
    layers=(1,2)
    anchors=[k for k,(_,n,_,_,_) in enumerate(items) if n==net]
    if not anchors:
        raise ValueError("PLANE_NET_MISSING")
    plated=[]
    drills=[]
    for part in group["components"]:
        for p in part["pads"]:
            if not p.get("drill"):
                continue
            w,dx,dy=p["drill"]
            a=math.radians(p["rotation"])
            u=math.cos(a)*dx-math.sin(a)*dy
            v=math.sin(a)*dx+math.cos(a)*dy
            x,y=p["x"],p["y"]
            hole=LineString([(x-u,y-v),(x+u,y+v)]).buffer(w/2,quad_segs=32)
            drills.append(hole)
            if p["net"]==net and p["layer"]==12:
                plated.append(hole)
    for n,x,y,d,_ in group["vias"]:
        hole=Point(x,y).buffer(d/2,quad_segs=32)
        drills.append(hole)
        if n==net:
            plated.append(hole)
    cut=unary_union(drills)
    spans={}
    parent={}
    connected=defaultdict(list)
    def root(k):
        while parent[k]!=k:
            parent[k]=parent[parent[k]]
            k=parent[k]
        return k
    def join(keys):
        for i in keys[1:]:
            parent[root(i)]=root(keys[0])
    for layer in layers:
        other=unary_union([g for _,n,l,g,_ in items if n!=net and l in (12,layer)])
        # Use an overestimate at arc joins, then recheck the actual separation.
        moat=other.buffer(clearance*1.003+.015,quad_segs=18)
        boundary=inset.difference(unary_union([moat]+[a for _,a in exclusions]))
        half=plan["neck"]/2
        fill=boundary.buffer(-half,quad_segs=12).buffer(half,quad_segs=12).intersection(boundary)
        if not fill.is_empty and not other.is_empty and fill.distance(other)<clearance-1e-4:
            raise ValueError("PLANE_GAP")
        explicit=[items[i][3] for i in anchors if items[i][2] in (12,layer)]
        film=unary_union([fill,*explicit]).difference(cut)
        for j,shape in enumerate(polygons(film)):
            key=(layer,j)
            spans[key]=shape
            parent[key]=key
            for i in anchors:
                if items[i][2] in (layer,12) and shape.intersects(items[i][3]) and shape.intersection(items[i][3]).area>1e-6:
                    connected[i].append(key)
    for drill in plated:
        # Both layers must actually wet the wall. A projected overlap alone
        # never joins two layers.
        outer=drill.buffer(.01).difference(drill)
        keys=[k for k,g in spans.items() if g.intersection(outer).area>1e-6]
        if {k[0] for k in keys}!=set(layers):
            raise ValueError("PLANE_WALL_UNVERIFIED")
        join(keys)
    def active():
        return {root(key) for i in anchors if items[i][0]=="pad" for key in connected[i]}
    before=len(active())
    r=rules["viaDiameter"]/2
    added=[]
    spokes=[]
    if before>1 and plan["stitchLimit"] and group["status"]=="found":
        # Only place a stitch where both entire annuli already fit. Do not
        # bridge islands using a via placed on a trace or an existing pad.
        obstacles=unary_union([g for _,_,_,g,_ in items]+[a for _,a in exclusions])
        free=inset.buffer(-r).difference(obstacles.buffer((r+clearance)*1.003+.03))
        safe={k:g.buffer(-r-.03).intersection(free) for k,g in spans.items()}
        choices=[]
        for u,top in safe.items():
            if u[0]!=1 or top.is_empty:
                continue
            for v,bot in safe.items():
                if v[0]!=2 or bot.is_empty or root(u)==root(v) or not top.intersects(bot):
                    continue
                for zone in polygons(top.intersection(bot)):
                    if zone.area>.01:
                        choices.append((zone.area,u,v,zone))
        # An unconnected island may form a bridge if both of its links
        # are necessary. Prefer direct connections and skip floating pairs.
        choices.sort(key=lambda c:-c[0])
        while choices and len(active())>1 and len(added)<plan["stitchLimit"]:
            used=active()
            edges=[]
            for _,u,v,zone in choices:
                if root(u)==root(v) or not {root(u),root(v)} & used:
                    continue
                point=polylabel(zone,tolerance=1)
                if not zone.covers(point):
                    point=zone.representative_point()
                if any(math.dist(point.coords[0],a[1:3])<2*r+clearance for a in added):
                    continue
                if point.distance(obstacles)<r+clearance or not all(spans[t].covers(point.buffer(r,quad_segs=48)) for t in (u,v)):
                    continue
                edges.append((root(u),root(v),point))
            selected=next(([e] for e in edges if e[0] in used and e[1] in used),None)
            if not selected and len(added)+2<=plan["stitchLimit"]:
                # An otherwise floating bottom face can join two top islands.
                # Commit both stitches together, never a single dangling via.
                pending=defaultdict(list)
                for e in edges:
                    u,v,p=e
                    hub,terminal=(u,v) if v in used else (v,u)
                    pair=next((t for k,t in pending[hub] if k!=terminal and
                               t[2].distance(p)>=2*r+clearance),None)
                    if pair:
                        selected=[pair,e]
                        break
                    pending[hub].append((terminal,e))
            if not selected:
                break
            for u,v,point in selected:
                join([u,v])
                added.append([net,point.x,point.y,rules["viaDrill"],rules["viaDiameter"]])
        # An isolated SMD island can be too small to hold a via. Try a
        # short ground escape to an already connected opposite-side film.
        from shapely import prepare
        width=rules["widths"].get(net,rules["width"])
        open_trace={}
        for l in layers:
            avoid=unary_union([g for _,n,side,g,_ in items if side in (12,l) and n!=net]+[a for _,a in exclusions])
            open_trace[l]=inset.buffer(-width/2).difference(avoid.buffer(width/2+clearance+.05))
            prepare(open_trace[l])
        prepare(free)
        while len(active())>1 and len(added)<plan["stitchLimit"]:
            used=active()
            proposals=[]
            for i in anchors:
                kind,_,l,pad,name=items[i]
                if kind!="pad" or l==12 or not connected[i]:
                    continue
                home=root(connected[i][0])
                opposite=3-l
                targets=[k for k in spans if k[0]==opposite and root(k) in used and root(k)!=home]
                if not targets:
                    continue
                start=pad.centroid
                for radius in range(18,163,6):
                    found=False
                    for angle in range(0,360,45):
                        theta=math.radians(angle)
                        p=Point(start.x+radius*math.cos(theta),start.y+radius*math.sin(theta))
                        if not free.covers(p) or any(math.dist(p.coords[0],a[1:3])<2*r+clearance for a in added):
                            continue
                        if not open_trace[l].covers(LineString([start,p])):
                            continue
                        hit=next((k for k in targets if safe[k].covers(p)),None)
                        if hit is None:
                            continue
                        proposals.append((radius,home,hit,[net,l,start.x,start.y,p.x,p.y,width]))
                        found=True
                        break
                    if found:
                        break
            if not proposals:
                break
            _,home,hit,line=min(proposals,key=lambda x:x[0])
            join([home,hit])
            spokes.append(line)
            added.append([net,*line[4:6],rules["viaDrill"],rules["viaDiameter"]])
        if added:
            # Rebuild after drilling and route all changes back through
            # the independent geometry validator. Never trust provisional unions.
            return dict(stitches=added,spokes=spokes,islandsBeforeStitch=before)
    # A reference area must have a physical path to a return terminal.
    # Floating islands and isolated return components are excluded.
    attached=active()
    main=max(attached,key=lambda k:(sum(root(v)==k for i in anchors if items[i][0]=="pad"
                       for v in connected[i]),k)) if attached else None
    holes=unary_union([Point(x,y).buffer(d/2,quad_segs=32) for _,x,y,d,_ in added])
    retained=[unary_union([g for k,g in spans.items() if k[0]==l and root(k) in attached]).difference(holes) for l in layers]
    ref=[unary_union([g for k,g in spans.items() if k[0]==l and root(k)==main]).difference(holes) for l in layers]
    gaps=[]
    length=0
    for n,l,x,y,u,v,_ in group["lines"]:
        if n==net or plan["monitor"] and n not in plan["monitor"]:
            continue
        path=LineString([(x,y),(u,v)])
        length+=path.length
        for part in getattr((diff:=path.difference(ref[2-l])),"geoms",[diff]):
            if part.length>1e-6:
                gaps.append(dict(net=n,layer=l,points=list(part.coords),mm=round(part.length*MM,6)))
    gaps.sort(key=lambda v:-v["mm"])
    missing=[items[i][4] for i in anchors if not connected[i]]
    paths={}
    if group["status"]=="found" and len(attached)==1 and not missing:
        terminals={c["ref"]+"."+p["number"]:p for c in group["components"] for p in c["pads"]}
        for demand in group.get("deferred",[]):
            if demand["id"].startswith("return-"):
                paths[demand["id"]]=return_path(ref,terminals,demand,
                    plated+[Point(x,y).buffer(d/2,quad_segs=32) for _,x,y,d,_ in added])
    extra={}
    if plan.get("checks"):
        extra["boardReturns"]=board_returns(ref,terminals,plated,plan["checks"]) if len(attached)==1 and not missing else []
    return dict(**extra,net=net,returnPaths=paths,spokes=spokes,islandsBeforeStitch=before,returnGroups=len(attached),stitches=added,missing=missing,
                discardedIslands=sum(root(k) not in attached for k in spans),
                areaMM2=[round(f.area*MM*MM,5) for f in retained],
                monitoredMM=round(length*MM,6),unsupportedMM=round(sum(g["mm"] for g in gaps),6),
                longestGapMM=gaps[0]["mm"] if gaps else 0,gaps=gaps,
                artwork=[drawing(f) for f in retained],
                contactGroups={items[i][4]:sorted({root(k) for k in connected[i]}) for i in anchors})


def return_path(films, terminals, edge, bridges):
    """Witness along actual wet copper, with a bounded two-layer search.
    Vertices are pad centres or interior grid points. Every final segment
    is checked against its own film. Only drilled walls permit a layer hop.
    """
    import heapq
    import numpy as np
    from shapely import contains_xy, prepare

    start,end=terminals[edge["from"]],terminals[edge["to"]]
    if start["layer"] not in layers_tuple or end["layer"] not in layers_tuple:
        return None
    a,b=[(p["x"],p["y"],p["layer"]-1) for p in (start,end)]
    def result(points):
        legs=[]
        for p,q in zip(points,points[1:]):
            if p[2]!=q[2]:
                if p[:2]!=q[:2]:
                    return None
                continue
            line=LineString([p[:2],q[:2]])
            if not films[p[2]].covers(line) and not films[p[2]].buffer(.00001).covers(line):
                return None
            if not legs or legs[-1]["layer"]!=p[2]+1:
                legs.append(dict(layer=p[2]+1,points=[p[:2]]))
            legs[-1]["points"].append(q[:2])
        return dict(net=edge["net"],start=edge["from"],end=edge["to"],legs=legs,
                    transitions=sum(x[2]!=y[2] for x,y in zip(points,points[1:])),
                    lengthMm=round(sum(math.dist(x[:2],y[:2]) for x,y in zip(points,points[1:]))*MM,5))
    if a[2]==b[2]:
        direct=result([a,b])
        if direct:
            return direct
    # Trim the window to the two terminals and a 6.35 mm detour on each side.
    step=3.0
    margin=edge.get("detour",250)
    x0=min(a[0],b[0])-margin
    y0=min(a[1],b[1])-margin
    cols=math.ceil((abs(a[0]-b[0])+2*margin)/step)+1
    rows=math.ceil((abs(a[1]-b[1])+2*margin)/step)+1
    if cols*rows>420000:
        return None
    plane=[]
    for f in films:
        # A diagonal grid edge is at most sqrt(2) steps long. This inset
        # keeps both halves in copper; the final witness is checked again.
        inside=f.buffer(-step*.708)
        prepare(inside)
        plane.append(contains_xy(inside,x0+np.arange(cols)*step,y0+np.arange(rows)[:,None]*step))
    def node(u,v,l):
        return (x0+u*step,y0+v*step,l)
    def nearby(x,y,l,r):
        i=round((x-x0)/step)
        j=round((y-y0)/step)
        for u in range(max(0,i-r),min(cols,i+r+1)):
            for v in range(max(0,j-r),min(rows,j+r+1)):
                if plane[l][v,u]:
                    yield u,v,l
    portals=set()
    for h in bridges:
        center=h.centroid
        for u,v,l in nearby(center.x,center.y,0,math.ceil(max(h.bounds[2]-h.bounds[0],h.bounds[3]-h.bounds[1])/step/2)+3):
            if plane[1][v,u]:
                q=Point(*node(u,v,l)[:2])
                if h.distance(q)<step*1.6 and all(f.covers(q) for f in films):
                    portals.add((u,v))
    # Only use a transition whose two radial approaches are copper right
    # up to the hole wall; the in-plane approach and return are both counted.
    portal_cost={}
    from shapely.ops import nearest_points
    relaxed=[f.buffer(.00001) for f in films] if portals else []
    for u,v in portals:
        p=Point(*node(u,v,0)[:2])
        h=min(bridges,key=p.distance)
        wall=nearest_points(p,h)[1]
        link=LineString([p,wall])
        if all(f.covers(link) for f in relaxed):
            portal_cost[u,v]=(link.length*2,(wall.x,wall.y))
    costs,prev,q={}, {},[]
    def offer(t,parent,cost):
        if cost>=costs.get(t,math.inf):
            return
        costs[t]=cost
        prev[t]=parent
        heapq.heappush(q,(cost+math.dist(node(*t)[:2],b[:2]),cost,t))
    for t in nearby(*a,4):
        p=node(*t)[:2]
        if films[a[2]].covers(LineString([a[:2],p])):
            offer(t,None,math.dist(a[:2],p))
    ends={t for t in nearby(*b,4) if films[b[2]].covers(LineString([b[:2],node(*t)[:2]]))}
    while q:
        _,cost,t=heapq.heappop(q)
        if cost>costs[t]:
            continue
        if t in ends:
            path=[b]
            while t is not None:
                p=node(*t)
                if p[2]!=path[-1][2]:
                    w=portal_cost[t[:2]][1]
                    path.extend([(*w,path[-1][2]),(*w,p[2])])
                path.append(p)
                t=prev[t]
            return result([a,*reversed(path)])
        u,v,l=t
        for dx,dy in ((0,1),(0,-1),(1,0),(-1,0),(1,1),(-1,-1),(-1,1),(1,-1)):
            w,z=u+dx,v+dy
            if 0<=w<cols and 0<=z<rows and plane[l][z,w]:
                offer((w,z,l),t,cost+step*math.hypot(dx,dy))
        if (u,v) in portal_cost:
            offer((u,v,1-l),t,cost+portal_cost[u,v][0]+24)
    return None


layers_tuple=(1,2)

# Supply bypass and header return measurements use the copper island that
# actually reaches the target ground pins. Coordinates here are in mil.
def board_returns(films, pads, bridges, checks):
    """Use pad centres for SMT and a verified annular point for plated holes."""
    result=[]
    for start,end in checks:
        p,q=pads[start],pads[end]
        if start==end or any(pin["net"]!="GND" for pin in (p,q)) or q["layer"] not in layers_tuple:
            raise ValueError("GROUND_PAIR_INVALID")
        edge={"from":start,"to":end,"net":"GND"}
        options=[]
        if p["layer"] in layers_tuple:
            options=[(p,0.)]
        elif p["layer"]==12:
            centre=Point(p["x"],p["y"])
            match=[h for h in bridges if h.centroid.distance(centre)<.16]
            if len(match)==1:
                drill=match[0]
                origin=drill.centroid
                distance=(drill.bounds[2]-drill.bounds[0])/2+3.5
                theta=math.atan2(q["y"]-origin.y,q["x"]-origin.x)
                # Starting on either side of a plated header is permitted.
                # Check the copper radially up to the drilled wall as well.
                from shapely.ops import nearest_points
                for layer in (1,2):
                    for shift in (0,math.pi/2,-math.pi/2,math.pi):
                        x=origin.x+distance*math.cos(theta+shift)
                        y=origin.y+distance*math.sin(theta+shift)
                        at=Point(x,y)
                        if not films[layer-1].covers(at):
                            continue
                        line=LineString([at,nearest_points(at,drill)[1]])
                        if films[layer-1].buffer(.00001).covers(line):
                            options.append((dict(p,layer=layer,x=x,y=y),at.distance(centre)))
                            break
        choices=[]
        for margin in (250,560):
            for a,allowance in options:
                path=return_path(films,{start:a,end:q},dict(edge,detour=margin),bridges)
                if path:
                    # Grid searches overestimate diagonals. Remove bends
                    # only if the whole new leg is inside this exact layer.
                    for leg in path["legs"]:
                        g=films[leg["layer"]-1]
                        pts=leg["points"]
                        keep=[pts[0]]
                        i=0
                        while i+1<len(pts):
                            j=len(pts)-1
                            while j>i+1 and not g.covers(LineString([pts[i],pts[j]])):
                                j-=1
                            keep.append(pts[j])
                            i=j
                        leg["points"]=keep
                    length=sum(LineString(t["points"]).length for t in path["legs"])*MM
                    path["lengthMm"]=round(length,5)
                    choices.append(dict(path,allowanceMm=round(allowance*MM,5),startLayer=a["layer"],
                        projectedMm=round(length+allowance*MM,5),windowMil=margin))
            if choices:
                break
        best=min(choices,key=lambda c:(c["projectedMm"],c["transitions"])) if choices else None
        result.append(dict(start=start,end=end,path=best))
    return result


def controller_trial(case, projection_only=False):
    """Estimate a two-layer fill for a rectangular, initially copper-free design."""
    from shapely import box
    from shapely.affinity import rotate
    b=case["board"]
    rules=case["rules"]
    if b["layers"]!=2 or not 0<max(b["width"],b["height"])<4000 or not (len(case["checks"])==0 if projection_only else 1<=len(case["checks"])<=12):
        raise ValueError("UNSUPPORTED_CONTROLLER_TRIAL")
    board=box(b["x"],b["y"]-b["height"],b["x"]+b["width"],b["y"])
    items=[]
    group=dict(components=[],lines=[],vias=[],status="found",deferred=[])
    for ref,pins in case["pads"].items():
        pads=[]
        for number,net,layer,x,y,angle,shape,drill in pins:
            kind,w,h,*_=shape
            if kind=="RECT":
                g=box(x-w/2,y-h/2,x+w/2,y+h/2)
            elif kind=="OVAL":
                u=max(w-h,0)/2
                v=max(h-w,0)/2
                g=LineString([(x-u,y-v),(x+u,y+v)]).buffer(min(w,h)/2,quad_segs=32)
            elif kind=="ELLIPSE" and abs(w-h)<.001:
                g=Point(x,y).buffer(w/2,quad_segs=32)
            else:
                raise ValueError("UNSUPPORTED_CONTROLLER_PAD")
            if layer not in (1,2,12) or bool(drill)!=(layer==12) or drill and drill[0]!="ROUND":
                raise ValueError("UNSUPPORTED_CONTROLLER_DRILL")
            pad=dict(number=number,net=net,x=x,y=y,layer=layer,rotation=angle)
            if drill:
                pad["drill"]=[drill[1],0,0]
            pads.append(pad)
            items.append(("pad",net,layer,rotate(g,angle,origin=(x,y)),ref+"."+number))
        group["components"].append(dict(ref=ref,pads=pads))
    for i,line in enumerate(case["lines"]):
        n,l,x,y,u,v,width=line
        group["lines"].append(line)
        items.append(("line",n,l,LineString([(x,y),(u,v)]).buffer(width/2,quad_segs=16),"line"+str(i)))
    for i,hole in enumerate(case["vias"]):
        n,x,y,d,w=hole
        group["vias"].append(hole)
        items.append(("via",n,12,Point(x,y).buffer(w/2,quad_segs=32),"via"+str(i)))
    plan=dict(net="GND",gap=rules["clearance"],neck=rules["width"],stitchLimit=0,monitor=[],checks=case["checks"])
    # A short centreline stub can lie entirely inside the drill of its own
    # plated header. Keep it in the route data, but it leaves no artwork.
    cores=unary_union([Point(p["x"],p["y"]).buffer(p["drill"][0]/2,quad_segs=32)
        for c in group["components"] for p in c["pads"] if p.get("drill") and p["net"]=="GND"]+
        [Point(x,y).buffer(d/2,quad_segs=32) for n,x,y,d,w in group["vias"] if n=="GND"])
    internal=[t[4] for t in items if t[0]=="line" and t[1]=="GND" and cores.covers(t[3])]
    result=ground_fill(plan,rules,group,board,[t for t in items if t[4] not in internal],[])
    by_net={}
    for net in sorted({line[0] for line in group["lines"] if line[0]!="GND"}):
        spans=[s["mm"] for s in result["gaps"] if s["net"]==net]
        by_net[net]=dict(longest=max(spans,default=0.),uncovered=round(sum(spans),6))
    if projection_only:
        return dict(id=case["id"],gapByNet=by_net,missing=result["missing"],groups=result["returnGroups"])
    return dict(id=case["id"],drilledStubs=internal,gapByNet=by_net,intervals=result["gaps"],returns=result["boardReturns"],gapMM=result["longestGapMM"],
        uncoveredMM=result["unsupportedMM"],monitoredMM=result["monitoredMM"],
        discardedIslands=result["discardedIslands"],groups=result["returnGroups"],
        missing=result["missing"],areaMM2=result["areaMM2"])
