"""Classify actual NC cuts against the finished outline, in millimetres."""
import math
from collections import Counter
from shapely import LineString, Point
from shapely.ops import nearest_points
from gerbonara import ExcellonFile
from gerbonara.graphic_objects import Line, Flash
from gerbonara.utils import MM

MIL=.0254


def spacing_matrix(config):
    """Read the single enabled default copper matrix, by label and native unit."""
    groups=(config or {}).get("config",{}).get("Spacing",{}).get("Safe Spacing",{})
    def fail():
        raise ValueError("NATIVE_SPACING_UNAVAILABLE")
    defaults=[s for s in groups.values() if s.get("isSetDefault") is True]
    if len(defaults)!=1:
        fail()
    rule=defaults[0]
    if rule.get("unit") not in ("mm","mil") or list(rule.get("tables",{}))!=["1"]:
        fail()
    row,col=rule.get("row",[]),rule.get("column",[])
    table=rule["tables"]["1"]
    if table.get("status")!=1 or len(set(row))!=len(row) or len(set(col))!=len(col):
        fail()
    cells=table.get("content",[])
    def value(a,b):
        hits=[]
        for u,v in {(a,b),(b,a)}:
            if u in row and v in col and row.index(u)<len(cells):
                line=cells[row.index(u)]
                if col.index(v)<len(line):
                    hits.append(line[col.index(v)])
        if not hits or not all(type(x) in (float,int) and 0<x<1000 and x==hits[0] for x in hits):
            fail()
        return round(hits[0]/(MIL if rule["unit"]=="mm" else 1),6)
    labels=dict(track="Track",smd="SMD Pad",through="TH Pad",via="Via",slot="Slot Region",hole="Hole")
    pairs={s:{t:value(a,b) for t,b in labels.items() if not (s==t=="hole")} for s,a in labels.items()}
    return pairs


def pad_kind(p):
    if p.get("slot"):
        return "slot"
    if p.get("embedded") or p.get("protectedVia"):
        return "via"
    if p.get("unplated") or p.get("hole") and p["hole"]>=max(p["width"],p["height"])-.0001:
        return "hole"
    return "through" if p["layer"]==12 else "smd"


def pair_lengths(lines,pairs):
    lengths=Counter()
    for net,_,x,y,u,v,_ in lines:
        lengths[net]+=math.hypot(u-x,v-y)
    out=[]
    for p in pairs:
        a,b=p["positive"],p["negative"]
        tol=p.get("toleranceMil")
        if tol is None:
            continue
        diff=abs(lengths[a]-lengths[b])
        out.append(dict(name=p["name"],positive=a,negative=b,positiveMil=lengths[a],negativeMil=lengths[b],
                        shorter=a if lengths[a]<lengths[b] else b,deltaMil=diff,toleranceMil=tol,
                        passed=lengths[a]>0 and lengths[b]>0 and diff<=tol+1e-6))
    return out


