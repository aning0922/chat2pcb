# Your first board

Build the [ATtiny404 panel](../examples/design-board/panel.json) shown in the [gallery](../README.md). Work from the root of the unpacked runtime or a built checkout. Keep the entire directory together.

| Goal | What you need |
| --- | --- |
| Plan the circuit | Node.js 20+ and the runtime |
| Create a schematic and sync the PCB | macOS, JLCEDA Pro, the official CLI, library access and a blank local project |
| Route and check the board | An Apple silicon Mac, the pinned solver and Python CAM tools below |

## Plan offline

Make a copy of the brief so you can experiment without changing the example. Pick an unused filename if `board.json` already exists.

```sh
cp -n examples/design-board/panel.json board.json
./jlc-eda design-board board.json
```

For the unchanged brief, check these fields in the JSON response.

| Field | Expected value | Why it matters |
| --- | --- | --- |
| `plan.mcu` | `ATtiny404` | The pin assignment uses both I²C and SPI. |
| `plan.nodes.SCK` | `["U1.13", "J4.2"]` | The clock runs from the controller to the display connector. |
| `plan.metrics.totalMA` | `70.2` | The estimate includes 44 mA for the external modules. Confirm your actual loads. |
| `plan.metrics.spiHz` | `625000` | The planner chooses a divider under the requested 800 kHz limit. Check the firmware clock. |

Try changing `brief.board.ports.uart` from `right` to `left`, then repeat the command. Look at `plan.spec.board.ports`. A plan expresses the requested sides. Physical fit still needs a layout trial. Restore the original brief before following the gallery example.

A shell-enabled agent can prepare this file for you. You can also open the [local form](../examples/design-board/start.html) from disk. The form is in Chinese.

## Prepare the editor

1. Open JLCEDA Pro. Create a local project with one blank schematic sheet and one empty two-layer PCB. Leave out the board outline, parts and copper.
2. Save it as `blank.eprj2`. Close the project and leave the editor running.
3. Run `./jlc-eda doctor` and look for `editorConnected: true`. If needed, set `JLCEDA_CLI_PATH` to the official CLI executable. Set environment overrides before generating your client profile.

Use a fresh destination whose parent directory already exists. Keep both the template and your brief outside that destination.

## Create an editable project

Keep the entire `brief` object in `board.json`. Change the top-level `action` to `source` and add the following two fields alongside `brief`, using absolute paths on your Mac.

```json
{
  "blankTemplatePath": "/absolute/path/blank.eprj2",
  "outputDirectory": "/absolute/path/panel-01"
}
```

Run `./jlc-eda design-board board.json` again. Check the actual library matches, packages and pin numbers in `source.html` and `source.json`. At this point the PCB is synchronized and unrouted. You can also skip this stage and use `run` directly with a fresh output directory.

## Route and verify

Download `easyeda_darwin_arm64` from [easyeda-agent v1.26.1](https://github.com/zhoushoujianwork/easyeda-agent/releases/tag/v1.26.1). The solver is a separate dependency. Install uv, then set the path and check the binary.

```sh
export JLCEDA_PLACEMENT_ENGINE="/absolute/path/easyeda_darwin_arm64"
shasum -a 256 "$JLCEDA_PLACEMENT_ENGINE"
```

The expected SHA-256 is `819a7460c254f261dbb041584735ef98e379475374ba2a08e7221aa23361f973`. Stop if it differs. Once it matches, grant execution permission and prepare the CAM environment while online. The verification scripts use the local cache.

```sh
chmod +x "$JLCEDA_PLACEMENT_ENGINE"
uv run --python 3.12 --with gerbonara==1.6.3 --with shapely==2.2.0 python -c "import gerbonara, shapely"
```

If an agent will run the command, repeat client setup and start the agent from this configured shell. Set `action` to `run` in the same request. Reuse a successful `source` directory only when the version, template and brief are unchanged. Run `./jlc-eda design-board board.json` in the shell where you set the solver path.

| File | What to look for |
| --- | --- |
| `result.html` | Chosen layout, routing and links to manufacturing exports |
| `delivery/trial.eprj2` | Editable copy of the saved and reopened board |
| `verification.json` | Pin mapping, placement, strict DRC, copper layers and NC drill checks |
| `quality.html` | Controller board measurements and remaining review items |

A successful full run returns `verified`. Check that the evidence corresponds to the file you plan to use. The exact routing can vary. Recheck the board after any edit. Assess component orientation, enclosure fit, supply limits and assembly before ordering.

## If a run stops

- **No layout found** · A search timeout leaves feasibility open. Check fixed connectors, footprints and keepouts before changing dimensions.
- **Pending or unknown write** · Keep the whole directory. Read the existing operation and its receipts before taking any further action. Do not resend it under a new ID.
- **Stale profile** · Use `./jlc-eda status`. From the new runtime root, regenerate the profile for your client and restart it. Set `JLC_EDA_CONFIG_DIR` to isolate profiles.
- **Background work** · Set `JLC_EDA_HEADLESS_ONLY=1` for setup and start to require a hidden editor session. Steps that need UI may remain pending.

[Agent setup](../README.md#connect-an-agent) · [MCP reference](mcp.en.md) · [Board checks](validation.md)
