# Chat2PCB — AI PCB Design for JLCEDA Pro

**Design a small PCB with your AI agent and keep editing it in JLCEDA Pro.**

[简体中文](README.zh-CN.md) · [Download the runtime](https://github.com/aning0922/chat2pcb/releases/download/v0.12.0-alpha.2/chat2pcb-0.12.0-alpha.2-runtime.zip) · [First board](docs/first-board.md) · [MCP tools](docs/mcp.en.md) · [Contribute](CONTRIBUTING.md)

> I need a 1.6 kHz low-pass filter for a 3.3 V signal. It has to fit in 28 × 18 mm. Put the input on the left, the output on the right and give me test points. Show me the plan first.

![Offline filter example with a 10 kΩ series resistor, 10 nF shunt capacitor and three test points](docs/assets/workflow.svg)

Your agent collects the missing details, such as source impedance and load. Chat2PCB checks the circuit against those constraints. For supported low-voltage, two-layer boards, it can then build a schematic and PCB in a separate project, reopen the saved design and check the exported copper and drill files.

**Alpha · 0.12.0-alpha.2** · [MIT](LICENSE) · Local CLI and MCP · Codex CLI, Claude Code, dsh

## Try the filter offline

Install **Node.js 20+**. Unpack the [runtime ZIP](https://github.com/aning0922/chat2pcb/releases/tag/v0.12.0-alpha.2) into a new folder and open a terminal there. Keep the entire folder together. This example runs without an agent, editor or account.

```sh
./jlc-eda design-board examples/design-board/filter.json
```

Look for `status: "planned"`. With a source up to 50 Ω and a load of at least 1 MΩ, the [example](examples/design-board/filter.json) selects **10 kΩ and 10 nF**. Its predicted cutoff spans **1.425–1.804 kHz** across the modeled conditions. The JSON includes part numbers, pin connections and alternatives. No project has been written. Some summaries and editor messages are in Chinese.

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