def tune_pairs(lines,pairs,border,items,categories,bores,matrix,rules,exclusions):
    """Bounded, additive 45-degree offsets on a single original straight.
    Keep both ends, layer, width, branch vertices and every via fixed.
    No pair is accepted here. All proposed copper goes through validate again.
    """
    from shapely import LineString,STRtree
    from shapely.prepared import prep
    src=pair_lengths(lines,pairs)
    gaps={p["name"]:p["minGapMil"] for p in pairs}
    index=STRtree([t[3] for t in items])
    choices={};deltas=[];edits=[];tests=0
    for length in sorted(src,key=lambda k:k["deltaMil"]-k["toleranceMil"],reverse=True):
        if length["passed"]:
            continue
        net=length["shorter"]
        other=length["positive"] if net==length["negative"] else length["negative"]
        candidates=[(math.hypot(u-x,v-y),i) for i,(n,_,x,y,u,v,w) in enumerate(lines) if n==net]
        for span,i in sorted(candidates,reverse=True)[:12]:
            n,layer,x,y,u,v,w=lines[i]
            if span<3*w or min(abs(u-x),abs(v-y),abs(abs(u-x)-abs(v-y)))>.00011:
                continue
            excess=length["deltaMil"]
            tol=length["toleranceMil"]
            along=((u-x)/span,(v-y)/span)
            obstacles=[]
            base=LineString([(x,y),(u,v)])
            for ix in index.query(base,predicate="dwithin",distance=min(excess*1.25,240)+4*w+rules["clearance"]+gaps[length["name"]]):
                kind,b,side,shape,label=items[ix]
                if side not in (layer,12) or (kind=="line" and label=="L"+str(i)):
                    continue
                gap=pair_limit(matrix,categories[ix],"track",rules["clearance"])
                if b==other and kind=="line":
                    gap=max(gap,gaps[length["name"]])
                if b==net:
                    # The unmodified ends can still abut a pad, via or adjoining segment.
                    if shape.intersects(Point(x,y)) or shape.intersects(Point(u,v)):
                        continue
                    gap=max(gap,w*.6)
                obstacles.append(shape.buffer(gap+w/2+.002,quad_segs=12))
            obstacles.extend(g.buffer(w/2) for _,g in exclusions)
            obstacles.extend(g.buffer(matrix["hole"]["track"]+w/2)for ix,g in bores if items[ix][1]!=net)
            obstacles.extend(g.buffer(w/2+rules["clearance"])for side,g in deltas if side==layer)
            free=prep(border.buffer(-w/2-.001))
            blocked=STRtree(obstacles)
            def point(a,h):
                return [round(x+a*along[0]-h*along[1],4),round(y+a*along[1]+h*along[0],4)]
            def fits(points):
                t=LineString(points)
                return t.is_simple and free.covers(t) and not len(blocked.query(t,predicate="intersects"))
            selected=None
            for off in (0,.38,.8,-.45):
                target=excess-off*tol
                if target<=0:
                    continue
                for count in range(1,13):
                    h=target/(2*(math.sqrt(2)-1)*count)
                    if h<max(2,w*.3) or h>220:
                        continue
                    top=max(w*1.45,12)
                    period=2*h+top
                    run=count*period+(count-1)*top
                    if run+2*w>span:
                        continue
                    slack=span-run-2*w
                    for factor in (.5,.2,.8,.05,.95,0,1,.35,.65):
                        start=w+slack*factor
                        for side in (1,-1):
                            pts=[]
                            for k in range(count):
                                a=start+k*(period+top)
                                pts.extend([point(a,0),point(a+h,side*h),point(a+h+top,side*h),point(a+period,0)])
                            tests+=1
                            if not fits(pts):
                                continue
                            vertices=[[x,y],*pts,[u,v]]
                            new=[[n,layer,*a,*b,w]for a,b in zip(vertices,vertices[1:])]
                            gain=LineString(vertices).length-span
                            if abs(excess-gain)>tol-.0005:
                                continue
                            selected=(new,gain,count,LineString(pts).buffer(w/2))
                            break
                        if selected:break
                    if selected:break
                if selected:break
            if selected:
                new,gain,count,geom=selected
                choices[i]=new
                deltas.append((layer,geom))
                edits.append(dict(net=n,index=i,layer=layer,addedMil=gain,offsets=count))
                break
    result=[r for i,v in enumerate(lines)for r in choices.get(i,[v])]
    return dict(lines=result,edits=edits,tests=tests,before=src,after=pair_lengths(result,pairs))


def pair_limit(matrix,a,b,fallback):
    # The native Hole row has no Hole/Hole triangle entry.
    if not matrix or a==b=="hole":
        return fallback
    return matrix[a][b]


def spacings(config):
    rules = (config or {}).get("config",{}).get("Spacing",{}).get("Safe Spacing",{})
    defaults = [s for s in rules.values() if s.get("isSetDefault")]
    if len(defaults)!=1:
        return None
    rule=defaults[0]
    if rule.get("unit") not in ("mm","mil") or set(rule.get("tables",{}))!={"1"}:
        return None
    try:
        i=rule["row"].index("Slot Region")
        values=rule["tables"]["1"]["content"][i]
        gaps={k:values[rule["column"].index(v)] for k,v in
              (("track","Track"),("via","Via"),("pad","SMD Pad"),("through","TH Pad"))}
    except (KeyError,ValueError,IndexError,TypeError):
        return None
    if not all(type(v) in (float,int) and 0<v<1000 for v in gaps.values()):
        return None
    return {k:round(v*(MIL if rule["unit"]=="mil" else 1),7) for k,v in gaps.items()}


