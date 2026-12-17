# /// script
# requires-python = ">=3.10"
# dependencies = ["gerbonara==1.6.3", "shapely==2.2.0"]
# ///
"""Measure both outer faces of a sealed JLC manufacturing export in millimeters."""
from copy import copy
import hashlib
import io
import json
import math
import sys
import zipfile
from collections import Counter, defaultdict
from itertools import groupby
from pathlib import Path

import gerbonara
import shapely
from gerbonara import ExcellonFile, GerberFile, graphic_primitives as gp
from gerbonara.apertures import CircleAperture
from gerbonara.graphic_objects import Arc, Flash, Line
from gerbonara.utils import MM, approximate_arc
from shapely import STRtree, build_area, make_valid
from shapely.geometry import GeometryCollection, LineString, Point, Polygon
from shapely.ops import nearest_points, polygonize_full, unary_union

MASK_WEB = 0.10
SILK_GAP = 0.15
COMPONENT_RING = 0.20
EPS = 0.000001
PAD_BINDING = 0.002
MIL = 0.0254


def xy(point):
    return [round(point.x, 6), round(point.y, 6)]


def primitive_shape(g):
    if isinstance(g, gp.Rectangle):
        # Gerbonara 1.6.3's to_arc_poly() returns the bounding box here.
        # AM 21 uses a CCW angle. Rotate all four actual corners about the
        # already transformed centre before applying exposure polarity.
        c,s=math.cos(g.rotation),math.sin(g.rotation)
        return Polygon([(g.x+c*u-s*v,g.y+s*u+c*v) for u,v in
                        ((-g.w/2,-g.h/2),(g.w/2,-g.h/2),(g.w/2,g.h/2),(-g.w/2,g.h/2))])
    if isinstance(g, gp.Circle):
        return Point(g.x, g.y).buffer(g.r, quad_segs=72)
    if isinstance(g, gp.Line):
        return LineString([(g.x1, g.y1), (g.x2, g.y2)]).buffer(g.width / 2, quad_segs=72)
    points = []
    for a, b, (clockwise, center) in g.to_arc_poly().segments:
        if clockwise is None:
            points.append(a)
        elif math.dist(a, center) < 1e-12:
            if math.dist(a, b) > 1e-9:
                raise ValueError("Undefined nonzero aperture arc")
            points.append(a)
        else:
            points.extend(approximate_arc(*center, *a, *b, clockwise, max_error=.0003, clip_max_error=True))
    if len(set(points)) < 3:
        return GeometryCollection()
    shape = Polygon(points)
    return shape if shape.is_valid else make_valid(shape)


def compose(exposures):
    result = GeometryCollection()
    for dark, run in groupby(exposures, key=lambda pair: pair[0]):
        group = unary_union([p for _, p in run])
        result = result.union(group) if dark else result.difference(group)
    return result


def object_shape(obj):
    # Aperture clear primitives are local to the aperture, independent of the image polarity.
    obj = copy(obj)
    obj.polarity_dark = True
    # A circular-aperture arc sweeps a disk over the *entire* centreline.
    # The generic arc-polygon conversion can omit the second semicircular
    # cap. Adjacent arcs then look disconnected at an exact shared endpoint.
    if isinstance(obj, Arc) and isinstance(obj.aperture, CircleAperture) and not getattr(obj.aperture,"hole_dia",None):
        arc = obj.converted(MM)
        pieces = arc.approximate(max_error=.0001, unit=MM)
        path = [(arc.x1,arc.y1), *((p.x2,p.y2) for p in pieces), (arc.x2,arc.y2)]
        return LineString(path).buffer(arc.aperture.diameter/2, quad_segs=72)
    return compose((p.polarity_dark, primitive_shape(p)) for p in obj.to_primitives(unit=MM))


def polygons(shape):
    if shape.is_empty:
        return []
    if shape.geom_type == "Polygon":
        return [shape]
    return [p for child in getattr(shape, "geoms", []) for p in polygons(child)]


