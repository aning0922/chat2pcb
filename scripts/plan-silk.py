# /// script
# requires-python = ">=3.10"
# dependencies = ["gerbonara==1.6.3", "shapely==2.2.0"]
# ///
"""Read a sealed two-layer export and propose only designator translations."""
import hashlib
import io
import json
import math
import runpy
import sys
import zipfile
from pathlib import Path

from shapely import STRtree, box
from shapely.affinity import translate

dfm = runpy.run_path(str(Path(__file__).with_name('review-dfm.py')))
MIL = .0254
GAP = .15
GUARD = .025  # margin for bounding-box and native grid rounding


def require(condition, code):
    if not condition:
        raise ValueError(code)


def move_candidates(body, text, keep, obstacles, board, mask, ink, gap, radius):
    """Search near each edge in order of proximity to the part and old text."""
    x1,y1,x2,y2 = body.bounds
    u,v = text.centroid.coords[0]
    w,h = (text.bounds[2]-text.bounds[0])/2, (text.bounds[3]-text.bounds[1])/2
    points = set()
    for i in range(1 + int(radius/.4)):
        d = gap + GUARD + .035 + i*.4
        for x,y in ((x1-w-d,None),(x2+w+d,None),(None,y1-h-d),(None,y2+h+d)):
            lo,hi,step = (x1,x2,2*w) if x is None else (y1,y2,2*h)
            offsets = {(lo+hi)/2,lo,hi,lo+step/2,hi-step/2,u if x is None else v}
            offsets.update(lo+j*.4 for j in range(-3,4+math.ceil((hi-lo)/.4)))
            for t in offsets:
                points.add((round(t if x is None else x,5),round(t if y is None else y,5)))
    cx,cy=body.centroid.coords[0]
    def score(p):
        return .6*math.dist(p,(cx,cy))+.4*math.dist(p,(u,v))
    found=[]
    for x,y in sorted(points,key=lambda p:(score(p),p)):
        new=translate(text,xoff=x-u,yoff=y-v)
        if body.distance(new)>radius or not board.covers(new):
            continue
        if any(len(idx.query(new,predicate='dwithin',distance=gap+GUARD)) for idx in (obstacles,mask,ink)):
            continue
        if any(new.distance(other)<gap+GUARD for other in keep):
            continue
        found.append((new,x-u,y-v))
        if len(found)>=96:
            break
    return found


def assign(options, gap, limit=30000):
    orders=sorted(options,key=lambda k:(len(options[k]),k))
    placed={}
    visited=0
    def search(i):
        nonlocal visited
        if i==len(orders):
            return True
        key=orders[i]
        for candidate in options[key]:
            visited+=1
            if visited>limit:
                return False
            if all(candidate[0].distance(p[0])>=gap+GUARD for p in placed.values()):
                placed[key]=candidate
                if search(i+1):
                    return True
                placed.pop(key)
        return False
    return (placed if search(0) else None),visited


def solve(board, mask_shapes, silk_shapes, entries, bodies, locked=(), gap=GAP, radius=4):
    require(.15<=gap<=1 and .5<=radius<=8,'SILK_LIMITS')
    require(set(locked)<=set(entries),'SILK_UNKNOWN_LOCK')
    inner=board.buffer(-gap-GUARD)
    mask=STRtree(mask_shapes)
    ink=STRtree(silk_shapes)
    body_index=STRtree(list(bodies.values()))
    keep,fix,problems=[],[],{}
    for ref in sorted(entries,key=lambda r:(r not in locked,r)):
        t=entries[ref]['shape']
        reasons=[]
        if not inner.covers(t):
            reasons.append('edge')
        if len(mask.query(t,predicate='dwithin',distance=gap+GUARD)):
            reasons.append('opening')
        if any(t.distance(b)<gap+GUARD for k,b in bodies.items() if k!=ref):
            reasons.append('body')
        if any(t.distance(label)<gap+GUARD for label in keep):
            reasons.append('label')
        if reasons:
            fix.append(ref)
            problems[ref]=reasons
        else:
            keep.append(t)
    require(not (set(fix)&set(locked)),'SILK_LOCKED_CONFLICT')
    # The existing silk includes the old label itself. Keep all of that ink as
    # an obstacle so a move cannot erase or collide with a polarity mark.
    options={ref:move_candidates(bodies[ref],entries[ref]['shape'],keep,body_index,
                                 inner,mask,ink,gap,radius) for ref in fix}
    group,visits=assign(options,gap)
    require(group is not None,'SILK_NO_SAFE_LOCAL_PLAN')
    moves=[]
    for ref,(rect,dx,dy) in sorted(group.items()):
        e=entries[ref]
        moves.append(dict(ref=ref,id=e['id'],heightMm=e['height'],fromMm=e['pos'],
                          at=[round(e['pos'][0]+dx,6),round(e['pos'][1]+dy,6)],
                          envelopeMm=[round(x,6) for x in rect.bounds],reasons=problems[ref]))
    return dict(moves=moves,retained=sorted(set(entries)-set(fix)),visited=visits,
                options={k:len(x) for k,x in options.items()})


