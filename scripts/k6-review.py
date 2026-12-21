"""Read-only adapter for the optional local review package."""

from collections import Counter
from contextlib import redirect_stdout
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import zipfile

KIT = "d1bb44706160f7e2d3b8229c394cf1b9bba6ab7f5628644be8e66bc8b59df29a"


def require(value, message):
    if not value:
        raise ValueError(message)


def digest(blob):
    return hashlib.sha256(blob).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def load_kit(filename, temp):
    # Verify the actual bytes to be used, before executing ANY external code.
    path = Path(filename)
    require(path.is_file() and path.stat().st_size < 40 * 1024**2, "K5_KIT_REQUIRED")
    blob = path.read_bytes()
    require(digest(blob) == KIT, "K5_KIT_CHANGED")
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        z.extractall(temp)
    manifests = list(temp.glob("*/SHA256SUMS"))
    require(len(manifests) == 1, "K5_MANIFEST")
    top = manifests[0].parent
    for line in (top / "SHA256SUMS").read_text(encoding="utf-8").splitlines():
        sha, name = line.split("  ", 1)
        require(digest((top / name).read_bytes()) == sha, "K5_MANIFEST")
    sys.path.insert(0, str(top / "scripts/k45"))
    import engine
    from util import OUT
    from rules import RULES
    bank = read(OUT / "references.json")
    rules = read(OUT / "rules.json")
    require(engine.VERSION == "k5.1" and len(rules) == len(RULES) > 0
            and {r["id"] for r in rules} == set(RULES), "K5_RULES")
    require(len(bank) == len({p["id"] for p in bank}) == read(OUT / "selection.json")["kept"], "K5_BANK")
    return bank, rules


def native_case(spec, tmp):
    """Build a private K5 trial archive from the already verified native receipts."""
    import intake
    from util import serial
    from physical import trial

    root = Path(spec["root"])
    fresh = root / "reopened"
    v, plan = [read(root / (name + ".json")) for name in ("verification", "plan")]
    bind = spec["binding"]
    require(v["seal"] == bind["verification"] and v["sha256"] == bind["board"]
            and v["plan"] == plan["digest"] == bind["design"] and v["films"]["hashes"] == bind["films"]
            and v["status"] == "verified" and v["manufacturingReady"] is False
            and all(v[n] == 0 for n in ("opens", "shorts", "strictErrors", "remaining", "unresolved")),
            "K5_DESIGN_BINDING")
    drc = (fresh / "drc.json").read_bytes()
    rules = json.loads(drc)
    parts = {c["designator"]: c for c in read(fresh / "pcb-document.json")["components"]}
    nets = intake.sheet(read(fresh / "schematic-net.json"))
    require(nets == intake.sheet(read(fresh / "pcb-net.json"))
            == {pin: net for net, pins in plan["nodes"].items() for pin in pins}, "K5_PIN_BINDING")
    plus, minus = spec["bypass"]
    path = next(t for t in v["paths"] if [t["from"], t["to"]] == plus)
    back = next(t["path"] for t in v["reference"]["returnPaths"]
                if [t["end"], t["start"]] == minus)
    require(nets[plus[0]] == nets[plus[1]] == path["net"]
            and nets[minus[0]] == nets[minus[1]] == back["net"] == "GND", "K5_BYPASS")
    target = dict(path=path, back=back, bypass=v["functional"]["bypass"]["lengthMm"],
                  total=v["lengthMm"], vias=v["vias"], reference=v["reference"]["actual"],
                  feed=v["functional"].get("feed"), functional=v["functional"])
    route = read(fresh / "routing.json")
    require(route["ruleConfiguration"] == rules["beforeRules"], "K5_RULE_BINDING")
    item = dict(nameKey="K6-" + v["sha256"][:16], sha=v["sha256"], parts=parts,
                proof={"drc.json": digest(drc)}, netlist=nets, ruleDigest=intake.digest(rules["beforeRules"]),
                films=v["films"], objects=route["objects"], targetData=target, baseline="empty_verified",
                closed=True, matched=True, sessionReleased=True, sourceIntact=True,
                trials=len(v["trials"]), manufacturingReady=False)
    cam = (fresh / "fabrication.zip").read_bytes()
    filename = tmp / "trial.zip"
    with zipfile.ZipFile(filename, "x") as z:
        z.writestr("case.json", serial(item))
        z.writestr("drc.json", drc)
        z.writestr("reopened.zip", cam)
        z.write(Path(v["fab"]) / "fabrication.zip", "original.zip")
        z.write(root / "delivery/trial.eprj2", "trial.eprj2")
    proof = trial(filename)
    require(proof["source"] == bind["board"] and proof["pins"] == len(nets)
            and proof["viaMatches"] == v["vias"], "K5_PROOF")
    return item, proof, cam, plan


