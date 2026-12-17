# Chat2PCB — AI PCB Design for JLCEDA Pro

**Design a small PCB with your AI agent and keep editing it in JLCEDA Pro.**

[简体中文](README.zh-CN.md) · [Download the runtime](https://github.com/aning0922/chat2pcb/releases/download/v0.12.0-alpha.2/chat2pcb-0.12.0-alpha.2-runtime.zip) · [First board](docs/first-board.md) · [MCP tools](docs/mcp.en.md) · [Contribute](CONTRIBUTING.md)

| ATtiny404 · Sensor panel | CH32V003 · RISC-V | ATtiny1604 · Shared I²C |
| :---: | :---: | :---: |
| ![ATtiny404 · Sensor panel assembly render](docs/assets/boards/panel-assembly.jpg) | ![CH32V003 · RISC-V assembly render](docs/assets/boards/riscv-assembly.jpg) | ![ATtiny1604 · Shared I²C assembly render](docs/assets/boards/shared-assembly.jpg) |
| 60 × 46 mm · 18 parts | 56 × 42 mm · 16 parts | 54 × 40 mm · 16 parts |
| [Brief](examples/design-board/panel.json) · [Schematic](docs/assets/boards/panel-schematic.png) · [PCB](docs/assets/boards/panel-pcb.png) | [Brief](examples/design-board/riscv.json) · [Schematic](docs/assets/boards/riscv-schematic.png) · [PCB](docs/assets/boards/riscv-pcb.png) | [Brief](examples/design-board/shared.json) · [Schematic](docs/assets/boards/shared-schematic.png) · [PCB](docs/assets/boards/shared-pcb.png) |

These two-layer boards started with the linked JSON briefs. The assembly renders use exported Gerber layers, drill data and placement coordinates. Parts are simplified and board colors are illustrative. [How we checked the designs](docs/validation.md#board-gallery)

## From a request to a routed board

> I have 60 × 46 mm for a 3.3 V controller. Put the I²C sensor and programming header at the top, the SPI display and status LED at the bottom, power on the left, and UART and a button on the right.

Chat2PCB selected an **ATtiny404** and routed all 17 nets. Follow the display clock from **U1 pin 13** to **J4 pin 2**. The saved route measures **15.62 mm** with one via. Both I²C lines reach J3 without changing layers.

| ATtiny404 schematic | Routed PCB |
| :---: | :---: |
| ![ATtiny404 schematic exported from JLCEDA Pro](docs/assets/boards/panel-schematic.png) | ![ATtiny404 routed two-layer PCB with ground pours](docs/assets/boards/panel-pcb.png) |

Click a drawing for the full JLCEDA Pro export. After reopening the board, all **58 pin assignments** matched the pads, with **zero unrouted connections and zero strict DRC errors**.

<details>
<summary>CH32V003F4P6 · SPI display, I²C sensor and SWIO programming</summary>

The 56 × 42 mm RISC-V board brings SWIO and reset out to J6 alongside the display header. The 20-pin controller leaves six spare GPIOs on J8 and J9.

| CH32V003F4P6 schematic | Routed PCB |
| :---: | :---: |
| ![CH32V003F4P6 schematic exported from JLCEDA Pro](docs/assets/boards/riscv-schematic.png) | ![CH32V003F4P6 routed two-layer PCB with ground pours](docs/assets/boards/riscv-pcb.png) |

</details>

<details>
<summary>ATtiny1604 · A sensor and display on the same I²C bus</summary>

U2 regulates the 5 V input to 3.3 V. The sensor at J3 and display at J4 share SDA, SCL and one pair of pull-ups. Both bus lines reach both headers without vias.

| ATtiny1604 schematic | Routed PCB |
| :---: | :---: |
| ![ATtiny1604 schematic exported from JLCEDA Pro](docs/assets/boards/shared-schematic.png) | ![ATtiny1604 routed two-layer PCB with ground pours](docs/assets/boards/shared-pcb.png) |

</details>

**Alpha · 0.12.0-alpha.2** · [MIT](LICENSE) · Local CLI and MCP · Codex CLI, Claude Code, dsh

## Try the panel offline

Install **Node.js 20+**. Unpack the [runtime ZIP](https://github.com/aning0922/chat2pcb/releases/tag/v0.12.0-alpha.2) into a new folder and open a terminal there. Keep the entire folder together. This example runs without an agent, editor or account.

```sh
./jlc-eda design-board examples/design-board/panel.json
```

Expect `status: "planned"`, the ATtiny404 and the wiring table in `plan.nodes`. This command only computes the plan. The drawings above come from native editor runs. Some summaries and editor messages are in Chinese.

<details>
<summary>Try a simpler RC filter</summary>

```sh
./jlc-eda design-board examples/design-board/filter.json
```

Look for `status: "planned"`. With a source up to 50 Ω and a load of at least 1 MΩ, the [example](examples/design-board/filter.json) selects **10 kΩ and 10 nF**. Its predicted cutoff spans **1.425–1.804 kHz** across the modeled conditions. The JSON includes part numbers, pin connections and alternatives. No project has been written.

</details>

<details>
<summary>Build from source instead</summary>

GitHub source archives need a build. From a clean checkout, run the same example after these commands.

```sh
npm ci --ignore-scripts
npm run build
```

</details>

## Connect your agent

For native work, open **JLCEDA Pro on macOS** with the official CLI available. Choose one installed client. Preview its configuration by omitting `--apply`.

| Client | Create or update profile | Start a session |
| --- | --- | --- |
| Codex CLI | `./jlc-eda setup codex --apply` | `./jlc-eda start codex` |
| Claude Code | `./jlc-eda setup claude --apply` | `./jlc-eda start claude` |
| DeepSeek Harness | `./jlc-eda setup dsh --apply` | `./jlc-eda start dsh` |

Ask the agent to call `jlc_eda_doctor`. Check for `0.12.0-alpha.2`, **37 tools** and `editorConnected: true`. Other stdio clients can launch the absolute path to `jlc-eda` with argument `mcp`. [MCP examples and tool reference](docs/mcp.en.md)

**New boards use the CLI.** Give a shell-enabled agent the folder path and the following request. In an MCP-only client, run the planning command yourself and share the result.

> Use Chat2PCB’s panel.json as a starting point. I need an I²C sensor, an SPI display and a button. Keep the power connector on the left. Ask me about missing electrical limits, then run design-board in plan mode. Show the pin map and power budget before writing anything.

## From a plan to a board

| Start with | What to check |
| --- | --- |
| [Filter](examples/design-board/filter.json) · [Divider](examples/design-board/divider.json) · [NTC](examples/design-board/ntc.json) | Signal range, loading, tolerances and test points |
| [ATtiny panel](examples/design-board/panel.json) · [CH32V003](examples/design-board/riscv.json) | Pin conflicts, programming pins, bus speed and current budget |
| [Existing RC board walkthrough](examples/rc-filter/README.md) | Replace a capacitor in a copy and verify that the original copper survives |

A full run needs **Apple silicon**, a closed blank `.eprj2` template, library access, a pinned external solver and Python CAM dependencies. Follow the [first-board guide](docs/first-board.md) to move from `plan` to `source` or `run`. Open `result.html` to inspect the chosen layout, editable project, Gerbers, NC drills, BOM and placement data.

### What has been tested

The dev.52 build created a two-layer timer board from a blank template. After reopening, it had **14 parts, 17 nets, 21 vias, zero unrouted connections and zero strict DRC errors**. A separate regression reopened **21 existing boards**. [Validation record](docs/validation.md)

General four- and six-layer generation, mains circuits and motor power stages are outside this preview. Software verification leaves enclosure fit, assembly, firmware and electrical performance for physical review. Chat2PCB places no orders. [Roadmap](docs/roadmap.md)

## Upgrading

Chat2PCB was previously called **CopperBrief** and **codex-jlc-eda**. The launcher stays `./jlc-eda`, the plugin stays `jlc-eda` and MCP names keep the `jlc_eda_` prefix. Finish pending work in the old version. Unpack separately, repeat setup from the new folder and restart the client with one server enabled. Check `./jlc-eda status` for stale profiles. [Release notes](docs/releases/0.12.0-alpha.2.md)

## Help improve Chat2PCB

Found a constraint the planner mishandles? [Open an issue](https://github.com/aning0922/chat2pcb/issues) with a small synthetic brief, the expected result and the version. [Contributing](CONTRIBUTING.md) covers tests and pull requests.

Local files may reach your AI provider through tool results. Library searches can contact JLCEDA. Keep private boards and logs out of issues. [Private security reports](SECURITY.md) · [Third-party notices](THIRD_PARTY_NOTICES.txt) · [Changelog](CHANGELOG.md)

Independent community project. No affiliation with JLCEDA or the supported AI clients.