def edge_rules(config):
    """Read the actual triangular clearance table. A hole-only plated
    primitive can have different numeric limits for its pad and its drill."""
    rules=(config or {}).get("config",{}).get("Spacing",{}).get("Safe Spacing",{})
    defaults=[r for r in rules.values() if r.get("isSetDefault")]
    if len(defaults)!=1 or defaults[0].get("unit") not in ("mil","mm"):
        return None
    rule=defaults[0]
    if set(rule.get("tables",{}))!={"1"}:
        return None
    result={}
    for key,x,y in [("through","Board Outline","TH Pad"),("hole","Hole","Board Outline")]:
        try:
            v=rule["tables"]["1"]["content"][rule["row"].index(x)][rule["column"].index(y)]
            if type(v) in (int,float) and 0<v<1000:
                result[key]=round(v*(MIL if rule["unit"]=="mil" else 1),7)
        except (KeyError,ValueError,IndexError,TypeError):
            continue
    return result or None


def drill_axes(raw,ox,oy):
    # Do not infer the slope of an oblong hole from its bounding box.
    result=[]
    for o in ExcellonFile.from_string(raw.decode()).objects:
        t=o.converted(MM)
        if isinstance(t,Flash):
            axis=[t.x-ox*MIL,t.y-oy*MIL]*2
        elif isinstance(t,Line):
            axis=[t.x1-ox*MIL,t.y1-oy*MIL,t.x2-ox*MIL,t.y2-oy*MIL]
        else:
            raise ValueError("UNSUPPORTED_NC_PATH")
        result.append(dict(axisMM=axis,diameterMM=t.aperture.diameter))
    return result


def axis_geometry(h):
    if h.get("contourMM"):
        from shapely import Polygon
        return Polygon(h["contourMM"])
    a,b,c,d=h["axisMM"]
    return Point(a,b) if (a,b)==(c,d) else LineString([(a,b),(c,d)])


def edge_contact(board,films,point,cut,diameter,t,ref):
    if board.covers(cut) and cut.distance(board.exterior)>.0001:
        return None
    ring=cut.buffer(.0004).difference(cut).intersection(board)
    sides=[layer for layer,film in films.items() if film.intersection(ring).area>1e-8]
    fraction=board.intersection(cut).area/cut.area
    rec=dict(ref=ref,number=t["number"],net=t["net"],land=ref+"."+t["number"],
             xMil=t["x"],yMil=t["y"],diameterMM=diameter,ringLayers=sides,
             retained=round(fraction,6),kind="edge-drill-review")
    if not (t["net"] and t["shape"]=="C" and max(t["width"],t["height"])*MIL>diameter
            and len(sides)==2 and .01<fraction<.99 and board.covers(point)
            and abs(cut.area-math.pi*(diameter/2)**2)<diameter**2*.001):
        return rec
    # Record actual cut and surviving copper. An exposed hole is only an
    # observation. It never disables a fabrication rule or changes geometry.
    coverage=[round(films[i].intersection(ring).area/ring.area,6) for i in (1,2)] if ring.area else [0,0]
    rec.update(ringCoverage=coverage,exposedMM=round(board.exterior.intersection(cut).length,6),
               nominalAnnulusMM=round((min(t["width"],t["height"])*MIL-diameter)/2,6))
    edge=nearest_points(point,board.exterior)[1]
    dx,dy=point.x-edge.x,point.y-edge.y
    scale=math.hypot(dx,dy)
    if scale<1e-7:
        # A centre exactly on a straight edge has two possible normals.
        # The surviving part of the round drill identifies the inward one.
        centroid=board.intersection(cut).centroid
        dx,dy=centroid.x-point.x,centroid.y-point.y
        scale=math.hypot(dx,dy)
    if scale<1e-7:
        return rec
    rec.update(inward=[round(dx/scale,6),round(dy/scale,6)])
    distance=(diameter+min(t["width"],t["height"])*MIL)/4
    port=Point(point.x+distance*dx/scale,point.y+distance*dy/scale)
    if board.contains(port) and not cut.covers(port) and all(film.covers(port) for film in films.values()):
        rec.update(kind="plated-edge-contact",portMil=[round(port.x/MIL,5),round(port.y/MIL,5)])
    return rec