def read_film(raw):
    objects = GerberFile.from_string(raw.decode()).objects
    flashed, centers, strokes, exposures = [], [], [], []
    for original in objects:
        obj = original.converted(MM) if isinstance(original, (Flash, Line, Arc)) else original
        shape = object_shape(obj)
        exposures.append((obj.polarity_dark, shape))
        if isinstance(obj, Flash) and obj.polarity_dark:
            centers.append(Point(obj.x, obj.y))
            flashed.append(shape)
        if isinstance(obj, (Line, Arc)) and obj.polarity_dark and hasattr(obj.aperture, "diameter"):
            strokes.append((obj.aperture.diameter, obj.x1, obj.y1))
    return compose(exposures), STRtree(centers), flashed, strokes


def board_outline(raw):
    lines = []
    for original in GerberFile.from_string(raw.decode()).objects:
        obj = original.converted(MM)
        if isinstance(obj, Arc):
            pieces = obj.approximate(max_error=.0001, unit=MM)
            coords = [(obj.x1, obj.y1), *((p.x2, p.y2) for p in pieces), (obj.x2, obj.y2)]
        elif isinstance(obj, Line):
            coords = [(obj.x1, obj.y1), (obj.x2, obj.y2)]
        else:
            raise ValueError("Board outline requires routed centerlines")
        lines.append(LineString([(round(x, 7), round(y, 7)) for x, y in coords]))
    edges = unary_union(lines)
    _, cuts, dangles, invalid = polygonize_full(lines)
    board = build_area(edges)
    if board.is_empty or any(not g.is_empty for g in (cuts, dangles, invalid)):
        raise ValueError("Unclosed board outline")
    return board


def drill_table(raw):
    holes = []
    for src in ExcellonFile.from_string(raw.decode()).objects:
        obj = src.converted(MM)
        if isinstance(obj, Flash):
            center = Point(obj.x, obj.y)
        elif isinstance(obj, Line):
            center = Point((obj.x1 + obj.x2) / 2, (obj.y1 + obj.y2) / 2)
        else:
            raise ValueError("Unsupported plated drill route")
        holes.append((center, object_shape(obj), obj.aperture.diameter))
    return holes


def register_drills(holes, components, routing):
    index = STRtree([h[0] for h in holes])
    used, via_list, lands = set(), [], []
    def match(x, y):
        hits = index.query(Point(x * MIL, y * MIL), predicate="dwithin", distance=PAD_BINDING)
        if len(hits) != 1 or int(hits[0]) in used:
            raise ValueError("Ambiguous or missing plated drill at %.6f, %.6f mm" % (x * MIL, y * MIL))
        i = int(hits[0])
        used.add(i)
        return holes[i]
    for part in components:
        for p in part["pins"]:
            if p["layer"] == 12 and p["metallization"] is True:
                center, hole, _ = match(p["x"], p["y"])
                lands.append((part["designator"] + "." + str(p["number"]), center, hole))
    for v in routing["objects"]:
        if v["kind"] == "Via":
            center, hole, diameter = match(v["x"], v["y"])
            if abs(diameter - v["holeDiameter"] * MIL) > .0001:
                raise ValueError("Plated drill diameter differs from native via")
            via_list.append((v, center, hole))
    if len(used) != len(holes):
        raise ValueError("Unbound plated drills in primary NC file")
    return lands, via_list