def measure(case, cam, plan, tmp):
    """Translate physical.recover's probe-aligned board to the K3 measurement fields."""
    import physical
    import film
    from routes import sample, pin, rounded, trace_length
    from copper import Copper
    from loops import solve, accepted

    b, _ = physical.recover(case, cam)
    parts = {p["ref"]: p for p in plan["parts"]}
    for c in b.parts.values():
        model = parts[c.ref]
        c.value, c.package = model.get("label", ""), model["package"]
        c.page = "page-1"  # closed single-page busBoard, both native pin maps agreed
        for p in c.pads:
            p.schematic = case["netlist"][p.ref + "." + p.pin]
            if model.get("functions"):
                p.function = model["functions"][int(p.pin) - 1]
    path = tmp / "board1-gerber.zip"
    path.write_bytes(cam)
    row = dict(id=case["nameKey"], gerber=str(path), gerber_sha=digest(cam), source_sha=case["sha"])
    prior = film.CACHE
    film.CACHE = tmp / "film"
    try:
        film.prepare([row])
        cu = Copper(row, b)
    finally:
        film.CACHE = prior
    origins = [dict(id=c.id, ref=c.ref, model=c.model, value=c.value, package=c.package,
                    xy=rounded(c.xy), angle=c.angle, side=c.side, pose=c.pose, page=c.page)
               for c in b.parts.values()]
    pads, edges = [], []
    for p in b.pads:
        pad = dict(pin(p), hole=p.hole, island=p.root, unmixed=p.root >= 0 and p.root not in cu.mixed)
        if p.exact and cu.outline is not None:
            gap = p.film.distance(cu.outline.boundary) if cu.outline.covers(p.film) else 0
            edges.append((gap, p.ref + "." + p.pin))
        pads.append(pad)
    nearest, edge = min(edges) if edges else (None, "")
    counts = Counter(p.net for p in b.pads if p.net)
    nets = []
    for name, count in sorted(counts.items()):
        traces = [t for t in b.traces if t[0] == name]
        nets.append(dict(name=name, pins=count, segments=len(traces),
                         mm=round(sum(trace_length(t) for t in traces), 6),
                         viaCount=sum(n == name for n, *_ in b.vias),
                         layers=sorted({t[1] for t in traces}), widths=sorted({t[5] for t in traces}),
                         verdict=cu.label(name)))
    summary = dict(key=case["nameKey"], project=case["nameKey"], editor="pro", cohort="local",
                   components=len(origins), parsed=len(pads), poseHits=sum(c.pose for c in b.parts.values()),
                   matchedPage=len(origins), unresolvedRef=0, layers=b.layer_order, named=sum(counts.values()),
                   labelCount=sum(bool(p.schematic) for p in b.pads),
                   labelMatch=sum(bool(p.schematic) and p.net == p.schematic for p in b.pads),
                   linkCount=len(b.netpins), bottom=sum(p.side == "B" for p in b.parts.values()),
                   sourceHash=case["sha"], camHash=digest(cam), viaCount=len(b.vias), nearestEdge=nearest,
                   edgePad=edge, check=True, note="", skip=dict(b.skip), **cu.summary())
    pairs, direct = sample(b, cu, True)
    data = dict(summary=summary, parts=origins, pads=pads, nets=nets, pairs=pairs, direct=direct,
                vias=[(*v, v[-1] in cu.vias) for v in b.vias])
    signals = accepted(data, raw=True)
    loops = solve(row, summary["key"], signals, b, cu) if signals else []
    for i, loop in enumerate(loops, 1):
        loop.update(id="S%03d" % i, kind="signal", drc=0, layers=2)
    # K5 requires two unambiguous pad faces. Never substitute the face of
    # the connector body for the layer at which a plated hole was contacted.
    from routes import power, ground
    unresolved = {n for n, count in counts.items() if count == 2 and not power(n) and not ground(n)}
    unknown = sorted(unresolved - {t["net"] for t in loops})
    return data, loops, unknown


def evaluate_board(spec, bank):
    from compare import display
    from engine import evaluate, similar
    from bank import normalized
    with tempfile.TemporaryDirectory() as tmp:
        item, proof, cam, plan = native_case(spec, Path(tmp))
        data, loops, unknown = measure(item, cam, plan, Path(tmp))
    by_id = {p["id"]: p for p in data["parts"]}
    back = proof["returnPath"]
    index = {p["ref"] + "." + p["pin"]: p for p in data["pads"]}
    plus, minus = spec["bypass"]
    labels = [*plus, *minus]
    pins = [index[n] for n in labels]
    require(pins[0]["comp"] == pins[3]["comp"] and pins[1]["comp"] == pins[2]["comp"],
            "K5_LOOP_BINDING")
    # K5's board evaluator expects IC -> cap -> cap ground -> IC ground,
    # whereas the archived trial measures cap -> IC. Use the K5 pair
    # walk for the board-level evaluator and retain both separate witnesses.
    pair = next((p for p in data["pairs"] if p["ic"]["ref"] == pins[1]["ref"]
                 and p["ic"]["pin"] == pins[1]["pin"] and p["cap"] == pins[0]["ref"]
                 and p["supplyPad"]["pin"] == pins[0]["pin"]
                 and p["returnPad"]["pin"] == pins[3]["pin"] and p["icGround"]["pin"] == pins[2]["pin"]), None)
    if pair and pair.get("forward") and pair["forward"]["covered"] and pair["forward"]["shadow"] is not None:
        pp = [pins[i] for i in (1, 0, 3, 2)]
        loops.insert(0, dict(id="C001", kind="bypass", board=item["nameKey"], source=item["sha"],
                    cam=digest(cam), net=pair["rail"], pins=pp, forward=pair["forward"], back=back,
                    drc=0, layers=2, ref=[by_id[x["comp"]] for x in pp[:2]]))
    else:
        unknown.append("bypass")
    result = evaluate(data, dict(method="native", source=item["sha"], count=0), loops)
    result["loops"] = [dict(case=normalized(t), neighbors=similar(normalized(t), bank),
                            pins=t["pins"], forward=t["forward"], back=t["back"]) for t in loops]
    result["unresolvedWindows"] = unknown
    result["witness"] = display(item, proof)
    result["binding"] = spec["binding"]
    return result