def slot_gaps(slots,lines,vias,clearance=None):
    # Distances are between the NC capsule and copper edges, including caps.
    # Keep a nearest witness even on passing boards for a reproducible audit.
    out=[]
    if not slots:
        return out
    for slot in slots:
        axis=axis_geometry(slot)
        for kind,items in (("track",lines),("via",vias)):
            if not items:
                continue
            nearest=None
            for i,obj in enumerate(items):
                if kind=="track":
                    net,layer,x,y,u,v,w=obj
                    obj_axis=LineString([(x*MIL,y*MIL),(u*MIL,v*MIL)])
                else:
                    net,x,y,_,w=obj
                    layer=12
                    obj_axis=Point(x*MIL,y*MIL)
                gap=axis.distance(obj_axis)-slot["diameterMM"]/2-slot.get("marginMM",0)-w*MIL/2
                if nearest is None or gap<nearest["gapMM"]:
                    nearest=dict(slot=slot["ref"],net=net,layer=layer,kind=kind,index=i,gapMM=gap)
            minimum=slot["gapsMM"].get(kind)
            if clearance is not None:
                minimum=max(minimum or 0,clearance*MIL)
            nearest.update(requiredMM=minimum,passGap=None if minimum is None else nearest["gapMM"]>=minimum-1e-7)
            nearest["gapMM"]=round(nearest["gapMM"],7)
            out.append(nearest)
    return out

def outline_slot(polygon):
    """Use an exact simple contour when a conservative capsule fit fails."""
    from shapely import Polygon
    from shapely.geometry import Point
    geom=Polygon(polygon)
    if not geom.is_valid or geom.area<=0 or not 4<=len(geom.exterior.coords)<=16384:
        raise ValueError("UNSUPPORTED_OUTLINE_SLOT")
    corners=list(geom.minimum_rotated_rectangle.exterior.coords)
    lengths=[math.dist(corners[i],corners[i+1]) for i in (0,1)]
    w,h=max(lengths),min(lengths)
    if h<.01:
        raise ValueError("UNSUPPORTED_OUTLINE_SLOT")
    j=lengths.index(w)
    delta=(w-h)/(2*w)
    dx,dy=[(b-a)*delta for a,b in zip(corners[j],corners[j+1])]
    cx,cy=geom.centroid.coords[0]
    a=(cx-dx,cy-dy)
    b=(cx+dx,cy+dy)
    if math.dist(a,b)<.0005:
        a=b=(cx,cy)
    # Keep radial chord error below 0.2 microns even on a large
    # aperture. The manufacturing fit tolerance remains one micron.
    segments=max(96,math.ceil(math.pi/(4*math.acos(1-min(1,.0004/h)))))
    if segments>4096:
        raise ValueError("UNSUPPORTED_OUTLINE_SLOT")
    ideal=(Point(a) if a==b else LineString([a,b])).buffer(h/2,quad_segs=segments)
    if ideal.hausdorff_distance(geom)>.001 or geom.symmetric_difference(ideal).area>.001*geom.length:
        # Polygon is the complete cut. diameterMM is zero so no circular
        # tool radius or fictitious drill is added by the distance check.
        return dict(contourMM=[list(p) for p in geom.normalize().exterior.coords],diameterMM=0,
                    source="outline-polygon",marginMM=.001)
    # The fit tolerance expands the keepout, never the available space.
    return dict(axisMM=[*a,*b],diameterMM=h+.002,source="outline")


