<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/front/chat2pcb-dark.svg">
    <img src="docs/assets/front/chat2pcb-light.svg" alt="Chat2PCB" width="382">
  </picture>
</p>

<h3 align="center">Describe a circuit to your AI agent. Get a PCB you can edit in JLCEDA Pro.</h3>

<p align="center">
  <a href="https://aning0922.github.io/chat2pcb/" title="Live demo">
    <picture>
      <source media="(max-width: 560px)" srcset="docs/assets/front/panel-mobile.webp">
      <img src="docs/assets/front/panel.webp" alt="ATtiny404 panel with simplified parts and both routing layers. The 60 × 46 mm board has an I²C sensor header at the top and an SPI display header at the bottom." width="100%">
    </picture>
  </a>
</p>

<p align="center">
  <strong>ATtiny404</strong> &nbsp;·&nbsp; <a href="examples/design-board/panel.json">Brief</a> &nbsp;→&nbsp; <a href="docs/assets/boards/panel-schematic.png">Schematic</a> &nbsp;→&nbsp; <a href="docs/assets/boards/panel-pcb.png">PCB</a><br>
  <sub>Rendered from placement data and Gerbers. All 58 pins matched in software. Hardware untested.</sub>
</p>

<p align="center">
  <strong><a href="https://aning0922.github.io/chat2pcb/">Live&nbsp;demo</a></strong> &nbsp;·&nbsp; <a href="https://github.com/aning0922/chat2pcb/releases/download/v0.12.0-alpha.3/chat2pcb-0.12.0-alpha.3-runtime.zip">Download</a> &nbsp;·&nbsp; <a href="#quick-start">Quick&nbsp;start</a> &nbsp;·&nbsp; <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">Give <a href="#connect-an-agent"><strong>Codex, Claude Code or DeepSeek Harness</strong></a> your board dimensions and connector positions. Check the pins and power budget offline. For <a href="#board-gallery">supported low-voltage designs</a>, Chat2PCB generates the schematic, routes a two-layer PCB and checks the fabrication files.</p>

## Follow the display clock

SCK connects pin 13 on the controller (U1) to pin 2 on the display header (J4). The **15.62 mm** trace starts on the top layer and passes through one via to reach the bottom.

<p align="center">
  <a href="https://aning0922.github.io/chat2pcb/" title="Live demo">
    <picture>
      <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/front/panel-demo-still.webp">
      <img width="100%" src="docs/assets/front/panel-demo.webp" alt="Six steps from a panel brief to fabrication files, highlighting SCK from U1.13 through one via to J4.2.">
    </picture>
  </a>
</p>

