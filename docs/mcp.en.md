# CopperBrief · MCP

## MCP call examples

For a custom MCP client, launch `/bin/sh ./scripts/launch-mcp.sh` from the plugin directory and forward `PATH`, `TMPDIR` and any configured path overrides as specified in the manifest. On **one initialized stdio connection**, use `tools/list` to discover the running server’s tools and input definitions. Each JSON block below is the `params` object for one `tools/call` request. Read the result from `structuredContent`. From a built source checkout, `node dist/cli.mjs doctor` also runs a standalone connection check. [Launch configuration](../.mcp.json)

**1. Open an inspection copy.** Replace the path with an existing project file. Use the returned identifiers once `status="ok"` and `inspectionCopy=true`.

```json
{
  "name": "jlc_eda_open_project",
  "arguments": { "path": "/absolute/path/to/rc/work.eprj2" }
}
```

**2. Compare pin and pad assignments.** Replace `SESSION_FROM_OPEN` with the returned `sessionId` and `PROJECT_FROM_OPEN` with `project.uuid`. Select the intended board by name in `boards`. Use that board’s `pcbDocumentUuid` and a page from its `schematicPageUuids`. Use `documents` to look up the page UUID by name.

```json
{
  "name": "jlc_eda_read_connectivity",
  "arguments": {
    "sessionId": "SESSION_FROM_OPEN",
    "expectedProjectUuid": "PROJECT_FROM_OPEN",
    "schematicPageUuid": "PAGE_FROM_BOARD",
    "pcbDocumentUuid": "PCB_FROM_BOARD"
  }
}
```

Find `designator="C1"` in `netlist.components` and read `number` and `net` in its `pins`. The following values came from a read-only run of the RC example on EDA Pro 4.1.105.

```text
netlist.counts       {"components":8,"pins":13,"namedNets":3}
C1                   1 → OUT    2 → GND
comparison.status    matched
```

`matched` means schematic pins and PCB pads agree on their net assignments. Use `jlc_eda_check_pcb` on a bound working copy to check physical copper and strict DRC.

**3. Close this inspection session.** Use the same `sessionId` returned by open, including when a later read fails. Keep the MCP connection open across these calls. A one-shot CLI invocation cleans up its inspection sessions when it exits.

```json
{
  "name": "jlc_eda_close_session",
  "arguments": { "sessionId": "SESSION_FROM_OPEN" }
}
```

<details>
<summary><strong>Another direct call · Export a saved design</strong></summary>

Set `sourcePath` to the completed `.eprj2` file and choose a new, empty `outputDirectory`. This call writes the local delivery files.

```json
{
  "name": "jlc_eda_export_manufacturing",
  "arguments": {
    "sourcePath": "/absolute/path/to/rc-100nf/work.eprj2",
    "outputDirectory": "/absolute/path/to/rc-fab",
    "requestId": "rc-fab-01",
    "phase": "generate"
  }
}
```

The result contains `reportPath` and `manifestPath` for the manufacturing report and file inventory. `deliveryGenerated` indicates that file generation and file checks succeeded. `manufacturingReady` reports manufacturing qualification separately. To verify an existing complete capture, retain the original arguments and `requestId` and switch to `phase="verify"`.

</details>

## Tool directory