def check_face(side, films, board, components, lands, vias):
    copper, flash_index, flashes, _ = films["cu"]
    mask = polygons(films["mask"][0])
    paste = polygons(films["paste"][0])
    silk = polygons(films["silk"][0])
    masks, pastes, inks = STRtree(mask), STRtree(paste), STRtree(silk)
    labels = defaultdict(set)
    for comp in components:
        for p in comp["pins"]:
            if p["layer"] == side or (p["layer"] == 12 and p["metallization"]):
                pos = Point(p["x"] * MIL, p["y"] * MIL)
                for idx in masks.query(pos, predicate="intersects"):
                    labels[int(idx)].add(comp["designator"] + "." + str(p["number"]))
    findings = []
    def note(kind, position, refs=(), **values):
        findings.append(dict(kind=kind, xyMm=xy(position), pads=sorted(refs), **values))
    minimum_web = None
    for i, aperture in enumerate(mask):
        if len(mask) > 1:
            _, distances = masks.query_nearest(aperture, exclusive=True, return_distance=True)
            if len(distances):
                gap = float(min(distances))
                minimum_web = gap if minimum_web is None else min(minimum_web, gap)
        for j in masks.query(aperture, predicate="dwithin", distance=MASK_WEB):
            j = int(j)
            if j <= i:
                continue
            gap = aperture.distance(mask[j])
            if gap < MASK_WEB - EPS:
                a, b = nearest_points(aperture, mask[j])
                note("mask_web", LineString([a, b]).centroid, labels[i] | labels[j], gapMm=round(gap, 6))
        if silk:
            stroke = silk[int(inks.nearest(aperture))]
            gap = aperture.distance(stroke)
            if gap < SILK_GAP - EPS:
                a, b = nearest_points(aperture, stroke)
                mark, overlap = a, 0
                if gap < EPS:
                    hits = inks.query(aperture, predicate="intersects")
                    contact = aperture.intersection(unary_union([silk[int(k)] for k in hits]))
                    overlap = contact.area
                    if overlap > EPS:
                        mark = contact.representative_point()
                note("silk_overlap" if overlap > EPS else "silk_near", mark, labels[i],
                     gapMm=round(gap, 6), overlapMm2=round(overlap, 6))
    for v, center, hole in vias:
        hits = masks.query(hole, predicate="intersects")
        if not len(hits):
            continue
        exposed = hole.intersection(unary_union([mask[int(i)] for i in hits]))
        p_ix = pastes.query(exposed, predicate="intersects")
        overlap = sum(exposed.intersection(paste[int(i)]).area for i in p_ix)
        if overlap > EPS:
            pad_refs = set().union(*(labels[int(i)] for i in hits))
            note("open_via_in_paste", center, pad_refs, nativeVia=v["primitiveId"], net=v["net"],
                 overlapMm2=round(overlap, 6))
    min_ring = None
    copper_islands = polygons(copper)
    islands = STRtree(copper_islands)
    for ref, pos, hole in lands:
        ids = flash_index.query(pos, predicate="dwithin", distance=PAD_BINDING)
        candidates = [flashes[int(i)] for i in ids if flashes[int(i)].covers(pos)]
        local = [copper_islands[int(i)] for i in islands.query(pos, predicate="intersects")]
        material = unary_union(local)
        ring = hole.distance(material.boundary) if material.covers(hole) else 0
        method = "etched-copper"
        if candidates:
            land = min(candidates, key=lambda shape: shape.area)
            ring = min(ring, hole.distance(land.boundary)) if land.covers(hole) else 0
            method = "pad-flash-and-etched-copper"
        row = dict(pads=[ref], xyMm=xy(pos), ringMm=round(ring, 6), method=method)
        if min_ring is None or row["ringMm"] < min_ring["ringMm"]:
            min_ring = row
        if ring < COMPONENT_RING - EPS:
            findings.append(dict(kind="component_ring", **row))
    outside = polygons(films["silk"][0].difference(board))
    for piece in outside:
        note("silk_outside_board", piece.representative_point(), areaMm2=round(piece.area, 6))
    strokes = films["silk"][3]
    fine = [(diam,x,y) for diam,x,y in strokes if diam < SILK_GAP-EPS]
    for diam, group in groupby(sorted(fine), key=lambda row: row[0]):
        items = list(group)
        note("silk_stroke_width", Point(*items[0][1:]), widthMm=round(diam, 6), strokeCount=len(items))
    counts = Counter(row["kind"] for row in findings)
    return dict(maskOpenings=len(mask), minimumMaskWebMm=round(minimum_web, 6) if minimum_web is not None else None, maskWebBelowLimit=counts["mask_web"],
                openViaInPaste=counts["open_via_in_paste"], componentHoleCount=len(lands),
                minimumComponentRing=min_ring, silkOverlapOpenings=counts["silk_overlap"],
                silkWithinLimitOpenings=counts["silk_overlap"] + counts["silk_near"],
                silkOutsideBoardAreaMm2=round(sum(p.area for p in outside), 6),
                minimumSilkStrokeMm=round(min(s[0] for s in strokes), 6) if strokes else None,
                findings=findings)