[Inspect all 17 nets](https://aning0922.github.io/chat2pcb/#inspect) by selecting a pad or trace. This 18-second replay uses native exports and saved routes. Timing is illustrative. [View the still](docs/assets/front/panel-demo-still.webp) · [See the checks](docs/validation.md#board-gallery)

## Quick start

Try the **ATtiny404 panel** on macOS with Node.js 20+. Unpack the [runtime ZIP](https://github.com/aning0922/chat2pcb/releases/tag/v0.12.0-alpha.3), open a terminal in the extracted folder and run this offline command. No editor, account or agent is required.

```sh
./jlc-eda design-board examples/design-board/panel.json
```

Look for `"status": "planned"`. The planner selects an **ATtiny404**, budgets **70.2 mA** and maps the display clock to `U1.13` and `J4.2`. You can check the wiring in `plan.nodes` before creating any project.

<details>
<summary>Build from source or try a smaller circuit</summary>

From a clean checkout or source ZIP, install the locked dependencies and build the CLI first. Skip this step for the runtime ZIP.

```sh
npm ci --ignore-scripts
npm run build
```

For a passive circuit, run the [1.6 kHz low-pass example](examples/design-board/filter.json).

```sh
./jlc-eda design-board examples/design-board/filter.json
```

With the specified source and load, the planner selects 10 kΩ and 10 nF. Change `brief.circuit.targetHz` in a copy and compare the predicted range in `plan.metrics.poleHz`.

</details>

## Connect an agent

Choose one installed client. Omit `--apply` to preview its profile. The launcher keeps profiles in `~/.jlc-eda/clients` and loads the selected one for the new session.

| Client | Configure | Start |
| --- | --- | --- |
| Codex CLI | `./jlc-eda setup codex --apply` | `./jlc-eda start codex` |
| Claude Code | `./jlc-eda setup claude --apply` | `./jlc-eda start claude` |
| DeepSeek Harness | `./jlc-eda setup dsh --apply` | `./jlc-eda start dsh` |

For a **new board**, use a client with shell access to run the CLI. Start in the Chat2PCB folder and try this request.

> Start from `examples/design-board/panel.json`. My 3.3 V controller must fit in 60 × 46 mm. Put the I²C sensor and programming header along the top, the SPI display and LED along the bottom, power on the left, and UART and a button on the right. Ask about missing limits. Run the offline plan and show me the pin map and current budget first.

For an **existing project**, open JLCEDA Pro on macOS and give the agent the project path along with this request.

> Call `jlc_eda_doctor`. Open an inspection copy of my project, compare the schematic nets with the PCB pads, list any mismatches and close the copy. Leave my original unchanged.

For editor work, check that `jlc_eda_doctor` reports `0.12.0-alpha.3`, 37 tools and `editorConnected: true`. Other MCP clients can launch `/absolute/path/to/jlc-eda mcp` over stdio. [MCP reference](docs/mcp.en.md) · [Supported workflows](docs/development-status.md)

## Build the panel

**Full routing requires an Apple silicon Mac**, JLCEDA Pro with its official CLI and component library, a closed blank `.eprj2` template, the pinned solver and Python CAM dependencies. Follow the [first-board guide](docs/first-board.md) to set them up. The examples use low-voltage signals. Some CLI messages and local reports are in Chinese.

| Action | What to review |
| --- | --- |
| `plan` | Check the part choices, pin assignments and power budget offline. |
| `source` | Inspect the generated schematic and unrouted PCB in a new project. Review the library matches in `source.html`. |
| `run` | Open `result.html` for the selected layout, editable project, Gerbers, NC drills, BOM and pick-and-place files. |

Both I²C lines reach J3 without changing layers.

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

## Board gallery

| ATtiny404<br>Sensor panel | CH32V003<br>RISC-V | ATtiny1604<br>Shared I²C |
| :---: | :---: | :---: |
| ![ATtiny404 · Sensor panel assembly render](docs/assets/boards/panel-assembly.jpg) | ![CH32V003 · RISC-V assembly render](docs/assets/boards/riscv-assembly.jpg) | ![ATtiny1604 · Shared I²C assembly render](docs/assets/boards/shared-assembly.jpg) |
| 60 × 46 mm<br>18 parts | 56 × 42 mm<br>16 parts | 54 × 40 mm<br>16 parts |
| [Brief](examples/design-board/panel.json) · [Schematic](docs/assets/boards/panel-schematic.png) · [PCB](docs/assets/boards/panel-pcb.png) | [Brief](examples/design-board/riscv.json) · [Schematic](docs/assets/boards/riscv-schematic.png) · [PCB](docs/assets/boards/riscv-pcb.png) | [Brief](examples/design-board/shared.json) · [Schematic](docs/assets/boards/shared-schematic.png) · [PCB](docs/assets/boards/shared-pcb.png) |

*Open a brief to try it, or a drawing to see the JLCEDA Pro export. The 3D renders use actual placement and fabrication data with simplified parts and illustrative colors.*

## Two fewer vias on the same board

The ATtiny1604 board connects a sensor and a display to the same I²C bus. With every component fixed, the revised route keeps SDA on the top layer from U1 to J3. The dashed lines show the bottom layer between the two headers.

![Two I²C routes at the same scale. SDA loses two vias and SCL ground coverage increases from 65.7% to 88.4%.](docs/assets/shared-routing.svg)

Total trace length increased by **2.08 mm**. Ground copper on the opposite layer now covers **88.4%** of the clock path, up from **65.7%**. Signal quality still needs a bench test. [How we measured it](docs/validation.md#routing-example)

## Before fabrication

Open `delivery/trial.eprj2` to keep editing. Check `verification.json` for the saved board’s netlist, copper, design rules and manufacturing layers. A `verified` result applies to that revision. Recheck after any edit.

- **Supported** · Selected two-layer controllers, sensor and display interfaces, [filters](examples/design-board/filter.json), [dividers](examples/design-board/divider.json) and [NTC inputs](examples/design-board/ntc.json).
- **Outside this preview** · General multilayer generation, mains circuits and motor power stages.
- **Check on hardware** · Connector clearance, polarity, assembly orientation, firmware and electrical performance. Chat2PCB places no orders.

## Upgrading

Finish pending jobs before switching versions. Unpack the new runtime separately, repeat setup and restart the client. Use `./jlc-eda status` to find stale profiles. Upgrading from CopperBrief or codex-jlc-eda? The `./jlc-eda` launcher, plugin ID and MCP tool names are unchanged. [Release notes](CHANGELOG.md)

## Contribute

If a constraint produces a surprising result, [open an issue](https://github.com/aning0922/chat2pcb/issues/new/choose) with a small synthetic brief, the expected behavior and your version. [Run the checks](CONTRIBUTING.md) · [Roadmap](docs/roadmap.md)

Tool results may reach your AI provider. Library lookups may contact JLCEDA. Keep private designs and logs out of issues. [Report a security issue privately](SECURITY.md).

[MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.txt) · [Image and model sources](docs/sources-and-licenses.md) · Independent community project.
