"""Exercise actual Gerber polarity and round/slotted NC geometry on a synthetic board."""
import importlib.util
import json
import tempfile
import runpy
import unittest
from pathlib import Path
from zipfile import ZipFile

spec = importlib.util.spec_from_file_location("dfm", Path(__file__).resolve().parents[1] / "scripts/review-dfm.py")
dfm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dfm)
silk = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/plan-silk.py"))


class SilkPlanning(unittest.TestCase):
    def fixture(self, dx=0, ref="Q12"):
        from shapely import box
        board = box(dx, -15, dx+17, -2)
        pad = box(dx+6, -10, dx+7, -9)
        body = box(dx+5, -11, dx+8, -8)
        label = dict(shape=box(dx+6, -10, dx+7.5, -9), pos=[dx+6,-10], id="a", height=1)
        return board, [pad], [label["shape"]], {ref:label}, {ref:body}

    def test_mark_layer_text_rotation_and_stroke_proof(self):
        check = silk['verify_label']
        label = dict(ref='Q12', key='Designator', value='Q12', heightMm=1.016,
                     strokeMm=.1524, angle=270, positionMm=[2.54, -2.54])
        raw = dict(fontSize=40, lineWidth=6, rotation=-90, x=100, y=-100)
        with self.assertRaisesRegex(ValueError,'SILK_LABEL_LAYER_MISSING'):
            check(label,raw)
        raw['layer']=3
        check(label,raw)
        for key,value in [('layer',4),('rotation',0),('lineWidth',7),('x',101)]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                check(label,dict(raw, **{key:value}))
        for key,value in [('key','Name'),('value','Q21')]:
            with self.subTest(key=key), self.assertRaisesRegex(ValueError,'SILK_LABEL_AMBIGUOUS'):
                check(dict(label, **{key:value}),raw)

    def test_new_board_renumber_translate_preserve_and_replan(self):
        from shapely import box
        solve=silk['solve']
        a=solve(*self.fixture())
        b=solve(*self.fixture(37, "R304"))
        self.assertEqual(len(a["moves"]),1)
        self.assertEqual(b["moves"][0]["ref"],"R304")
        self.assertAlmostEqual(a["moves"][0]["at"][0]+37,b["moves"][0]["at"][0])
        opts=self.fixture()
        new=box(*a["moves"][0]["envelopeMm"])
        self.assertGreater(new.distance(opts[1][0]),.15)
        opts[3]["Q12"]["shape"]=new
        self.assertFalse(solve(*opts)["moves"])

    def test_locked_or_blocked_is_not_a_partial_plan(self):
        args=self.fixture()
        with self.assertRaisesRegex(ValueError,"LOCKED_CONFLICT"):
            silk['solve'](*args,locked=["Q12"])
        with self.assertRaisesRegex(ValueError,"UNKNOWN_LOCK"):
            silk['solve'](*args,locked=["R2"])
        args[2].append(args[0])
        with self.assertRaisesRegex(ValueError,"NO_SAFE_LOCAL_PLAN"):
            silk['solve'](*args)

    def test_joint_choice_can_backtrack_and_stops_at_limit(self):
        from shapely import box
        a,b,c=[(box(x,0,x+1,1),0,0) for x in (0,2,4)]
        choices={"a":[a,b],"b":[a,c],"c":[a,c]}
        plan,count=silk['assign'](choices,.15)
        self.assertEqual(plan["a"],b)
        self.assertGreater(count,3)
        self.assertIsNone(silk['assign'](choices,.15,1)[0])


def film(apertures, *commands):
    return "\n".join(["%FSLAX46Y46*%", "%MOMM*%", *apertures, "%LPD*%", *commands, "M02*"])


def flash(x, y, op="03"):
    return f"X{round(x * 1e6)}Y{round(y * 1e6)}D{op}*"


def board(root, second_hole_x=4):
    source = {
        "Drill_PTH_Through.DRL": "M48\nMETRIC,LZ,0000.00000\nT01C0.30000\nT02C0.60000\n%\nT01\nX1.0Y1.0\nT02\n"
            + f"X{second_hole_x}.0Y3.7G85X{second_hole_x}.0Y4.3\nM30\n",
        "outline.GKO": film(["%ADD10C,0.1*%"], "D10*", flash(0,0,"02"), *[flash(x,y,"01") for x,y in [(8,0),(8,8),(0,8),(0,0)]]),
    }
    for prefix in ("GT", "GB"):
        source["cu."+prefix+"L"] = film(["%ADD10R,0.9X1.8*%"], "D10*", flash(4,4))
        source["mask."+prefix+"S"] = film(["%ADD10R,0.6X0.6*%"], "D10*", flash(1,1), flash(1.65,1))
        source["silk."+prefix+"O"] = film(["%ADD10C,0.16*%"], "D10*", flash(1,1))
        commands = ["D10*", flash(1,1)]
        if prefix == "GB":
            commands += ["%LPC*%", flash(1,1)]
        source["paste."+prefix+"P"] = film(["%ADD10C,0.4*%"], *commands)
    with ZipFile(root / "fabrication.zip", "w") as z:
        for name, data in source.items():
            z.writestr(name, data)
    def pin(num,x,y,layer):
        return dict(number=num,x=x/dfm.MIL,y=y/dfm.MIL,layer=layer,metallization=True)
    parts = [dict(designator="X1",pins=[pin("1",1,1,1),pin("2",1.65,1,1),pin("S",4,4,12)])]
    (root/"pcb-document.json").write_text(json.dumps(dict(components=parts)))
    via = dict(kind="Via",x=1/dfm.MIL,y=1/dfm.MIL,holeDiameter=.3/dfm.MIL,net="REF",primitiveId="via-1")
    (root/"routing.json").write_text(json.dumps(dict(objects=[via])))


class ManufacturingDfm(unittest.TestCase):
    def test_missing_bottom_paste_requires_complete_top_only_inventory(self):
        with tempfile.TemporaryDirectory() as scratch:
            root=Path(scratch)
            board(root)
            fab=root/"fabrication.zip"
            with ZipFile(fab) as z:
                data={k:z.read(k) for k in z.namelist() if not k.endswith(".GBP")}
            with ZipFile(fab,"w") as z:
                for name,raw in data.items():
                    z.writestr(name,raw)
            with self.assertRaises(ValueError):
                dfm.review(root)
            f=root/"pcb-document.json"
            d=json.loads(f.read_text())
            d.update(counts={"components":1},truncated=False)
            d["components"][0]["layer"]=1
            f.write_text(json.dumps(d))
            self.assertEqual(dfm.review(root)["faces"]["bottom"]["pasteSource"],"omitted-top-only-assembly")
            d["components"][0]["pins"][0]["layer"]=2
            f.write_text(json.dumps(d))
            with self.assertRaises(ValueError):
                dfm.review(root)

    def test_localizes_slot_via_bridge_and_silk_on_both_faces(self):
        with tempfile.TemporaryDirectory() as scratch:
            root=Path(scratch)
            board(root)
            report=dfm.review(root)
            top,bottom=report["faces"]["top"],report["faces"]["bottom"]
            self.assertEqual((top["openViaInPaste"],bottom["openViaInPaste"]),(1,0))
            for face in [top,bottom]:
                self.assertEqual(face["minimumComponentRing"]["pads"],["X1.S"])
                self.assertAlmostEqual(face["minimumComponentRing"]["ringMm"],.15,places=5)
                self.assertEqual((face["silkOverlapOpenings"],face["maskWebBelowLimit"]),(1,1))
                self.assertEqual(face["minimumMaskWebMm"],.05)
            bridge=next(f for f in top["findings"] if f["kind"]=="mask_web")
            self.assertEqual(bridge["pads"],["X1.1","X1.2"])
            self.assertAlmostEqual(bridge["gapMm"],.05,places=5)
            self.assertEqual(next(f["pads"] for f in top["findings"] if f["kind"]=="open_via_in_paste"),["X1.1"])
            board(root,second_hole_x=5)
            with self.assertRaisesRegex(ValueError,"plated drill"):
                dfm.review(root)