def review(root):
    files = {n: (root / n).read_bytes() for n in ("fabrication.zip", "routing.json", "pcb-document.json")}
    document = json.loads(files["pcb-document.json"])
    components = document["components"]
    routing = json.loads(files["routing.json"])
    with zipfile.ZipFile(io.BytesIO(files["fabrication.zip"])) as z:
        if sum(info.file_size for info in z.infolist()) > 64 * 1024 * 1024:
            raise ValueError("Fabrication archive exceeds delivery size limit")
        def member(test):
            found = [i for i in z.infolist() if not i.is_dir() and test(Path(i.filename))]
            if len(found) != 1:
                raise ValueError("Missing or ambiguous fabrication layer or primary plated NC file")
            return z.read(found[0])
        def film(suffix):
            return member(lambda path: path.suffix.upper() == suffix)
        board = board_outline(film(".GKO"))
        holes = drill_table(member(lambda path: path.name.upper() == "DRILL_PTH_THROUGH.DRL"))
        lands, vias = register_drills(holes, components, routing)
        faces = {}
        for side, name, prefix in [(1, "top", ".GT"), (2, "bottom", ".GB")]:
            layers = {k: read_film(film(prefix + suffix)) for k, suffix in
                      [("cu", "L"), ("mask", "S"), ("silk", "O")]}
            # A top-only assembly may omit the bottom stencil entirely.
            # Never accept an ambiguous file, incomplete inventory or a
            # missing film on a side with a mounted part or surface pad.
            no_bottom_stencil = (side == 2 and components and document.get("truncated") is False
                and document.get("counts", {}).get("components") == len(components)
                and all(c.get("layer") == 1 and c.get("pins") and
                        all(p.get("layer") in (1, 12) for p in c["pins"]) for c in components)
                and not any(Path(n).suffix.upper() == ".GBP" for n in z.namelist()))
            layers["paste"] = ((GeometryCollection(), STRtree([]), [], []) if no_bottom_stencil
                               else read_film(film(prefix + "P")))
            faces[name] = check_face(side, layers, board, components, lands, vias)
            faces[name]["pasteSource"] = "omitted-top-only-assembly" if no_bottom_stencil else "film"
    return dict(inputSha256={k: hashlib.sha256(v).hexdigest() for k, v in files.items()},
                engine=dict(gerbonara=gerbonara.__version__, shapely=shapely.__version__),
                thresholdsMm=dict(maskWeb=MASK_WEB, silkToOpening=SILK_GAP, componentRingReview=COMPONENT_RING),
                primaryPlatedDrills=len(holes), matchedVias=len(vias), faces=faces)


if __name__ == "__main__":
    if sys.argv[1:] == ["--check-runtime"]:
        print(f"Gerbonara {gerbonara.__version__}, Shapely {shapely.__version__}")
        sys.exit(0)
    if len(sys.argv) != 2:
        sys.exit("Usage: review-dfm.py CAPTURE_DIRECTORY")
    print(json.dumps(review(Path(sys.argv[1])), ensure_ascii=False, separators=(",", ":"), allow_nan=False))
