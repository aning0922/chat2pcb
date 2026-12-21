# What the checks cover / 验证范围

## Board gallery

The [README](../README.md) drawings are from completed JLCEDA Pro 4.1.128 runs on earlier development builds. Each example’s public input reproduces the same plan digest. A fresh run can produce a different layout. No private project, editor session or manufacturing archive is needed to run the offline examples.

| Input | Parts | Pins | Nets | Trace segments | Vias | Plated holes including vias |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [ATtiny404 panel](../examples/design-board/panel.json) | 18 | 58 | 17 | 150 | 14 | 37 |
| [CH32V003F4P6](../examples/design-board/riscv.json) | 16 | 64 | 20 | 212 | 33 | 63 |
| [ATtiny1604 shared bus](../examples/design-board/shared.json) | 16 | 55 | 15 | 160 | 10 | 36 |

For each example, the schematic came from the synchronized source. The PCB drawing came from its routed copy. We matched the saved project and image hashes, then compared the planned connections with the final pad assignments. The reopen records show no unrouted connections, opens, shorts or strict DRC errors. The copper layers, masks and outline had zero area difference between exports. Via drill records are a subset of the main plated drill file.

The assembly renders combine exported geometry with simplified component bodies at the recorded placement coordinates. The colors and finishes are illustrative. No physical assembly, firmware test or electrical qualification is implied.

## Routing example

The [shared I²C board](../examples/design-board/shared.json) has a 54 × 40 mm outline. U1 connects to a sensor on J3 and a display on J4. Both saved variants use the same netlist, positions, rotations and component sides. The [diagram](assets/shared-routing.svg) shows just the SDA and SCL centerlines at a common scale. Widths, pads and via symbols are enlarged for legibility.

| Measurement | Original | Rerouted |
| --- | ---: | ---: |
| Total board trace length | 494.47 mm | 496.55 mm |
| Total board vias | 12 | 10 |
| Vias on SDA from U1.8 to J3.2 | 2 | 0 |
| SCL length without opposite-layer ground | 9.42 mm | 3.42 mm |
| SCL length over opposite-layer ground | 65.7% | 88.4% |

Coverage is the fraction of straight SCL trace length whose centerline projects onto connected ground copper on the opposite layer. It measures neither impedance nor the actual current distribution. Both variants were saved, reopened and checked against copper and NC drills. This was a separate routing trial using the optional local review package. The public brief reproduces the circuit plan. It does not include the saved trial or that package.

## Reading a result

| Result | Check before moving on |
| --- | --- |
| `planned` | Review the proposed parts and wiring. No native project has been created. |
| `verified` from a full design run | Match the board revision to its verification report. Inspect remaining assembly and electrical questions. |
| `pending` or `unknown` | Preserve the folder and inspect the existing request. Never repeat an uncertain write to obtain a cleaner log. |

[Offline tests](testing.md) check software behavior using synthetic inputs. The packaged MCP check uses a simulated disconnected editor. [CI](https://github.com/aning0922/chat2pcb/actions) reports results by commit. These checks do not exercise a live editor or prove physical hardware performance.

## 中文说明

首页图纸来自开发期间完成的嘉立创 EDA 专业版工程。原理图对应同步后的源工程，PCB 图对应布线完成的副本。公开需求可以离线复算，板图与装配图分别来自实际导出和简化渲染。

这次重布使用了单独提供的本地复核包。公开需求仅复现试算方案。共用 I²C 板的两版布局、器件朝向和板面相同。重布后 SDA 少用两个过孔，整板走线增加 2.08 mm。覆盖率按 SCL 直线段中心线投影至对面接地铜的长度占比计算。原图与重布图同尺度，仅显示两条信号，焊盘和线宽为便于阅读做了简化。复核软件结果后仍需检查工艺、装配和实物表现。