class OfflineBench(unittest.TestCase):
    def setUp(self):
        self.cam = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/bench-cam.py"))
        self.rules = dict(width=6, edge=6, clearance=5, widths={}, viaDrill=8, viaDiameter=16)
        def part(ref, x):
            return dict(ref=ref, x=x, y=40, layer=1, locked=True, rotation=0, pads=[
                dict(x=x, y=40, layer=1, width=12, height=12, number="1", net="A", shape="R", hole=0, rotation=0)])
        self.parts = [part("J1",20), part("J2",100)]
        self.input = dict(bounds=[0,0,120,80],radius=0,groups=[dict(components=self.parts)])
        self.group = dict(components=json.loads(json.dumps(self.parts)), tag="B", status="found",
                          lines=[["A",1,20,40,100,40,6]],vias=[])

    def check(self):
        return self.cam["validate"](self.input,self.rules,self.group)

    def test_closed_outline_is_proven_not_approximated_by_a_box(self):
        edges=[[0,0,"L",40,0],[40,100,"L",40,0],[40,100,"L",0,100],[0,0,"L",0,100]]
        area=self.cam["outline_frame"]
        self.assertEqual(area(edges,{}),([0,0,40,100],0))
        more=edges[1:]+[[20,0,"L",40,0],[0,0,"L",20,0]]
        self.assertEqual(area(more,{}),area(edges,{}))
        for bad in [edges[:-1], edges+[edges[0]],edges+[[4,4,"L",6,4,6,6,4,4]],
                    [[0,0,"L",40,40,0,40,40,0,0,0]]]:
            with self.assertRaises(ValueError):
                area(bad,{})
        review={}
        self.assertEqual(area([[0,0,"L",20,0,40,20,40,100,0,100,0,0]],review),([0,0,40,100],0))
        self.assertIn("contourMil",review)
        with self.assertRaises(ValueError):
            area([["R",1,2,20,20,30,0]],{})

    def test_outline_geometry_rejects_copper_in_cut_corner(self):
        from copy import deepcopy
        group=deepcopy(self.group)
        checked=self.cam["validate"](self.input,self.rules,group,
            geometry={"contourMil":[[0,0],[8,0],[8,8],[0,8],[0,0]]})
        self.assertFalse(checked["eligible"])
        self.assertTrue(any(i[0]=="EDGE" for i in checked["issues"]))

    def test_empty_graphics_must_resolve_to_non_copper_artwork(self):
        key=("A","g")
        for layer,number,net,drop in [(3,"","",True),(1,"","",False),(50,"1","",False),(7,"","G",False)]:
            links={key:["PAD_NET","A",number,net,"g",0]}
            self.cam["non_land_links"]([["POLY","g",0,"",layer]],"A",links)
            self.assertEqual(key not in links,drop)

    def test_template_label_is_not_an_extra_rule_or_graphic(self):
        read=self.cam["exchange"]["parse"]
        rows=[["DOCTYPE","PCB"],["CANVAS"],["LAYER_PHYS",1],["LAYER_PHYS",2],["RULE","1","x"]]
        def blob(*extra):
            return b"".join((json.dumps(r)+"\n").encode() for r in rows+list(extra))
        tmpl=["RULE_TEMPLATE","x"]
        self.assertEqual(read(blob(tmpl))[1]["RULE_TEMPLATE"],[tmpl])
        for bad in [blob(tmpl,tmpl),blob(["RULE_TEMPLATE",{}]),blob(["RULE_TEMPLATE","x",42])]:
            with self.assertRaisesRegex(ValueError,"UNSUPPORTED_RULE_TEMPLATE"):
                read(bad)

    def test_one_chord_requires_unique_endpoints_and_tiny_sagitta(self):
        from types import SimpleNamespace as NS
        one=NS(x1=0,y1=0,x2=.0254,y2=0,aperture=NS(diameter=.254))
        match=self.cam["match_strokes"]
        def check(angle,count):
            tracks=[]
            match(tracks,[["N",1,0,0,1,0,10,angle]],{1:[one]*count},0,0,True)
            return tracks
        self.assertEqual(len(check(5,1)),1)
        for angle,count in [(5,2),(90,1)]:
            with self.assertRaises(ValueError):
                check(angle,count)

    def test_native_matrix_uses_labels_units_and_rejects_inconsistent_cells(self):
        m=self.cam["machining"]
        labels=["Track","SMD Pad","TH Pad","Via","Slot Region","Hole"]
        table=[[.1524 for _ in range(i+1)] for i in range(6)]
        table[4][0]=.254
        spec=dict(row=labels,column=labels,unit="mm",isSetDefault=True,tables={"1":dict(status=1,content=table)})
        config={"config":{"Spacing":{"Safe Spacing":{"a":spec}}}}
        p=m["spacing_matrix"](config)
        self.assertEqual(p["slot"]["track"],10)
        self.assertEqual(p["track"]["slot"],10)
        self.assertEqual(p["smd"]["smd"],6)
        self.assertEqual(m["pair_limit"](p,"hole","hole",9),9)
        spec.update(unit="mil")
        self.assertEqual(m["spacing_matrix"](config)["via"]["smd"],.1524)
        table[0].append(2)
        with self.assertRaisesRegex(ValueError,"NATIVE_SPACING_UNAVAILABLE"):
            m["spacing_matrix"](config)
        table[0]=[]
        with self.assertRaises(ValueError):
            m["spacing_matrix"](config)
        spec["tables"]["1"]["status"]=0
        with self.assertRaises(ValueError):
            m["spacing_matrix"](config)

    def test_internal_gap_is_compared_not_waived(self):
        for parts in (self.parts,self.group["components"]):
            parts[0]["pads"].append(dict(parts[0]["pads"][0],net="B",number="2",y=56))
        self.assertTrue(self.check()["internalGaps"])
        p={"smd":{"smd":4,"track":5},"track":{"smd":5,"track":5}}
        inspect=lambda:self.cam["validate"](self.input,self.rules,self.group,geometry={"spacingMil":p})
        self.assertTrue(inspect()["eligible"])
        p["smd"]["smd"]=4.1
        self.assertTrue(inspect()["internalGaps"])
        self.assertFalse(inspect()["eligible"])
        p["smd"]["smd"]=4
        p["smd"]["track"]=p["track"]["smd"]=8
        self.assertFalse(inspect()["eligible"])

    def test_rotated_rectangle_uses_real_edges(self):
        import math
        from shapely import Point
        for theta in (math.pi/4,-math.pi/4):
            rect=dfm.gp.Rectangle(1,2,2,.2,rotation=theta)
            geom=dfm.primitive_shape(rect)
            self.assertAlmostEqual(geom.area,.4)
            self.assertTrue(geom.covers(Point(1+.9*math.cos(theta),2+.9*math.sin(theta))))
            self.assertFalse(geom.covers(Point(1+.9*math.cos(theta),2-.9*math.sin(theta))))

    def test_polygon_cut_clearance_and_independent_ring_identity(self):
        from shapely import Polygon
        m=self.cam["machining"]
        pts=[(1,1),(5,1),(5,2),(2,2),(2,5),(1,5),(1,1)]
        slot=dict(ref="D",gapsMM=dict(track=.3,via=.16),**m["outline_slot"](Polygon(pts).exterior))
        line=["S",1,0,3/.0254,4/.0254,3/.0254,.2/.0254]
        via=["V",3/.0254,3/.0254,.1/.0254,.4/.0254]
        a,b=m["slot_gaps"]([slot],[line],[via])
        self.assertFalse(a["passGap"])
        self.assertAlmostEqual(b["gapMM"],.799)
        outer=[0,0,"L",8,0,8,8,0,8,0,0]
        inner=[1,1,"L",*[v for xy in pts[1:] for v in xy]]
        review={}
        self.cam["outline_frame"]([inner,outer],review,match_cuts=True)
        self.assertEqual(len(review["cutContoursMil"]),1)
        with self.assertRaisesRegex(ValueError,"MULTIPLE_LOOPS"):
            self.cam["outline_frame"]([inner,[0,0,"L",3,0,3,3,0,3,0,0]],{},match_cuts=True)
        with self.assertRaisesRegex(ValueError,"BRANCH_OR_GAP") as cm:
            self.cam["outline_frame"]([outer[:-1]+[.001]],{})
        self.assertEqual(cm.exception.detail["design"]["openEnds"],2)

    def test_preserve_only_proven_mechanical_vias_and_bound_drops(self):
        e=self.cam["exchange"]
        raw=b'["DOCTYPE","PCB"]\n["CANVAS",0,0]\n["LAYER_PHYS",1]\n["LAYER_PHYS",2]\n'
        lock=b'["VIA","hole",0,"","",1,2,10,20,0,null,null,1,[]]\n'
        self.assertEqual(e["remove_routes"](raw+lock)[0],raw+lock)
        for obj in (lock.replace(b'"",""',b'"G",""'),b'["LINE","l",0,"G",1,0,0,1,1,10,1]'):
            with self.assertRaisesRegex(ValueError,"PROTECTED_COPPER"):
                e["remove_routes"](raw+obj)
        drop=b'["CONNECT","t",[]]\n["TEARDROP","t","G",1,[1,2],0]\n'
        with self.assertRaisesRegex(ValueError,"UNBOUND_TEARDROP"):
            e["remove_routes"](raw+drop)
        self.assertEqual(e["remove_routes"](raw+drop,["t"])[0],raw)

    def test_require_unambiguous_native_net_class(self):
        check=self.cam["exchange"]["track_bindings"]
        rows=dict(NET=[["NET","V","P"]],RULE=[["RULE","3","p",0,["mm",.254,.508,.762]]],
                  RULE_SELECTOR=[["RULE_SELECTOR",["NET_CLASS","P"],4,{"3":"p"}],
                                 ["RULE_SELECTOR",["NET","V"],4,{"3":"p"}]])
        self.assertEqual(check(rows)["V"]["default"],20)
        rows["RULE_SELECTOR"].pop()
        with self.assertRaisesRegex(ValueError,"UNRESOLVED_NET_CLASS"):
            check(rows)

    def test_differential_spacing_uses_named_nets_without_guessing_names(self):
        rows=dict(NET=[["NET",n,None,None,1,"usb",i,None] for i,n in enumerate(["B","A"])],
                  RULE_SELECTOR=[["RULE_SELECTOR",["DIFF_PAIR","usb"],4,{}]])
        pairs=self.cam["exchange"]["differential_pairs"](rows)
        self.assertEqual(pairs,[dict(name="usb",negative="B",positive="A")])
        rows["NET"].pop()
        with self.assertRaisesRegex(ValueError,"UNRESOLVED_DIFFERENTIAL_PAIR"):
            self.cam["exchange"]["differential_pairs"](rows)
        import copy
        for parts in (self.parts,self.group["components"]):
            for c in copy.deepcopy(parts):
                c.update(ref=c["ref"]+"b",y=60)
                c["pads"][0].update(net="B",y=60)
                parts.append(c)
        self.group["lines"].append(["B",1,20,60,100,60,6])
        self.assertTrue(self.check()["eligible"])
        self.rules["differentialPairs"]=[dict(pairs[0],minGapMil=15)]
        self.assertFalse(self.check()["eligible"])
        self.assertTrue(any(row[0]=="GAP" and row[1].startswith("L") and row[2].startswith("L")
                            for row in self.check()["issues"]))

    def test_length_matching_rechecks_copper_and_preserves_endpoints(self):
        from shapely import box
        m=self.cam["machining"]
        pair=dict(name="pair",positive="A",negative="B",minGapMil=6,toleranceMil=5)
        lines=[["A",1,0,20,300,20,6],["B",2,0,60,275,60,6]]
        r=m["tune_pairs"](lines,[pair],box(-10,-100,310,220),[],[],[],{},self.rules,[])
        self.assertFalse(r["before"][0]["passed"])
        self.assertTrue(r["after"][0]["passed"])
        self.assertEqual(r["lines"][0],lines[0])
        self.assertEqual(r["lines"][1][:4],lines[1][:4])
        self.assertEqual(r["lines"][-1][4:],lines[-1][4:])
        self.assertTrue(all(x[0:2]==["B",2] and x[6]==6 for x in r["lines"][1:]))
        narrow=m["tune_pairs"](lines,[pair],box(-10,56,310,64),[],[],[],{},self.rules,[])
        self.assertFalse(narrow["after"][0]["passed"])
        self.assertEqual(narrow["edits"],[])
        self.assertFalse(m["pair_lengths"](lines[:1],[pair])[0]["passed"])

    def test_reprojection_requires_same_layer_net_width_and_a_bounded_path(self):
        a=[["D",1,0,10,20,10,6]]
        check=lambda b:self.cam["extract"]({"comparePaths":[a,b]})
        self.assertTrue(check([["D",1,0,11,20,11,6]])["bounded"])
        self.assertFalse(check([["D",1,0,13,20,13,6]])["bounded"])
        for k,v in [(0,"E"),(1,2),(6,7)]:
            other=[a[0][:]]
            other[0][k]=v
            with self.assertRaisesRegex(ValueError,"LINE_SET_CHANGED"):
                check(other)

    def test_socket_check_never_disposes_an_active_symbol(self):
        helpers=runpy.run_path(str(Path(__file__).resolve().parents[1]/"scripts/bench-compat.py"))
        def part(id):
            return dict(props={"Designator":id,"Supplier Part":"C1","Supplier Footprint":"DIP-4",
                        "Device":id,"Convert to PCB":"yes","Add into BOM":"yes"},
                        pinInfoMap={str(n):dict(number=str(n),name="SIG",net="SIG") for n in range(4)})
        left={"a":part("IC2"),"b":part("SK3")}
        with self.assertRaisesRegex(ValueError,"SOCKET_ACTIVE_OR_MISSING_PIN"):
            helpers["socketed_part"](None,[],left,{"b":left["b"]},dict(part="IC2",socket="SK3"),[])

    def test_nested_wires_recover_only_exact_labelled_coordinate_lists(self):
        mod=runpy.run_path(str(Path(__file__).resolve().parents[1]/"scripts/bench-compat.py"))
        rows=[["DOCTYPE","SCH"],["WIRE","w1",[[[10,20,30,20]],[[30,20,30,25]]],"style",0],
              ["ATTR","a","w1","NET","VIN"]]
        raw=b"\r\n".join(mod["encode"](v) for v in rows)
        log=[]
        result=mod["unwrap_segments"](raw,rows,log)
        self.assertEqual(mod["rows"](result)[1][2],[[10,20,30,20],[30,20,30,25]])
        self.assertEqual(mod["rows"](result)[2],rows[2])
        self.assertEqual(log[0]["net"],"VIN")
        with self.assertRaisesRegex(ValueError,"WIRE_LABEL"):
            mod["unwrap_segments"](raw,rows[:-1],[])
        with self.assertRaisesRegex(ValueError,"WIRE_SEGMENT_SHAPE"):
            mod["unwrap_segments"](result,mod["rows"](result),[])

    def test_drill_removes_a_junction_without_an_annulus(self):
        hole=dict(ref="MH", x=60,y=40,layer=1,locked=True,rotation=0,pads=[
            dict(x=60,y=40,layer=12,width=24,height=24,number="1",net="A",shape="C",
                 hole=24,rotation=0,drill=[24,0,0])])
        self.parts.append(hole)
        self.group["components"].append(json.loads(json.dumps(hole)))
        report=self.check()
        self.assertFalse(report["eligible"])
        self.assertIn(["OPEN_AFTER_DRILL","A"],report["issues"])
        self.assertIn(["UNRESOLVED_AFTER_DRILL","MH.1"],report["issues"])
        self.assertEqual(report["remaining"],1)
        # Join above the removed disk, then run a single spur to the bore.
        self.group["lines"]=[["A",1,20,40,40,60,6],["A",1,40,60,80,60,6],
                             ["A",1,80,60,100,40,6],["A",1,60,60,60,40,6]]
        self.assertTrue(self.check()["eligible"])

    def test_classify_only_actual_edge_cuts_with_witnessed_copper(self):
        from shapely import Point, box
        edge=self.cam["machining"]["edge_contact"]
        board=box(0,0,10,10)
        t=dict(net="CLK",shape="C",x=0,y=100,number="7",width=60,height=60)
        pt=Point(0,2.54)
        cut=pt.buffer(.4,quad_segs=96)
        films={1:pt.buffer(.762),2:pt.buffer(.762)}
        a=edge(board,films,pt,cut,.8,t,"X")
        self.assertAlmostEqual(a["retained"],.5)
        self.assertEqual(a["ringCoverage"],[1,1])
        self.assertAlmostEqual(a["exposedMM"],.8,places=4)
        self.assertEqual(a["kind"],"plated-edge-contact")
        self.assertGreater(a["portMil"][0],.4/.0254)
        self.assertNotIn("portMil",edge(board,{1:films[1]},pt,cut,.8,t,"X"))
        self.assertNotIn("portMil",edge(board,films,pt,cut,.8,dict(t,net=""),"X"))
        self.assertIsNone(edge(board,films,pt,Point(2,2).buffer(.4),.8,t,"X"))

    def test_diagonal_slots_measure_copper_edges_and_round_caps(self):
        from shapely import LineString, box
        m=self.cam["machining"]
        capsule=LineString([(1,1),(2,2)]).buffer(.2,quad_segs=128)
        profile=m["outline_slot"](capsule.exterior)
        self.assertAlmostEqual(profile["diameterMM"],.402,places=3)
        self.assertEqual(m["outline_slot"](box(1,1,3,4).exterior)["source"],"outline-polygon")
        slot=dict(ref="D",axisMM=[0,0,2,0],diameterMM=1,gapsMM=dict(track=.3,via=.16))
        line=["S",1,0,.898/.0254,2/.0254,.898/.0254,.2/.0254]
        via=["V",2.9/.0254,0,.1/.0254,.4/.0254]
        track,hole=m["slot_gaps"]([slot],[line],[via])
        self.assertAlmostEqual(track["gapMM"],.298)
        self.assertFalse(track["passGap"])
        self.assertTrue(hole["passGap"])
        self.assertAlmostEqual(hole["gapMM"],.2)

    def test_assembly_sweep_tracks_pad_outline_rotation_and_unknown_bodies(self):
        check=self.cam["machining"]["assembly_screen"]
        pin=dict(number="1",layer=12,hole=4,net="SIG",x=105,y=106,width=8,height=4,rotation=0)
        header=dict(ref="P",x=105,y=106,layer=2,rotation=0,pads=[pin])
        host=dict(ref="T",x=100,y=100,layer=1,rotation=0,pads=[])
        q=dict(sourceParts=[header,host],standalone=[],parts=[header,host],partGapMM=.1,
               bodies=[dict(ref="T",side=1,polygon=[[100,100],[110,100],[110,120],[100,120]])])
        self.assertTrue(check(q)["blocked"][0]["centerInside"])
        q["parts"]=[header,dict(host,rotation=90)]
        # Centre clears the body, but the pad envelope does not clear the requested gap.
        r=check(q)
        self.assertFalse(r["blocked"][0]["centerInside"])
        self.assertEqual(r["blocked"][0]["gapMM"],.0254)
        q["parts"][1]["x"]-=10
        self.assertFalse(check(q)["blocked"])
        q["bodies"]=[]
        self.assertEqual(check(q)["unknown"],["T"])
        q["parts"].pop()
        with self.assertRaisesRegex(ValueError,"ASSEMBLY_COMPONENT_SET"):
            check(q)

    def test_corner_crossing_geometry_is_not_a_straight_margin(self):
        screen=self.cam["machining"]["castellation_screen"]
        raw=dict(land="P.1",kind="plated-edge-contact",diameterMM=.6,nominalAnnulusMM=.3,
                 ringCoverage=[1,1],portMil=[50,50],net="N",retained=.7,xMil=32,yMil=32)
        c=screen([raw],[0,0,800,800],100)["contacts"][0]
        self.assertEqual(c["flags"],["CURVE_OR_CORNER"])
        self.assertIsNone(c["endMarginMM"])
        self.assertTrue(c["arc"]["entirelyOnArc"])
        self.assertAlmostEqual(c["arc"]["radiusMM"],2.54)
        self.assertGreater(c["arc"]["toTangentMM"],0)
        c=screen([dict(raw,xMil=1,yMil=98)],[0,0,800,800],100)["contacts"][0]
        self.assertFalse(c["arc"]["entirelyOnArc"])
        self.assertIsNone(c["arc"]["crossingMM"])

    def test_motion_is_exclusive_to_the_one_declared_noncontrol_placement(self):
        def check():
            return self.cam["validate"](self.input,self.rules,self.group,trial=motion)
        motion=dict(ref="J1",before=[20,40],after=[30,40],maxMM=.3)
        self.group["components"][0]["x"]=30
        self.group["components"][0]["pads"][0]["x"]=30
        self.group["lines"][0][2]=30
        with self.assertRaisesRegex(ValueError,"LOCK_CHANGED"):
            check()
        self.group.update(tag="congestion/B/6",congestion=dict(base="B"))
        with self.assertRaisesRegex(ValueError,"LOCK_CHANGED"):
            check()
        self.group.update(tag="C",congestion=dict(base="C"))
        self.assertTrue(check()["eligible"])
        motion["maxMM"]=.2
        with self.assertRaisesRegex(ValueError,"MECHANICAL_TRIAL_MOVED"):
            check()
        motion["maxMM"]=.3
        self.group["components"][1]["x"]=101
        with self.assertRaisesRegex(ValueError,"LOCK_CHANGED"):
            check()

    def test_compat_archive_boundaries_and_orphan_check(self):
        c=runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/bench-compat.py"))
        archive=b'["DOCTYPE","FOOTPRINT"]\r\n["PAD","a"]\r\n\r\n["DOCTYPE","PCB"]\r\n["END"]'
        out=c["splice"](archive,{}, {1:[["PAD","b"]]})
        self.assertEqual(out,archive.replace(b'["PAD","a"]',b'["PAD","b"]\r\n["PAD","a"]'))
        with self.assertRaisesRegex(ValueError,"DOCUMENT_BOUNDARY"):
            c["splice"](archive,{2:["DOCTYPE","MODEL"]},{})
        key="Standardization Check"
        source=[["COMPONENT","p",0,0,0,0,0,{"Unique ID":"u",key:"false","name":"keep"}]]
        for name,val in [("Device","d"),("Footprint","f")]:
            source.append(["ATTR","a",0,"p",0,0,0,name,val])
        sheet=[["ATTR","a","s","Unique ID","u"]]
        lib={"devices":{"d":{"attributes":{}}}}
        sch={"props":{"Device":"d","Footprint":"f"},"pinInfoMap":{"1":{"net":"P"}}}
        net={**sch,"props":{**sch["props"],key:"false"}}
        def edit():
            return c["remove_orphan_flag"](source,sheet,lib,sch,net,dict(id="p",uniqueId="u",designator="Z"),[])
        self.assertEqual(edit()[0][7],{"Unique ID":"u","name":"keep"})
        self.assertEqual(source[0][7][key],"false")
        lib["devices"]["d"]["attributes"][key]="false"
        with self.assertRaisesRegex(ValueError,"ORPHAN"):
            edit()
        lib["devices"]["d"]["attributes"].clear()
        source[0][7][key]="true"
        with self.assertRaisesRegex(ValueError,"ORPHAN"):
            edit()

    def test_minimal_bore_hypothesis_excludes_annuli_nets_and_out_of_budget(self):
        c=runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/bench-compat.py"))
        p=["PAD","p",0,"",12,"1",100,20,0,["ROUND",20,20],["ELLIPSE",20,20]]
        h=dict(ref="D",number="1",plated=True,xMil=100,yMil=20,crossesOutline=False,gapMM=.254,diameterMM=.508)
        g=dict(mechanicalHoles=[h],edgeRulesMM={"through":.28,"hole":.25},bounds=[0,0,200,200],
               radius=0,holesWithoutAnnulus=["D.1"])
        def trial(limit=.06):
            return c["suggest_shift"]([[],p],0,g,dict(ref="D",maxMM=limit),[])[1]
        self.assertEqual(trial()[6:8],[100,22])
        self.assertEqual(p[6:8],[100,20])
        with self.assertRaisesRegex(ValueError,"SHIFT_LIMIT"):
            trial(.05)
        p[3]="G"
        with self.assertRaisesRegex(ValueError,"BORE_NOT_UNIQUE"):
            trial()
        p[3]=""
        g["holesWithoutAnnulus"]=[]
        with self.assertRaisesRegex(ValueError,"NOT_BARE"):
            trial()

    def test_castellation_screen_never_waives_a_strict_error(self):
        screen=self.cam["machining"]["castellation_screen"]
        raw=dict(land="A.1",kind="plated-edge-contact",diameterMM=.6,nominalAnnulusMM=.3,
                 ringCoverage=[1,1],portMil=[50,100],net="X",retained=.7,xMil=5,yMil=200)
        def check(*contacts):
            return screen(list(contacts),[0,0,800,800],60)
        r=check(raw,dict(raw,yMil=45,land="B.1"))
        self.assertEqual(r["measuredWithoutFlags"],1)
        self.assertIn("CURVE_OR_CORNER",r["contacts"][1]["flags"])
        self.assertEqual(r["strictWaivers"],0)
        self.assertFalse(r["manufacturingReady"])
        r=check(raw,dict(raw,yMil=235,diameterMM=.4,ringCoverage=[0,1]))
        self.assertIn("HOLE_SPACING",r["contacts"][0]["flags"])
        self.assertIn("BORE_DIAMETER",r["contacts"][1]["flags"])
        self.assertIn("TWO_FACE_RING_UNPROVEN",r["contacts"][1]["flags"])
        self.assertIn("END_MARGIN",check(dict(raw,yMil=80))["contacts"][0]["flags"])

    def test_opposite_face_projection_needs_a_real_closed_contour(self):
        m=self.cam["machining"]
        model=[["LAYER",90,"COMPONENT_SHAPE"],["POLY","p",0,0,90,1,[0,0,"L",20,0,20,20,0,20,0,0]]]
        contour=m["body_polygon"](model,lambda x,y:(x+100,y))
        p=dict(ref="H",layer=2,pads=[dict(number="2",net="X",x=105,y=9,layer=12,hole=3)])
        body=dict(ref="J",side=1,polygon=contour)
        projected=m["pin_projection"]([p],[body])
        self.assertTrue(projected[0]["projectionOnly"])
        self.assertAlmostEqual(projected[0]["edgeDistanceMM"],.127)
        self.assertFalse(m["pin_projection"]([p],[dict(body,side=2)]))
        model[-1][-1][-1]=1
        self.assertIsNone(m["body_polygon"](model,lambda x,y:(x,y)))

    def test_edge_table_distinguishes_pad_and_hole(self):
        read=self.cam["machining"]["edge_rules"]
        rule=dict(unit="mil",isSetDefault=True,row=["TH Pad","Board Outline","Hole"],
                  column=["TH Pad","Board Outline"],tables={"1":{"content":[[4],[12,0],[4,7]]}})
        d={"config":{"Spacing":{"Safe Spacing":{"a":rule}}}}
        self.assertEqual(read(d),dict(through=.3048,hole=.1778))
        d["config"]["Spacing"]["Safe Spacing"]["other"]=rule
        self.assertIsNone(read(d))

    def test_alias_requires_same_source_device_id_and_exact_pad_nets(self):
        from io import BytesIO
        align=self.cam["exchange"]["align_refs"]
        lines=[["DOCTYPE","PCB"],["CANVAS",0,0],["LAYER_PHYS",1],["LAYER_PHYS",2],
               ["COMPONENT","u",0,1,11,12,0,{"Unique ID":"one"}],
               ["ATTR","a",0,"u",3,0,0,"Designator","old"],
               ["ATTR","b",0,"u",3,0,0,"Footprint","land"],
               ["ATTR","c",0,"u",3,0,0,"Device","device"],
               ["PAD_NET","u","1","NET","p"]]
        raw=b"\r\n".join(json.dumps(v).encode()for v in lines)
        data={"canAlign":True,"documentUuid":"D","aliases":[{
            "uniqueId":"one","id":"u","from":"old","to":"R7","footprint":"land","pins":[["1","NET"]]}]}
        with ZipFile(BytesIO(),"w") as z:
            z.writestr("SHEET/s/1.esch","\n".join(json.dumps(["ATTR","n","sch",k,v]) for k,v in
                [("Designator","R7"),("Unique ID","one"),("Device","device")]))
            run=lambda a:align(raw,dict(pcb="D",schematic="s"),z,a)
            self.assertEqual(run(data),raw.replace(b'"old"',b'"R7"'))
            for patch in [dict(to="R2"),dict(uniqueId="two"),dict(footprint="wrong"),dict(pins=[["1","other"]])]:
                with self.assertRaises(ValueError):
                    run(dict(data,aliases=[dict(data["aliases"][0],**patch)]))

    def test_reroute_exclusively_filters_selected_pcb(self):
        from io import BytesIO
        e = self.cam["exchange"]
        raw = BytesIO()
        prefix = b'["DOCTYPE","FOOTPRINT"]\r\n["VIA","keep",1]\r\n'
        lines = [b'["DOCTYPE","PCB"]', b'["CANVAS",0,0]', b'["LAYER_PHYS",1]', b'["LAYER_PHYS",2]',
                 b'["PAD","p",0,"G",12]', b'["POLY","e",0,"",11]', b'["STRING","s",0,2]']
        keep = prefix+b"\r\n".join(lines)+b"\r\n"
        route = (b'["CONNECT","t",["l","p"]]\n["TEARDROP","t","G",1,[1,2]]\n'
                 b'["LINE","l",0,"G",1,0,0,1,1,10]\n["POURED","a","z"]\n'
                 b'["POUR","z",0,"G",2]\n["RULE_SELECTOR",["POUR","z"]]\n')
        with ZipFile(raw,"w") as z:
            z.writestr("project.json",json.dumps(dict(boards={"one":{"pcb":"1"},"renamed":{"pcb":"2"}})))
            for target in ("1","2"):
                z.writestr("PCB/"+target+".epcb",keep+route)
        with self.assertRaisesRegex(ValueError,"BOARD_NAME_REQUIRED"):
            e["prepare"](raw.getvalue(),None,self.cam["archive"])
        buf, summary = e["prepare"](raw.getvalue(),"renamed",self.cam["archive"])
        self.assertEqual(summary["preservedCopperText"],["s"])
        self.assertEqual(summary["removed"]["CONNECT"],1)
        with ZipFile(BytesIO(buf)) as z:
            self.assertEqual(z.getinfo("PCB/2.epcb").date_time,(1980,1,1,0,0,0))
            self.assertEqual(z.read("PCB/1.epcb"),keep+route)
            self.assertEqual(z.read("PCB/2.epcb"),keep)
        for extra, reason in [(b'["VIA","x",1]',"PROTECTED_COPPER"),
                              (b'["CONNECT","other",["l"]]',"UNPAIRED_TEARDROP"),
                              (b'["POURED","other","unknown"]',"ORPHANED_POUR"),
                              (b'["NEW_COPPER","unknown"]',"UNKNOWN_PCB_RECORD")]:
            with self.subTest(reason=reason), self.assertRaisesRegex(ValueError,reason):
                e["remove_routes"](keep+route+extra)
        with self.assertRaisesRegex(ValueError,"UNBOUND_TEARDROP"):
            e["remove_routes"](keep+route.replace(b'["l","p"]',b'["p"]'))

    def test_unnetted_compound_lands_require_a_shared_fabrication_island(self):
        from shapely import Point, box
        ring=Point(1,1)
        plated=[(ring,ring.buffer(.08),.16)]
        films={1:box(.6,.6,1.4,1.4),2:box(.6,.6,1.4,1.4)}
        land=dict(net="",x=1/.0254,y=1/.0254,layer=12,width=8,height=8,hole=6,sourceNumber="1",number="1~1")
        piece=dict(land,number="1~2",x=1.23/.0254,layer=1,polygon=[[0,1],[1,0],[1,1]])
        part=dict(ref="X",pads=[land,piece])
        check=lambda:self.cam["islands"](films,plated,[part])["compoundLands"]
        self.assertEqual(check(),[["X.1~1","X.1~2"]])
        piece["sourceNumber"]="2"
        self.assertFalse(check())
        piece["sourceNumber"]="1"
        part["pads"].append(dict(piece,number="3",net="GND"))
        self.assertFalse(check())

    def test_short_arc_as_two_chords_requires_shared_midpoint(self):
        from gerbonara.graphic_objects import Line
        from gerbonara.apertures import CircleAperture
        from gerbonara.utils import MM
        aperture=CircleAperture(.254,unit=MM)
        def strokes(gap):
            return {1:[Line(0,0,1.27,.00554,aperture,unit=MM),
                       Line(1.27+gap,.00554,2.54,0,aperture,unit=MM)]}
        lines=[]
        arc=[["G",1,0,0,100,0,10,-1]]
        self.cam["match_strokes"](lines,arc,strokes(0),0,0,False)
        self.assertEqual(len(lines),2)
        with self.assertRaisesRegex(ValueError,"FAB_SPLIT_ARC_MISMATCH"):
            self.cam["match_strokes"]([],arc,strokes(.001),0,0,False)

    def test_wrong_layer_and_gap_do_not_count_as_connected(self):
        self.assertTrue(self.check()["eligible"])
        self.group["lines"][0][1]=2
        self.assertEqual(self.check()["remaining"],1)
        self.assertFalse(self.check()["eligible"])
        self.group["lines"]=[["A",1,20,40,51,40,6],["A",1,65,40,100,40,6]]
        self.assertFalse(self.check()["eligible"])

    def test_lock_or_pad_tampering(self):
        self.group["components"][0]["x"]+=1
        with self.assertRaisesRegex(ValueError,"LOCK_CHANGED"):
            self.check()
        self.group["components"][0]["x"]-=1
        self.group["components"][0]["pads"][0]["net"]="B"
        with self.assertRaisesRegex(ValueError,"PAD_TRANSFORM"):
            self.check()

    def test_drill_in_pad_and_edge(self):
        self.group["vias"]=[["A",20,40,8,16],["A",1,40,8,16]]
        self.assertEqual({x[0] for x in self.check()["issues"]},{"VIA_CLEARANCE","EDGE"})

    def test_swept_arc_includes_both_caps_without_filling_the_bore(self):
        from gerbonara.graphic_objects import Arc
        from gerbonara.apertures import CircleAperture
        from gerbonara.utils import MM
        from shapely import Point
        a=Arc(1,0,0,1,-1,0,False,CircleAperture(.2,unit=MM),unit=MM)
        shape=dfm.object_shape(a)
        for x,y in [(1,-.08),(-.08,1),(.707,.707)]:
            self.assertTrue(shape.covers(Point(x,y)))
        self.assertFalse(shape.covers(Point(0,0)))
        self.assertFalse(shape.covers(Point(1,-.11)))

    def test_opposite_plane_requires_a_verified_drilled_bridge(self):
        for c in (self.parts[1],self.group["components"][1]):
            c["pads"][0]["layer"]=2
            c["layer"]=2
        self.group.update(lines=[],deferred=[{"id":"return-0","from":"J1.1","to":"J2.1","net":"A"}])
        def trial(cap):
            plan=dict(net="A",neck=6,gap=5,monitor=[],stitchLimit=cap)
            return self.cam["validate"](self.input,self.rules,self.group,plan)
        blocked=trial(0)
        self.assertEqual(blocked["remaining"],1)
        self.assertFalse(blocked["eligible"])
        joined=trial(1)
        self.assertTrue(joined["eligible"])
        self.assertEqual(len(joined["plane"]["stitches"]),1)
        self.assertEqual(joined["plane"]["returnPaths"]["return-0"]["transitions"],1)
        self.assertEqual(self.group["vias"],[])

    def test_divided_top_needs_two_stitches_and_witness_on_bottom(self):
        for c in (self.parts[0], self.group["components"][0]):
            c["pads"].append(dict(c["pads"][0],number="2",x=60,net="B",width=8,height=66))
        self.group.update(lines=[],deferred=[{"id":"return-0","from":"J1.1","to":"J2.1","net":"A"}])
        def trial(cap,gap=5):
            return self.cam["validate"](self.input,self.rules,self.group,dict(net="A",neck=6,gap=gap,monitor=[],stitchLimit=cap))
        with self.assertRaisesRegex(ValueError,"PLANE_UNDER_MINIMUM_RULE"):
            trial(2,4)
        self.assertFalse(trial(1)["eligible"])
        joined=trial(2)
        self.assertTrue(joined["eligible"],joined["issues"])
        self.assertEqual(len(joined["plane"]["stitches"]),2)
        self.assertEqual(joined["plane"]["returnPaths"]["return-0"]["transitions"],2)
        self.assertEqual(self.group["vias"],[])

    def test_internal_footprint_gap_is_never_silently_waived(self):
        for c in (self.parts[0],self.group["components"][0]):
            c["pads"].append(dict(c["pads"][0],number="2",y=54,net="B"))
        self.assertTrue(self.check()["internalGaps"])
        self.assertFalse(self.check()["eligible"])

    def test_islands_use_actual_copper_and_drill_layers(self):
        from shapely import box, Point
        split=box(0,0,1.5,2).union(box(2,0,3,2))
        films={1:split,2:box(0,0,3,2)}
        self.assertEqual(self.cam["islands"](films,[],self.parts)["opens"],["A"])
        holes=[(Point(x,.8),Point(x,.8).buffer(.1),.2) for x in (1,2.4)]
        self.assertEqual(self.cam["islands"](films,holes,self.parts)["opens"],[])
        self.parts[1]["pads"][0]["net"]="X"
        self.assertEqual(self.cam["islands"](films,holes,self.parts)["shorts"],[["A","X"]])