def comparison(boards):
    from engine import recommend
    if len(boards) < 2:
        return dict(decision="abstain", why=["no_candidate"], approved=False)
    a, b = [r["witness"] for r in boards]
    if a["digest"] == b["digest"] or a["cam"] == b["cam"]:
        return dict(decision="abstain", why=["duplicate"], approved=False)
    decision = recommend(a["scalars"], b["scalars"])
    if decision["decision"] not in ("reject", "abstain"):
        if any(r["gate"] != "manual" for r in boards):
            decision.update(decision="abstain", why=["incomplete_evidence"])
        elif any(x["unmatched"] or x["editorVisits"] > x["editorHoles"] for x in [a, b]):
            decision.update(decision="review", why=["repeated_or_unmatched_transition"])
    return decision


def replay_development(bank, rules):
    """Exercise the frozen measurements and case lookup, D only."""
    from collections import defaultdict
    from types import SimpleNamespace
    from review import run
    from util import OUT
    expected = read(OUT / "development.json")
    seen, neighbors = {}, 0
    counts = defaultdict(Counter)
    for historical in expected:
        key = historical["key"]
        result = run(SimpleNamespace(mode="board", id=key, full=True, group="D"))
        require(not result["approved"] and all(result[k] == v for k, v in historical.items()),
                "K5_DEVELOPMENT_DRIFT")
        for row in result["findings"]:
            counts[row["rule"]][row["status"]] += 1
        for local in result["loops"]:
            case = local["case"]
            require(case["id"] not in seen and case["board"] == key, "K5_DUPLICATE_LOOP")
            seen[case["id"]] = case
            projects = {key[:4]}
            for entry in local["neighbors"]:
                ref = bank[entry["case"]]
                require(not entry["approved"] and ref["board"][:4] not in projects
                        and ref["kind"] == case["kind"], "K5_NEIGHBOR")
                projects.add(ref["board"][:4])
                neighbors += 1
    require(seen == bank and counts == {r["id"]: r["stats"] for r in rules}, "K5_CASE_DRIFT")
    return dict(boards=len(expected), rules=len(counts), loops=len(seen), neighbors=neighbors,
                measurements=sum(sum(v.values()) for v in counts.values()))


def process(request, temp):
    bank, rules = load_kit(request["kit"], temp)
    catalog = {r["id"]: r for r in bank}
    reply = dict(kit=KIT, engine="k5.1", approved=False, automaticAdoption=False, manufacturingReady=False,
                 rules=[{k: v for k, v in r.items() if k != "evidence"} for r in rules],
                 bank=dict(size=len(bank), kind=Counter(r["kind"] for r in bank),
                           projects=len({r["board"][:4] for r in bank}),
                           layers=Counter(r["layers"] for r in bank),
                           zeroDrc=sum(r["drc"] == 0 for r in bank)))
    if request["mode"] == "replay":
        from compare import compare
        from intake import PAIRS
        from util import OUT
        expected = read(OUT / "trials.json")
        ids = {e["id"] for e in expected}
        results = [compare(*t) for t in PAIRS if t[0] in ids]
        require(len(ids) == len(expected) > 0 and results == expected, "K5_REPLAY_DRIFT")
        return dict(reply, records=results, regression=replay_development(catalog, rules))
    specs = request["boards"]
    require(request["mode"] == "review" and 1 <= len(specs) <= 2, "K5_INPUT")
    for k in ("design", "source"):
        require(len({x["binding"][k] for x in specs}) == 1, "K5_MISMATCH")
    boards = [evaluate_board(s, bank) for s in specs]
    refs = {n["case"] for b in boards for t in b["loops"] for n in t["neighbors"]}
    return dict(reply, boards=boards, comparison=comparison(boards),
                references={k: catalog[k] for k in sorted(refs)})


def main():
    with tempfile.TemporaryDirectory(prefix="diy-k6-") as folder, redirect_stdout(sys.stderr):
        response = process(json.load(sys.stdin), Path(folder))
    print(json.dumps(response, allow_nan=False, ensure_ascii=False))


if __name__ == "__main__":
    main()
