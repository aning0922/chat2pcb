# Supported workflows / 功能范围

Choose a starting point based on what you already have. The CLI takes a JSON file. MCP tools use a session and IDs returned by the editor. The agent can look up those IDs.

| Starting point | What you can do | Where to start |
| --- | --- | --- |
| An idea and a size limit | Plan a supported low-voltage filter, divider, NTC interface or controller. Choose connector sides and check the pin map. | [Panel walkthrough](first-board.md) · [中文向导](../examples/design-board/start.html) |
| A closed blank template | Create a schematic, synchronize a two-layer PCB and route a work copy. | [Native setup](first-board.md#prepare-the-editor) |
| An existing JLCEDA Pro project | Open an inspection copy, compare schematic pins with PCB pads and read the routed geometry. | [MCP call examples](mcp.en.md#mcp-call-examples) |
| A saved work copy | Review a compatible passive replacement, run a local route trial or inspect the copper after a change. Eligibility depends on the original records and geometry. | [Passive edits](../skills/jlc-eda-project/references/passives.md) · [RC example](../examples/rc-filter/README.md) |
| A closed routed design | Export Gerber, drill, BOM and placement files. Check mask openings, hole rings, paste and reference labels. | [Manufacturing tools](mcp.en.md#finishing-and-manufacturing-3) |
| A failed operation | Keep its request, journal and work directory together. Inspect before resuming. | [Recovery](first-board.md#if-a-run-stops) |

## Controller choices

- The [ATtiny panel](../examples/design-board/panel.json) combines an I²C sensor, SPI display, button, UART and current-limited LED output. The planner checks flash, SRAM and available pins. The user supplies the modules, cables and firmware.
- The [RISC-V example](../examples/design-board/riscv.json) explicitly selects the CH32V003F4P6 and reserves SWIO and reset. Check the programmer, logic levels and firmware timing.
- The [shared bus](../examples/design-board/shared.json) uses one pair of pull-ups. Confirm addresses, external pull-ups and bus capacitance before wiring.

## What still needs review

The new-board workflow targets supported two-layer circuits. Inspecting an existing multilayer design does not establish automatic multilayer generation. Native library availability, supported geometry and editor version affect the result. A verified file still needs component, mechanical, assembly and bench checks.

## 中文入口

- **新建小板**　[填写需求](../QUICKSTART.md#从功能需求生成新板) → [建图、布线与复验](../QUICKSTART.md#从需求到可复验工程)。
- **已有工程**　[只读检查](mcp.zh-CN.md#mcp-调用示例) · [阻容改版](../skills/jlc-eda-project/references/passives.md) · [现有布线复核](../QUICKSTART.md#accept-board)。
- **优化副本**　[约束接口位置](../QUICKSTART.md#fit-board) · [地铜和回流](../QUICKSTART.md#power-review) · [复核布线方案](../QUICKSTART.md#compare-routes)。
- **交付前**　核对板厚、器件高度、插拔空间、极性、供电、固件和装配条件。查看[示例验证范围](validation.md)和[未决操作的处理方式](../QUICKSTART.md#6-处理中断)。

[English](../README.md) · [简体中文](../README.zh-CN.md) · [Roadmap](roadmap.md)