class FlexAndPassiveEvidence(unittest.TestCase):
    def setUp(self):
        root=Path(__file__).resolve().parents[1]/"scripts"
        self.compat=runpy.run_path(str(root/"bench-compat.py"))
        self.cam=runpy.run_path(str(root/"bench-cam.py"))

    def test_only_unique_line_to_arc_rounding_gap_is_closed(self):
        def segment(k,p):return ["POLY",k,0,"",11,1,p,0]
        records=[segment("a",[0,0,"L",10,0]),segment("b",[10.02,0,"CARC",90,5,5]),
                 segment("c",[5,5,"L",0,0])]
        changes=[]
        result=self.compat["close_rounding_gaps"](records,0,changes)
        self.assertEqual(result[0][6][-2:],[10.02,0])
        self.assertEqual(records[0][6][-2:],[10,0])
        self.assertLess(changes[0]["distanceMM"],.002)
        for more in [segment("d",[0,0,"L",7,8]),segment("d",[10.01,0,"L",7,8])]:
            with self.assertRaises(ValueError):
                self.compat["close_rounding_gaps"](records+[more],0,[])
        records[1][6][0]=10.1
        with self.assertRaisesRegex(ValueError,"NONUNIQUE"):
            self.compat["close_rounding_gaps"](records,0,[])

    def test_inset_keeps_inner_edge_and_needs_drc_and_support(self):
        records=[["POLY","side",0,"",11,1,[0,0,"L",0,120],0]]
        errors=[]
        for name,y in [("a",30),("b",60)]:
            records.append(["PAD",name,0,"V",1,"1",30,y,90,None,["RECT",10,60,0]])
            errors.append(dict(explanation=dict(errData=dict(obj1Type="Board Outline",obj2Type="SMD Pad",
                obj1="side",obj2=name,layerIds=[1]))))
        geo=dict(drc=[dict(name="Clearance Error",list=[dict(name="Board Outline to SMD Pad",list=errors)])],
                 flex=dict(regions=[dict(boundsMil=[0,0,70,120])]))
        edits=self.compat["flex_contacts"](records,0,geo,.08,[])
        self.assertEqual(len(edits),2)
        for r in edits.values():
            self.assertAlmostEqual(r[6]+r[10][2]/2,60,places=4)
            self.assertAlmostEqual((r[6]-r[10][2]/2)*.0254,.08,places=4)
        with self.assertRaisesRegex(ValueError,"UNSUPPORTED"):
            self.compat["flex_contacts"](records,0,{**geo,"flex":{"regions":[]}},.08,[])
        errors.pop()
        with self.assertRaisesRegex(ValueError,"CONTACT_SET"):
            self.compat["flex_contacts"](records,0,geo,.08,[])

    def test_unsupported_stiffeners_and_unwitnessed_removal_fail(self):
        region=["FPC_FILL","patch",0,59,"Polyimide",.25,[["R",3,6,50,70,0,0]],0]
        records={"FPC_FILL":[region],"LAYER":[["LAYER",59,"BOTTOM_STIFFENER"]]}
        check=self.cam["exchange"]["flex_regions"]
        self.assertEqual(check(records)[0]["boundsMil"],[3,-64,53,6])
        region[6][0][5]=45
        with self.assertRaisesRegex(ValueError,"STIFFENER"):
            check(records)

    def test_an_unmarked_or_conflicting_net_cannot_fill_an_empty_pin(self):
        flag=self.compat["flagged_pin"]
        sym=["COMPONENT","p","part",0,0,0,0,{},0]
        class Source:
            def read(self,k):
                return b'["HEAD",{"originX":0,"originY":0,"symbolType":2}]\n["PART","part"]\n["PIN","x",1,null,10,0]\n["PIN","y",1,null,-10,0]\n["ATTR","a","x","NUMBER","1"]'
        rows=[sym,["ATTR","a","p","Symbol","0123456789"]]
        with self.assertRaisesRegex(ValueError,"NOT_COINCIDENT"):
            flag(Source(),rows,sym,"1","V",set())
        with self.assertRaisesRegex(ValueError,"EXPLICIT_NC"):
            flag(Source(),rows+[["ATTR","b","px","NO_CONNECT","yes"]],sym,"1","V",set())