def castellation_screen(contacts,bounds,radius):
    """Rigid PCB pre-screen, no waiver. L is measured on the routed edge
    from the hole to the straight segment end. Arc cuts need separate review.
    Source: https://www.jlc.com/portal/vtechnology.html (PCB, not flex).
    """
    if not contacts:
        return None
    x0,y0,x1,y1=[n*MIL for n in bounds]
    r=radius*MIL
    rows=[]
    for t in contacts:
        x,y=t["xMil"]*MIL,t["yMil"]*MIL
        dia=t["diameterMM"]
        edges=[("left",x-x0,min(y-y0,y1-y)-r),("right",x1-x,min(y-y0,y1-y)-r),
               ("bottom",y-y0,min(x-x0,x1-x)-r),("top",y1-y,min(x-x0,x1-x)-r)]
        side,inset,available=min(edges,key=lambda a:a[1])
        end_gap=available-dia/2
        straight=end_gap>=0 and 0<=inset<dia/2
        # Measure the real crossing on the corner arc. The length to a
        # tangent is *not* the straight-end L in the manufacturer's rule.
        arc=None
        if not straight and r>0:
            cx=x0+r if x<(x0+x1)/2 else x1-r
            cy=y0+r if y<(y0+y1)/2 else y1-r
            dx=abs(x-cx)
            dy=abs(y-cy)
            d=math.hypot(dx,dy)
            if min(x-x0,x1-x)<r and min(y-y0,y1-y)<r and d>0 and abs(r-d)<dia/2<r+d:
                angle=math.atan2(dy,dx)
                half=math.acos(max(-1,min(1,(r*r+d*d-(dia/2)**2)/(2*r*d))))
                spare=min(angle,math.pi/2-angle)-half
                arc=dict(radiusMM=round(r,6),radialInsetMM=round(r-d,6),
                         crossingMM=round(2*r*half,6) if spare>=0 else None,
                         toTangentMM=round(spare*r,6),entirelyOnArc=spare>=0)
        flags=[]
        if not straight:
            flags.append("CURVE_OR_CORNER")
        elif end_gap<1-1e-6:
            flags.append("END_MARGIN")
        if t["kind"]!="plated-edge-contact" or not t.get("portMil") or not t.get("net"):
            flags.append("EDGE_CONTACT_UNPROVEN")
        if t.get("retained",0)<.5-1e-5:
            flags.append("CENTRE_OUTSIDE")
        if dia<.5-1e-6:
            flags.append("BORE_DIAMETER")
        coverage=t.get("ringCoverage",[])
        if len(coverage)!=2 or min(coverage)<.9999:
            flags.append("TWO_FACE_RING_UNPROVEN")
        if t.get("nominalAnnulusMM",0)<.25-1e-5:
            flags.append("ANNULUS_REVIEW")
        nearest=min((math.hypot(u["xMil"]*MIL-x,u["yMil"]*MIL-y)-(u["diameterMM"]+dia)/2
                     for u in contacts if u is not t),default=None)
        if nearest is not None and nearest<.5-1e-6:
            flags.append("HOLE_SPACING")
        rows.append(dict(land=t["land"],net=t["net"],side=side if straight else "corner-or-arc",
            diameterMM=dia,annulusMM=t.get("nominalAnnulusMM"),retained=t["retained"],
            offsetMM=round(inset,6) if straight else None,endMarginMM=round(end_gap,6) if straight else None,
            nearestDrillGapMM=round(nearest,6) if nearest is not None else None,
            ringCoverage=coverage,flags=flags,**({"arc":arc} if arc is not None else {})))
    width,height=x1-x0,y1-y0
    return dict(profile="rigid-castellation-review",reference="https://www.jlc.com/portal/vtechnology.html",
                outlineMM=[round(width,5),round(height,5)],sizeOK=min(width,height)>=10-1e-5,
                measuredWithoutFlags=sum(not p["flags"] for p in rows),
                contacts=rows,unverified=["finished-thickness","barrel-plating","fabricator-approval"],
                strictWaivers=0,manufacturingReady=False)