These are **all 37 MCP tools**. Project reads use the session and project IDs returned by the running service. Work-copy tools also use `workDirectory` and the related sheet, schematic and PCB IDs for the same board. `circuit` is the structured input assembled from actual parts, pins and connections. When a `requestId` is required, reuse it to verify that same operation. Use `tools/list` for the running server’s full required fields and enumerations. [JSON Schema](https://github.com/aning0922/copperbrief/blob/v0.12.0-alpha.1/tests/fixtures/public-tools.json)

### Environment and project inspection (9)

- `jlc_eda_read_board_snapshot` Read a one-board, one-page project by absolute path and report geometry, assignments, rules and gaps. The inspection copy is closed automatically.
- `jlc_eda_preview_placement` Compare offline candidate poses from a local snapshot with explicit mechanical constraints in mm. Optional solver, no board writes.
- `jlc_eda_doctor` — Pass `{}` to read the plugin version, tool count and editor connection. Start with `pluginVersion`, `publicToolCount` and `editorConnected`.
- `jlc_eda_sessions` — Pass `{}` to list official CLI sessions. Identify the intended window by `path`, `headless` and `openedByThisService`.
- `jlc_eda_open_project` — Pass the absolute project file `path`. This opens an inspection copy and returns `sessionId`, `project.uuid`, `boards` and `documents`.
- `jlc_eda_inspect_project` — Pass the selected `sessionId` to list boards and documents. Add `expectedProjectUuid` when known to verify the session still points to that project.
- `jlc_eda_read_document` — Pass `documentUuid` and `kind` (`schematic` or `pcb`). Request `includePins=true` for pin numbers or `includeGeometry=true` for geometry. Check `truncated` before treating the result as complete and adjust `limit` if needed.
- `jlc_eda_read_connectivity` — Pass `schematicPageUuid` for the logical netlist. Add the same board’s `pcbDocumentUuid` to get `comparison.status` and differences between pin and pad assignments.
- `jlc_eda_close_session` — Pass the inspection copy’s `sessionId` to release the read session owned by the server. Check `sessionNoLongerAlive` after the default close operation.

### Devices and library models (3)

- `jlc_eda_search_devices` — Search with either `query` (at least three characters) or `properties`. Use `limit` and `page` to page through `devices` and take the candidate’s `uuid` and `libraryUuid`.
- `jlc_eda_read_device` — Pass the candidate’s `uuid` as `deviceUuid` together with `libraryUuid`. Read its parameters, part numbers and associated symbol and footprint identities.
- `jlc_eda_read_library_model` — Pass `modelUuid`, `libraryUuid` and `kind` (`symbol` or `footprint`). Use `view="geometry"` for pins or pads and `view="source"` for native model provenance.

### Working copies and schematics (8)

- `jlc_eda_create_work_project` — Supply `blankTemplatePath`, a new `outputDirectory` and `requestId` to create a writable copy from a verified empty template. The alternative `projectImport` input returns a separate import result for an official exchange file.
- `jlc_eda_derive_work_project` — Supply `sourcePath`, `circuit`, a new output directory and a request ID to derive a working copy from a schematic. For a synchronized, unrouted PCB, set `sourcePcbState="synchronized_unrouted"` and supply the matching `sourceCheckpointPath`.
- `jlc_eda_resume_work_project` — For a saved layout checkpoint, supply `sourceWorkDirectory`, a new `outputDirectory`, `requestId` and the original `circuit`. The result identifies the new copy’s session, documents and preserved actions.
- `jlc_eda_draw_schematic` — Supply the working copy, `circuit` and drawing `requestId`. Use `phase="place"` to place parts and read their pins, then `complete` with the same ID to wire them. Use `tidy` to arrange recorded annotations.
- `jlc_eda_verify_schematic` — Pass the expected `circuit` and sheet identity. Supply `schematicPageUuids` for a combined check. Read `comparison` for differences in components, pin assignments and explicit no-connects.
- `jlc_eda_preview_schematic` — Pass the target sheet and `workDirectory`. Choose `format="png"` or `"svg"` and read the local preview `path`.
- `jlc_eda_save_work_project` — Request a save on the bound working copy. Include `schematicUuid` and `pcbDocumentUuid` to save both documents, then use the appropriate reopen tool to verify persistence.
- `jlc_eda_reopen_work_project` — Use the original `workDirectory`, sheet identity and `circuit` to recheck a single-sheet schematic from disk. Inspect `persistenceVerified`.

### PCB synchronization, placement and routing (9)

- `jlc_eda_sync_pcb` — Pass the related document IDs, `workDirectory`, `circuit` and `requestId`. The default review workflow starts with `apply`. Review the import in the specified PCB window, then use `verify` with the same request.
- `jlc_eda_verify_pcb` — Pass `circuit` and its schematic and PCB IDs. Check synchronization against component identities, footprint models and pad assignments.
- `jlc_eda_preview_pcb` — Pass the bound PCB identifiers and `workDirectory` to capture the current native board view. The result includes `path` and `mimeType`.
- `jlc_eda_reopen_pcb` — Pass the work-copy parameters and `circuit` to recheck both documents and placement in a fresh disk context. Read `persistenceVerified`.
- `jlc_eda_read_pcb_routing` — Pass a bound working copy’s `workDirectory` and its related document IDs to inspect the outline, existing trace segments, vias and rules.
- `jlc_eda_layout_pcb` — Supply the outline, mounting holes and positions in `layout`. Run `plan → apply → verify`. The `strategy` choices are `manual`, `auto_candidate` and `adjust`.
- `jlc_eda_configure_pcb_rules` — Pass `rules` with clearance, track-width and via constraints in millimetres. Use `apply` followed by `verify` to read back the working board’s rules.
- `jlc_eda_route_pcb` — Use `phase="critical"` with `critical` for one path, `phase="batch"` with `batch` for multiple connections, or `plane` for a solid pour. Check the resulting copper using `verify` or `verify_plane` as appropriate.

Use `node dist/cli.mjs prepare-transfer request.json` to prepare parameters locally. Supply absolute paths in `sourcePath`, `snapshotPath`, `reportPath`, `constraintsPath`, plus the selected `candidateFingerprint`. The first call returns a layout. Apply and verify it on an isolated copy with `layout_pcb`. Add a `placed` object with `readbackPath` pointing to its full verification receipt, the copy's `projectUuid` and PCB `documentUuid`. Set `JLCEDA_PLACEMENT_ENGINE` and run again to recalculate the batch from measured pads. This command does not edit the board. Verify target identity and preserve the active rule matrix before applying the batch.

Use `batch.splitSameNet=true` and `batch.viasFirst=true` only on two-layer copies containing just the outline. This splits same-net junctions, removes duplicate strokes and creates vias before lines. For uncertain results, verify the same request ID without replay. Reopen and verify native strict DRC, copper, Gerber and NC. Check silkscreen, assembly, mechanical fit and hardware separately.

- `jlc_eda_check_pcb` — Pass the bound PCB and `circuit` to run strict DRC and compute copper connectivity. Read `copper.remainingConnections`, `drc` and `boardReady` separately.

### Changes to existing designs and routing files (5)

- `jlc_eda_schematic_eco` — Supply `sourcePath`, its matching `sourceCheckpointPath`, a new directory and request ID, starting with `derive`. Choose `passives`, `add_page`, `notes`, `single_point` or `unrouted_decoupling` as the `mode` and follow that mode’s phases.
- `jlc_eda_incremental_pcb` — Use for local changes to traces, vias, designator labels or stencil apertures on a completed PCB. Supply the source and new directory, run `derive`, then use `changes` with `plan → apply → verify → finish`.
- `jlc_eda_repair_pcb` — For a verified partial-routing checkpoint, supply `net`, `from`, `to`, `paths` and `purpose`, plus `vias` when needed. Use `plan` to check obstacles and rules before `apply` and `verify`.
- `jlc_eda_export_pcb_dsn` — Pass the bound working PCB and a `requestId` to export a DSN for an external router. Retain the file path, SHA-256 and request ID.
- `jlc_eda_import_pcb_ses` — Pass the original DSN’s `exportRequestId`, the matching `sesPath` and `sesSha256`, and set `preservationPolicy` to `strict_collinear_coverage`. Import and check through `plan → apply → verify`.

### Finishing and manufacturing (3)

- `jlc_eda_finish_work_project` — Pass the working copy, the same `circuit` and a finish `requestId`. Verify saving, independent disk readback and closure of the owned window. Check `persistenceVerified` and the returned work file path.
- `jlc_eda_stop_work_project` — For a supported router timeout, UI rollback or partial file-routing state, supply the original `routeRequestId`, a stop request and the matching `mode` to preserve the state. Read `operationSucceeded` and `designReady` separately.
- `jlc_eda_export_manufacturing` — Pass the saved design’s `sourcePath`, a new `outputDirectory` and `requestId`. Use `generate` for Gerber, BOM, pick-and-place and reports, `verify` for captured files, or `refresh_previews` for updated previews.

### Scope and limits

Combined verification accepts up to **12 sheets, 500 components and 256 named nets** per board. A local routing batch accepts **32 specified connections**. When adding a sheet, new surface-mount parts and parts with round plated through-holes can go on the bottom side. A separate passive-edit workflow handles 1–2 ordinary two-pin resistors or non-polar MLCCs per stage with compatible orientation and geometry. [Multi-sheet design and routing](../skills/jlc-eda-project/references/usage.md) · [Passive edits](../skills/jlc-eda-project/references/passives.md)

<details>
<summary><strong>Editor windows, background copies and interrupted writes</strong></summary>

New working copies open in the background. Choose `renderMode: "visible"` when creating a copy that needs the native component picker or import review.

- `needs_ui` identifies the window that needs attention. Complete the native step and verify it with the same request.
- `pending` or `unknown` means that the outcome of a write still needs confirmation. Preserve the copy, receipts and journal, then diagnose read-only.
- `ok` covers the current step. A `closed` working copy has completed saving, independent readback and closure. Whole-board routing status comes from copper connectivity and strict DRC.

</details>

### Automatic reference label placement

Run `review_dfm` against the original export request. Its `silkPlan` uses the actual board outline, solder mask, existing ink, part envelopes and native text dimensions to search for compatible label positions. The default screening gap is 0.15 mm. Use `plan_silk` with an optional `"silk":{"locked":["J1"],"gap":0.2,"radius":4}` to preserve named references or set the gap and search radius in millimetres.

This read-only step covers two-layer boards with 1–30 top-mounted parts and one visible orthogonal top reference per part. Blocked or stale requests stop without a partial plan. Apply returned `changes` through the incremental workflow on a new copy, verify, finish, export and review again. Label text, size and angle are preserved. Fixed artwork near openings needs separate process review.

If an older export lacks native text layers, `SILK_LABEL_LAYER_MISSING` requests a fresh export from the same verified file. Keep the previous delivery intact, use a new output directory and request ID, then run `review_dfm` on that export.