class NativeDrillInventory(unittest.TestCase):
    def test_via_table_is_a_subset_and_slots_are_counted_once(self):
        f=runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/bench-cam.py"))["drill_inventory"]
        via=(1,2,1,2,.3)
        rows={"Drill_PTH_Through.DRL":[via,(3,4,5,6,.7)],"Drill_PTH_Through_Via.DRL":[via],
              "Drill_NPTH_Through.DRL":[(2,3,2,3,.5)]}
        self.assertEqual(f(rows)["unique"],3)
        self.assertEqual(f(rows)["viaSubset"],1)
        for k,v in [("Drill_PTH_Through_Via.DRL",[(1,2,1,2,.5)]),
                    ("Drill_PTH_Through.DRL",[via,via]),("Drill_NPTH_Through.DRL",[(5,6,3,4,.7)])]:
            with self.assertRaisesRegex(ValueError,"NC_"):
                f({**rows,k:v})


class GroundReference(unittest.TestCase):
    def test_projection_does_not_credit_a_floating_or_split_net(self):
        from shapely import box
        cam=runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/bench-cam.py"))
        pieces={1:[box(0,0,.1,.1)],2:[box(0,0,1,2),box(1.05,0,3,2)]}
        opts=dict(net="G",lines=[["CLK",1,0,10,100,10,6]],skip="restricted_region")
        groups={(2,0):{"G"}}
        f=lambda keys:cam["copper_reference"](pieces,lambda k:k,groups,{"G":keys},opts)
        a=f({(2,0)})
        self.assertEqual(a["actual"]["uncoveredMM"],1.54)
        self.assertNotIn("preview",a)
        self.assertEqual(f({(2,0),(2,1)})["status"],"unresolved_reference")
        groups[(2,0)].add("CLK")
        self.assertEqual(f({(2,0)})["status"],"unresolved_reference")

    def test_unconnected_terminal_is_not_a_floating_island(self):
        from shapely import box
        cam=runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/bench-cam.py"))
        opts=dict(net="G",lines=[],skip="restricted_region",locate=True)
        pieces={1:[box(1,1,2,2),box(3,3,4,4)],2:[box(0,0,1,1)]}
        out=cam["copper_reference"](pieces,lambda k:k,{(1,0):{"G"}},{"G":{(1,0)}},opts,{(1,0),(1,1)})
        self.assertEqual(out["unboundIslands"],1)
        self.assertEqual(out["unnamedContacts"],1)

    def test_fill_preview_requires_same_face_contact(self):
        from shapely import box
        cam=runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/bench-cam.py"))
        opts=dict(net="G",lines=[["CLK",1,50,50,100,50,6]],gap=.3,neck=.25,holes=[],board=box(0,0,5,5))
        pieces={1:[box(1,1,1.5,1.5)],2:[]}
        out=cam["copper_reference"](pieces,lambda k:k,{(1,0):{"G"}},{"G":{(1,0)}},opts)
        self.assertFalse(out["productionApproved"])
        self.assertEqual(out["preview"]["coveredPercent"],0)
        self.assertGreaterEqual(out["discarded"],1)


