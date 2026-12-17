# Chat2PCB · AI 画板助手

**从一句需求到可编辑的 PCB 工程。** 和 AI 助手说清用途和尺寸，在嘉立创 EDA 专业版里继续修改设计。

[English](README.md) · [下载运行包](https://github.com/aning0922/chat2pcb/releases/download/v0.12.0-alpha.2/chat2pcb-0.12.0-alpha.2-runtime.zip) · [中文操作手册](QUICKSTART.md) · [MCP 工具](docs/mcp.zh-CN.md) · [参与贡献](CONTRIBUTING.md)

| ATtiny404 · 双总线面板 | CH32V003 · 采集板 | ATtiny1604 · 共用 I²C |
| :---: | :---: | :---: |
| ![ATtiny404 · 双总线面板 装配渲染](docs/assets/boards/panel-assembly.jpg) | ![CH32V003 · 采集板 装配渲染](docs/assets/boards/riscv-assembly.jpg) | ![ATtiny1604 · 共用 I²C 装配渲染](docs/assets/boards/shared-assembly.jpg) |
| 60 × 46 mm · 18 个器件 | 56 × 42 mm · 16 个器件 | 54 × 40 mm · 16 个器件 |
| [输入](examples/design-board/panel.json)<br>[原理图](docs/assets/boards/panel-schematic.png) · [PCB](docs/assets/boards/panel-pcb.png) | [输入](examples/design-board/riscv.json)<br>[原理图](docs/assets/boards/riscv-schematic.png) · [PCB](docs/assets/boards/riscv-pcb.png) | [输入](examples/design-board/shared.json)<br>[原理图](docs/assets/boards/shared-schematic.png) · [PCB](docs/assets/boards/shared-pcb.png) |

这三块双层板均由表中对应的 JSON 需求生成。装配图依据实际 Gerber、钻孔和贴片坐标渲染，器件外形经过简化，板色为示意。[查看核验记录](docs/validation.md#board-gallery)

## 从一句需求到布线完成

> 我有 60 × 46 mm 的空间，做一块 3.3 V 控制板。上边接 I²C 传感器和下载器，下边接 SPI 屏和状态灯。左边进电，右边留串口和按键。

Chat2PCB 选出 **ATtiny404**，完成了 17 个网络的布线。对照两张图看屏幕时钟线，从 **U1 的 13 脚**到 **J4 的 2 脚**，实际走线 **15.62 mm**，经过 1 个过孔。两条 I²C 信号线到 J3 都没有换层。

| ATtiny404 原理图 | PCB 布线图 |
| :---: | :---: |
| ![ATtiny404 原理图原生导出](docs/assets/boards/panel-schematic.png) | ![ATtiny404 双层布线与铺地](docs/assets/boards/panel-pcb.png) |

点击图片可看嘉立创 EDA 专业版导出的原图。保存关闭并重开工程后，**58 个引脚**的网络与 PCB 焊盘逐一匹配，**待连和严格 DRC 错误均为 0**。

<details>
<summary>CH32V003F4P6 · SPI 显示、I²C 传感器与 SWIO 下载口</summary>

这块 56 × 42 mm 的 RISC-V 板把 SWIO 和复位引到屏幕接口旁的 J6。20 脚主控的 6 个备用 GPIO 分别引到 J8 和 J9。

| CH32V003F4P6 原理图 | PCB 布线图 |
| :---: | :---: |
| ![CH32V003F4P6 原理图原生导出](docs/assets/boards/riscv-schematic.png) | ![CH32V003F4P6 双层布线与铺地](docs/assets/boards/riscv-pcb.png) |

</details>

<details>
<summary>ATtiny1604 · 传感器和屏幕共用一条 I²C 总线</summary>

U2 把 5 V 输入稳压到 3.3 V。J3 的传感器与 J4 的屏幕共用 SDA、SCL 和一对上拉电阻。两条总线信号到两个接口都没有使用过孔。

| ATtiny1604 原理图 | PCB 布线图 |
| :---: | :---: |
| ![ATtiny1604 原理图原生导出](docs/assets/boards/shared-schematic.png) | ![ATtiny1604 双层布线与铺地](docs/assets/boards/shared-pcb.png) |

</details>

**预览版 · 0.12.0-alpha.2** · [MIT](LICENSE) · 本地 CLI 与 MCP · Codex CLI、Claude Code、dsh

## 离线试算上面的面板

安装 **Node.js 20 或更新版本**，把[运行包](https://github.com/aning0922/chat2pcb/releases/tag/v0.12.0-alpha.2)完整解压到新目录，在该目录打开终端。第一次试算无需助手、编辑器或账号。

```sh
./jlc-eda design-board examples/design-board/panel.json
```

返回 `status: "planned"` 后，可以看到 ATtiny404 选型和 `plan.nodes` 接线表。这一步只做试算。上面的原理图与布线图来自完整的编辑器运行。

<details>
<summary>试算更简单的 RC 低通滤波板</summary>

```sh
./jlc-eda design-board examples/design-board/filter.json
```

看到 `status: "planned"` 即可。[示例](examples/design-board/filter.json)设定信号源内阻不超过 50 Ω，负载至少 1 MΩ，选出 **10 kΩ 和 10 nF**，预计截止频率为 **1.425–1.804 kHz**。JSON 里可以看料号、引脚连接和备选方案。此时还没有写入工程。

</details>

<details>
<summary>从源码构建</summary>

GitHub 自动生成的源码包需要构建。在源码根目录运行以下命令，再执行上面的试算。

```sh
npm ci --ignore-scripts
npm run build
```

</details>

## 接入助手

需要操作工程时，在 macOS 上打开嘉立创 EDA 专业版，确认官方 CLI 可用。选一个已安装的助手。去掉 `--apply` 可先预览配置。

| 助手 | 生成或更新配置 | 启动会话 |
| --- | --- | --- |
| Codex CLI | `./jlc-eda setup codex --apply` | `./jlc-eda start codex` |
| Claude Code | `./jlc-eda setup claude --apply` | `./jlc-eda start claude` |
| DeepSeek Harness | `./jlc-eda setup dsh --apply` | `./jlc-eda start dsh` |

让助手调用 `jlc_eda_doctor`，确认版本为 `0.12.0-alpha.2`，工具数为 **37**，且 `editorConnected: true`。其他 stdio 客户端可以用 `jlc-eda` 的绝对路径启动，参数为 `mcp`。[调用示例与工具目录](docs/mcp.zh-CN.md)

**新建小板使用 CLI。** 告诉能执行终端命令的助手运行目录，再试着这样说。仅接入 MCP 时，可自行试算并把结果交给助手。

> 参考 Chat2PCB 的 panel.json，做一块接 I²C 传感器、SPI 屏和按键的小板，电源口靠左。先问清缺少的电气条件，用 design-board 的 plan 模式试算。把引脚表和电流预算发给我看，先别写工程。

## 从试算到打样资料

| 从哪里开始 | 先看什么 |
| --- | --- |
| [低通](examples/design-board/filter.json) · [分压](examples/design-board/divider.json) · [热敏电阻](examples/design-board/ntc.json) | 输入范围、负载、容差和测试点 |
| [ATtiny 外设板](examples/design-board/panel.json) · [CH32V003](examples/design-board/riscv.json) | 引脚冲突、下载口、总线速率和电流预算 |
| [已有 RC 板改版教程](examples/rc-filter/README.md) | 在副本中更换电容，复核原走线是否保留 |

完整设计需要 **Apple 芯片 Mac**、已关闭的空白 `.eprj2` 模板、器件库访问、指定版本的外部求解器和 Python 制造复核依赖。解压后在本地打开[新建向导](examples/design-board/start.html)，按[操作手册](QUICKSTART.md)选择 `source` 或 `run`。完成后从 `result.html` 查看布局取舍、可编辑工程、Gerber、NC 钻孔、BOM 和贴片坐标。

### 实测范围

dev.52 从空白模板生成过一块双层计时板。重开后核对了 **14 个器件、17 个网络、21 个过孔，待连和严格 DRC 错误均为 0**。另有 **21 块已有工程**通过重开软件复验。[验收记录](docs/validation.md)

通用四层、六层自动设计仍在规划中。市电和电机功率级超出范围。装配、外壳配合、固件和电气表现还需实物验证，工具不会代下单。[路线图](docs/roadmap.md)

## 从旧版升级

Chat2PCB 曾用名为 **CopperBrief** 和 **codex-jlc-eda**。启动命令仍是 `./jlc-eda`，插件名仍为 `jlc-eda`，MCP 工具保留 `jlc_eda_` 前缀。先在旧版完成未决任务。新版单独解压，在新目录重新执行所选助手的 setup 并重启，只启用一份服务。可用 `./jlc-eda status` 检查配置是否过期。[更新说明](docs/releases/0.12.0-alpha.2.md)

## 一起改进

如果试算遗漏了某个约束，欢迎附上最小虚构需求、预期结果与版本[提交问题](https://github.com/aning0922/chat2pcb/issues)。测试方法和提交要求见[贡献指南](CONTRIBUTING.md)。

工具结果可能传给 AI 服务商，查料可能访问嘉立创服务。请勿在公开反馈中附私人电路和日志。[私密安全报告](SECURITY.md) · [第三方声明](THIRD_PARTY_NOTICES.txt) · [变更记录](CHANGELOG.md)

本项目由社区独立维护，与嘉立创及各助手厂商无隶属关系。