def verify_label(label, raw):
    # Earlier exports contain the text box but omit its native layer.
    # A top-side component alone cannot identify the layer of its text.
    require(raw.get('layer') is not None, 'SILK_LABEL_LAYER_MISSING')
    require(raw['layer']==3 and label['key']=='Designator' and label['ref']==label['value'],
            'SILK_LABEL_AMBIGUOUS')
    require(raw['fontSize']>0 and raw['lineWidth']>0 and abs(math.remainder(raw['rotation'],90))<1e-6,
            'SILK_FONT_UNVERIFIED')
    require(abs(raw['fontSize']*MIL-label['heightMm'])<1e-5 and
            abs(raw['lineWidth']*MIL-label['strokeMm'])<1e-5 and
            abs(math.remainder(raw['rotation']-label['angle'],360))<1e-6 and
            math.dist([raw['x']*MIL,raw['y']*MIL],label['positionMm'])<1e-4,'SILK_LANDMARK_CHANGED')


def propose(root, options):
    journal=json.loads((root/'delivery.json').read_bytes())
    require(journal['state']=='completed' and journal['sourceUnchanged'] and journal['designUnchanged'],
            'SILK_EXPORT_INCOMPLETE')
    def data(name):
        raw=(root/name).read_bytes()
        require([f['sha256'] for f in journal['manifest'] if f['path']==name]==[hashlib.sha256(raw).hexdigest()],
                'SILK_EXPORT_CHANGED')
        return raw if name.endswith('.zip') else json.loads(raw)
    checks=data('checks.json')
    document=data('pcb-document.json')
    parts=document['components']
    labels=data('text-bounds-native.json')
    require(document['truncated'] is False and 0<len(parts)<=30 and len(parts)==document['counts']['components']
            and data('routing.json')['layers']==2 and all(c['layer']==1 for c in parts),'SILK_SCOPE_UNSUPPORTED')
    require(checks['filesValid'] and checks['sourceSha256']==journal['sourceSha256']
            and checks['outlineCheck']['matched'] and labels['status']=='ok','SILK_CHECKS_UNVERIFIED')
    bodies,entries={},{}
    for c in parts:
        b=c['primitiveBounds']
        ref=c['designator']
        require(ref and ref not in bodies and all(math.isfinite(b[k]) for k in ['minX','minY','maxX','maxY'])
                and b['minX']<b['maxX'] and b['minY']<b['maxY'],'SILK_PART_AMBIGUOUS')
        bodies[ref]=box(*(b[k]*MIL for k in ['minX','minY','maxX','maxY']))
    for label in checks['silkscreen']:
        ref=label['ref']
        hits=[r for r in labels['rows'] if r['id']==label['id'] and r['ref']==ref]
        require(ref in bodies and ref not in entries and len(hits)==1
                and any(c['id']==label['componentId'] and c['designator']==ref for c in parts),
                'SILK_LABEL_AMBIGUOUS')
        raw=hits[0]
        bounds=raw['bounds']
        verify_label(label,raw)
        ext=[bounds[k]*MIL for k in ['minX','minY','maxX','maxY']]
        require(ext[0]<ext[2] and ext[1]<ext[3] and all(map(math.isfinite,ext)),'SILK_INVALID_BOUNDS')
        shape=box(*ext).buffer(raw['lineWidth']*MIL/2,join_style='mitre')
        entries[ref]=dict(shape=shape,pos=label['positionMm'],id=label['id'],height=label['heightMm'])
    require(len(entries)==len(labels['rows'])==len(parts),'SILK_VISIBLE_LABEL_COVERAGE')
    with zipfile.ZipFile(io.BytesIO(data('fabrication.zip'))) as z:
        require(sum(i.file_size for i in z.infolist())<=64*1024*1024,'SILK_ARCHIVE_LIMIT')
        def film(suffix):
            hits=[i for i in z.infolist() if i.filename.upper().endswith(suffix)]
            require(len(hits)==1,'SILK_FILM_MISSING')
            return z.read(hits[0])
        board=dfm['board_outline'](film('.GKO'))
        mask=dfm['polygons'](dfm['read_film'](film('.GTS'))[0])
        ink=dfm['polygons'](dfm['read_film'](film('.GTO'))[0])
        require(mask and ink and board.geom_type=='Polygon','SILK_EMPTY_FILM')
    result=solve(board,mask,ink,entries,bodies,**options)
    return dict(**result,sourceSha256=journal['sourceSha256'],designSha256=journal['designBefore']['sha256'],
                verifiedLayers=[1,2],minGapMm=options.get('gap',GAP))


if __name__=='__main__':
    try:
        print(json.dumps(propose(Path(sys.argv[1]),json.loads(sys.argv[2])),allow_nan=False))
    except (ValueError,KeyError,TypeError,IndexError,OverflowError) as exc:
        code=str(exc)
        print(json.dumps(dict(blocked=code if code.startswith('SILK_') else 'SILK_INPUT_UNVERIFIED')))