class ControllerReturns(unittest.TestCase):
    def setUp(self):
        self.planes=runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/bench-planes.py"))
        self.pads={"J.2":dict(net="GND",x=25,y=50,layer=12),
                   "U.8":dict(net="GND",x=160,y=50,layer=1)}
        self.check=[["J.2","U.8"]]

    def test_drilled_annulus_and_segment_length(self):
        from shapely import Point,box,LineString
        ring=Point(25,50).buffer(10)
        ground=box(0,0,200,100).difference(ring)
        call=self.planes['board_returns']
        q=call([ground,ground],self.pads,[ring],self.check)[0]["path"]
        self.assertAlmostEqual(q["projectedMm"],135*.0254,places=4)
        self.assertEqual(q["transitions"],0)
        self.assertTrue(ground.covers(LineString(q["legs"][0]["points"])))
        self.assertGreater(q["allowanceMm"],10*.0254)
        self.assertIsNone(call([ground,ground],self.pads,[],self.check)[0]["path"])

    def test_wrong_net_or_unconnected_plane_requires_review(self):
        from shapely import Point,box
        ring=Point(25,50).buffer(10)
        ground=box(0,0,200,100).difference(ring).difference(box(70,-10,76,110))
        call=self.planes['board_returns']
        self.assertIsNone(call([ground,ground],self.pads,[ring],self.check)[0]["path"])
        self.pads["J.2"]["net"]="VDD"
        with self.assertRaisesRegex(ValueError,"GROUND_PAIR_INVALID"):
            call([ground,ground],self.pads,[ring],self.check)

    def test_only_a_wet_plated_wall_joins_top_and_bottom(self):
        from shapely import Point,box,LineString
        ring=Point(25,50).buffer(10)
        bridge=Point(120,50).buffer(6)
        top=box(94,12,193,88).difference(bridge)
        bottom=box(0,12,140,88).difference(ring).difference(bridge)
        call=self.planes['board_returns']
        self.assertIsNone(call([top,bottom],self.pads,[ring],self.check)[0]["path"])
        path=call([top,bottom],self.pads,[ring,bridge],self.check)[0]["path"]
        self.assertEqual(path["transitions"],1)
        self.assertEqual([t["layer"] for t in path["legs"]],[2,1])
        for leg,g in zip(path["legs"],(bottom,top)):
            self.assertTrue(g.buffer(.00001).covers(LineString(leg["points"])))
        self.assertLess(bridge.boundary.distance(Point(path["legs"][0]["points"][-1])),.0001)


