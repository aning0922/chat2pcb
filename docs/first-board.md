# Your first board

Run commands from the unpacked runtime root or a built checkout. The examples assume a Mac with a POSIX shell. Keep each design in a separate directory. All three stages use the same CLI.

## 1. Plan offline

```sh
cp examples/design-board/filter.json board.json
./jlc-eda design-board board.json
```

The file starts with `"action": "plan"`. Edit the copy. For example, change `brief.circuit.targetHz` and compare the modeled pole range with the original. Check `plan.nodes` against your wiring. In this circuit J1 pin 1 goes through R1 to J2 pin 1. C1 connects the output to ground. Both headers use pin 2 for ground. Each net has a test point.

An agent with shell access can edit the brief and run the command. Ask it to confirm missing limits before selecting parts. The [other examples](../examples/design-board/panel.json) use different circuit fields. The local [form](../examples/design-board/start.html) is in Chinese. Open it from disk to generate a request.

## 2. Create the schematic and sync an unrouted PCB

Use JLCEDA Pro on macOS with library access. Save a blank local project with one sheet and one empty two-layer PCB as an `.eprj2` file and close that project. Leave the editor running. Run `./jlc-eda doctor`. If disconnected, check `JLCEDA_CLI_PATH` and the editor session. Set environment overrides before setting up a client.

Change the top-level action in board.json to `source`. Add these top-level fields alongside `brief`, substituting your absolute paths. The output parent must exist and the destination must be new.

```json
{
  "blankTemplatePath": "/absolute/path/blank.eprj2",
  "outputDirectory": "/absolute/path/filter-01"
}
```

Run `./jlc-eda design-board board.json` again. Check source.html and source.json in the output directory for selected parts, packages, pins and nets. If the library or template check fails, resolve the mismatch before continuing.

## 3. Route and verify

Full routing currently targets Apple silicon. Obtain [easyeda-agent v1.26.1](https://github.com/zhoushoujianwork/easyeda-agent/releases/tag/v1.26.1) separately. Use the executable easyeda_darwin_arm64. Check its SHA-256 against the [pinned digest](https://github.com/aning0922/chat2pcb/blob/v0.12.0-alpha.2/src/board-solve.mjs) before granting execution permission with `chmod +x "$JLCEDA_PLACEMENT_ENGINE"`. Install uv and cache the Python dependencies while online. The CAM scripts run offline.

```sh
export JLCEDA_PLACEMENT_ENGINE="/absolute/path/easyeda_darwin_arm64"
shasum -a 256 "$JLCEDA_PLACEMENT_ENGINE"
uv run --python 3.12 --with gerbonara==1.6.3 --with shapely==2.2.0 python -c "import gerbonara, shapely"
```

Set the action to `run` and repeat the design command. You can reuse the successful source directory with the same version, template and brief, or start at this step with a new destination. The optional research kit for advanced review is separate and is not required here.

| Output | Review |
| --- | --- |
| result.html | Layout selection, routing and links to manufacturing files |
| delivery/trial.eprj2 | Editable design from the closed and reopened copy |
| verification.json | Pin assignments, component positions, DRC, exported copper and NC drill evidence |

Treat a run as software-verified only with `status: "verified"` and complete matching evidence. Inspect footprints, orientation, board outline, electrical limits and assembly before fabrication. A solver timeout leaves feasibility open. If a write is pending or unknown, preserve the directory, inspect the existing operation and avoid repeating the write.

## Profiles and upgrades

The launcher keeps separate profiles in `~/.jlc-eda/clients`. Use `JLC_EDA_CONFIG_DIR` to choose an isolated location. For example, `./jlc-eda setup dsh` previews a profile and `./jlc-eda remove dsh --apply` removes a managed one. Restart after a version or path change. For a background-only session set `JLC_EDA_HEADLESS_ONLY=1` for both setup and start. Interactive steps may remain pending.

Existing clones can update their remote with `git remote set-url origin https://github.com/aning0922/chat2pcb.git`. Existing downloads for [CopperBrief](https://github.com/aning0922/chat2pcb/releases/tag/v0.12.0-alpha.1) and [codex-jlc-eda](https://github.com/aning0922/chat2pcb/releases/tag/v0.11.0-alpha.3) retain their original filenames.
