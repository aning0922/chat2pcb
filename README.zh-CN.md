# Chat2PCB · AI 画板助手

**从一句需求到可编辑的 PCB 工程。** 和 AI 助手说清用途和尺寸，在嘉立创 EDA 专业版里继续修改设计。

[English](README.md) · [下载运行包](https://github.com/aning0922/chat2pcb/releases/download/v0.12.0-alpha.2/chat2pcb-0.12.0-alpha.2-runtime.zip) · [中文操作手册](QUICKSTART.md) · [MCP 工具](docs/mcp.zh-CN.md) · [参与贡献](CONTRIBUTING.md)

> 我想给 3.3 V 信号做一块 1.6 kHz 低通滤波板，最多 28 × 18 mm。左边输入，右边输出，留好测试点。先给我看方案。

![滤波板离线方案，串联 10 kΩ 电阻，输出端接 10 nF 电容到地，三条网络各留一个测试点](docs/assets/workflow.svg)

助手可以追问信号源内阻、后级负载等条件，再让 Chat2PCB 试算。对已支持的双层低压小板，工具还能在独立副本里生成原理图和 PCB，保存关闭后重新打开工程，对照导出的铜层和钻孔复核。

**预览版 · 0.12.0-alpha.2** · [MIT](LICENSE) · 本地 CLI 与 MCP · Codex CLI、Claude Code、dsh

## 先离线跑一次

安装 **Node.js 20 或更新版本**，把[运行包](https://github.com/aning0922/chat2pcb/releases/tag/v0.12.0-alpha.2)完整解压到新目录，在该目录打开终端。第一次试算无需助手、编辑器或账号。

```sh
./jlc-eda design-board examples/design-board/filter.json
```

看到 `status: "planned"` 即可。[示例](examples/design-board/filter.json)设定信号源内阻不超过 50 Ω，负载至少 1 MΩ，选出 **10 kΩ 和 10 nF**，预计截止频率为 **1.425–1.804 kHz**。JSON 里可以看料号、引脚连接和备选方案。此时还没有写入工程。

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