class SignalLayerTests(unittest.TestCase):
    def test_contact_requires_real_annulus_and_trace_on_each_claimed_layer(self):
        from shapely import Point,box
        f=runpy.run_path(str(Path(__file__).resolve().parents[1]/"scripts/bench-cam.py"))["signal_contacts"]
        c=Point(0,0)
        hole=c.buffer(.3)
        land=c.buffer(.6).difference(hole)
        parts=[dict(ref='J9',pads=[dict(number='7',net='SCL',x=0,y=0,layer=12)])]
        line=['SCL',1,0,0,90,0,10]
        def check(lines,holes=None,top=land):
            return f(['SCL'],parts,lines,[(c,hole,0)] if holes is None else holes,{1:[top],2:[land]},
                     lambda q:'x',{'x':{'SCL'}},{'SCL':{'x'}})
        self.assertEqual(check([line])[0]['layers'],[1])
        bottom=['SCL',2,0,0,0,90,10]
        self.assertEqual(check([line,bottom])[0]['layers'],[1,2])
        with self.assertRaisesRegex(ValueError,'CONTACT_DRILL'):
            check([line],[])
        with self.assertRaisesRegex(ValueError,'CONTACT_UNRESOLVED'):
            check([['SCL',1,0,0,4,0,10]])
        with self.assertRaisesRegex(ValueError,'CONTACT_COPPER'):
            check([line],top=land.difference(box(.301,-.1,.5,.1)))


if __name__ == "__main__":
    unittest.main()