def body_polygon(model,transform):
    """Read a single closed, straight-sided component-shape contour only."""
    from shapely import Polygon
    shapes={r[1] for r in model if r[0]=="LAYER" and r[2]=="COMPONENT_SHAPE"}
    items=[r for r in model if r[0]=="POLY" and r[4] in shapes]
    if len(items)!=1:
        return None
    p=items[0][6]
    if not isinstance(p,list) or len(p)<7 or p[2]!="L" or len(p)%2!=1:
        return None
    coords=p[:2]+p[3:]
    if not all(type(x) in (float,int) and math.isfinite(x) for x in coords) or coords[:2]!=coords[-2:]:
        return None
    points=[transform(x,y) for x,y in zip(coords[::2],coords[1::2])]
    poly=Polygon(points)
    if poly.is_valid and poly.area>0:
        return points
    return None


def pin_projection(parts,bodies):
    """Independent 2D screen. Never assume the height or standoff."""
    from shapely import Polygon
    out=[]
    for c in parts:
        for pad in c["pads"]:
            if pad["layer"]!=12 or not pad["net"] or pad["hole"]<=0:
                continue
            center=Point(pad["x"],pad["y"])
            for body in bodies:
                if body["side"]==c["layer"] or body["ref"]==c["ref"]:
                    continue
                poly=Polygon(body["polygon"])
                if not poly.intersects(center.buffer(pad["hole"]/2)):
                    continue
                out.append(dict(land=c["ref"]+"."+str(pad["number"]),body=body["ref"],
                    throughSide=c["layer"],bodySide=body["side"],net=pad["net"],
                    centerInside=poly.covers(center),edgeDistanceMM=round(poly.exterior.distance(center)*MIL,6),
                    diameterMM=round(pad["hole"]*MIL,6),
                    projectionOnly=True))
    return out


def assembly_screen(request):
    """Rigidly reproject available V2 component contours at the actual poses.
    Use a conservative full pad envelope, not merely a pin centre or hole."""
    from shapely import Polygon, box
    from shapely.affinity import rotate, translate
    start={p["ref"]:p for p in request["sourceParts"]}
    now={p["ref"]:p for p in request["parts"]}
    if start.keys()!=now.keys() or len(now)!=len(request["parts"]):
        raise ValueError("ASSEMBLY_COMPONENT_SET")
    bodies={}
    for item in request["bodies"]:
        ref=item["ref"]
        a=start[ref]
        b=now[ref]
        if ref in bodies or a["layer"]!=b["layer"] or a["layer"]!=item["side"]:
            raise ValueError("ASSEMBLY_BODY_SCOPE")
        poly=Polygon(item["polygon"])
        if not poly.is_valid or poly.area<=0:
            raise ValueError("ASSEMBLY_BODY_GEOMETRY")
        poly=rotate(poly,b["rotation"]-a["rotation"],origin=(a["x"],a["y"]))
        bodies[ref]=translate(poly,b["x"]-a["x"],b["y"]-a["y"])
    rows=[]
    unknown=[]
    ignored=set(request["standalone"])
    for ref,a in now.items():
        if ref in ignored:
            continue
        for p in a["pads"]:
            if p["layer"]!=12 or not p["hole"]>0:
                continue
            center=Point(p["x"],p["y"])
            w,h=p["width"]/2,p["height"]/2
            body=box(p["x"]-w,p["y"]-h,p["x"]+w,p["y"]+h)
            body=rotate(body,p["rotation"],origin=center)
            for other,b in now.items():
                if other in ignored or a["layer"]==b["layer"]:
                    continue
                if other not in bodies:
                    unknown.append(other)
                    continue
                shape=bodies[other]
                distance=body.distance(shape)*MIL
                rows.append(dict(land=ref+"."+p["number"],body=other,net=p["net"],
                    centerInside=shape.covers(center),gapMM=round(distance,6),
                    centerDistanceMM=round(shape.exterior.distance(center)*MIL,6),
                    overlaps=body.intersects(shape),meetsGap=not body.intersects(shape) and
                    distance+1e-8>=request["partGapMM"]))
    return dict(bodyCount=len(bodies),pairs=sorted(rows,key=lambda r:r["gapMM"]),
                unknown=sorted(set(unknown)),projectionOnly=True,
                blocked=[r for r in rows if not r["meetsGap"]])
