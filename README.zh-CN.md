<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/front/chat2pcb-dark.svg">
    <img src="docs/assets/front/chat2pcb-light.svg" alt="Chat2PCB" width="382">
  </picture>
</p>

<h3 align="center">跟 AI 说清电路需求，在嘉立创 EDA 专业版里继续编辑原理图和 PCB。</h3>

<p align="center">
  <a href="https://aning0922.github.io/chat2pcb/?lang=zh" title="交互演示">
    <picture>
      <source media="(max-width: 560px)" srcset="docs/assets/front/panel-mobile-zh.webp">
      <img src="docs/assets/front/panel-zh.webp" alt="ATtiny404 示意装配和两层走线。板框 60 × 46 mm，上边接 I²C 传感器，下边接 SPI 屏幕。" width="100%">
    </picture>
  </a>
</p>

<p align="center">
  <strong>ATtiny404</strong> &nbsp;·&nbsp; <a href="examples/design-board/panel.json">需求</a> &nbsp;→&nbsp; <a href="docs/assets/boards/panel-schematic.png">原理图</a> &nbsp;→&nbsp; <a href="docs/assets/boards/panel-pcb.png">PCB</a><br>
  <sub>按贴片坐标与 Gerber 渲染。重开工程后 58 个引脚全部匹配，尚未做实物验证。</sub>
</p>

<p align="center">
  <strong><a href="https://aning0922.github.io/chat2pcb/?lang=zh">交互演示</a></strong> &nbsp;·&nbsp; <a href="https://github.com/aning0922/chat2pcb/releases/download/v0.12.0-alpha.3/chat2pcb-0.12.0-alpha.3-runtime.zip">下载预览版</a> &nbsp;·&nbsp; <a href="#快速开始">快速开始</a> &nbsp;·&nbsp; <a href="README.md">English</a>
</p>

<p align="center">用 <a href="#接入助手"><strong>Codex、Claude Code 或 DeepSeek Harness</strong></a> 说明板框尺寸和接口位置。先离线核对引脚和电流预算，再生成原理图、布线并复核打样文件。目前支持<a href="#示例图库">部分低压双层板</a>。</p>

## 跟着一根时钟线看完整流程

原理图里的 SCK 从主控 U1 的 13 脚接到屏幕接口 J4 的 2 脚。看它怎样从顶层穿过一个过孔，在底层走到屏幕接口，全长 **15.62 mm**。

<p align="center">
  <a href="https://aning0922.github.io/chat2pcb/?lang=zh" title="交互演示">
    <picture>
      <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/front/panel-demo-zh-still.webp">
      <img width="100%" src="docs/assets/front/panel-demo-zh.webp" alt="ATtiny404 从需求到打样资料的六步回放，SCK 从 U1.13 经一个过孔连到 J4.2。">
    </picture>
  </a>
</p>

[点选焊盘或走线，逐条查看 17 个网络](https://aning0922.github.io/chat2pcb/?lang=zh#inspect)。这段 18 秒动画根据示例的原生图纸和重开后的布线数据制作，实际设计用时更长。查看[静态走线图](docs/assets/front/panel-demo-zh-still.webp)或[完整复核过程](docs/validation.md#board-gallery)。

## 快速开始

在 macOS 上试算上图中的 **ATtiny404 面板**。安装 **Node.js 20 或更新版本**，完整解压[运行包](https://github.com/aning0922/chat2pcb/releases/tag/v0.12.0-alpha.3)，在解压目录打开终端。以下命令可以离线运行，无需编辑器、账号或 AI 助手。

```sh
./jlc-eda design-board examples/design-board/panel.json
```

看到 `"status": "planned"` 表示试算完成。工具选出了 **ATtiny404**，电流预算为 **70.2 mA**。在 `plan.nodes` 中找到 `SCK`，可以看到屏幕时钟线连接 `U1.13` 和 `J4.2`。这一步还没有写入工程。

<details>
<summary>从源码构建，或先试一个简单电路</summary>

如果下载的是源码包或通过 Git 克隆了仓库，请先在仓库根目录安装锁定的依赖并构建。运行包用户可以跳过。

```sh
npm ci --ignore-scripts
npm run build
```

如果想从无源电路开始，可以试算[目标截止频率为 1.6 kHz 的低通滤波板](examples/design-board/filter.json)。

```sh
./jlc-eda design-board examples/design-board/filter.json
```

按示例给出的信号源与负载条件，工具选出 10 kΩ 和 10 nF。复制一份需求，修改 `brief.circuit.targetHz`，再看 `plan.metrics.poleHz` 里的预计频率范围怎样变化。

</details>

## 接入助手

选择一个已安装的客户端。去掉 `--apply` 可先预览配置。启动器把各自的配置保存在 `~/.jlc-eda/clients`，只在新会话中加载选中的一份。

| 客户端 | 生成或更新配置 | 启动会话 |
| --- | --- | --- |
| Codex CLI | `./jlc-eda setup codex --apply` | `./jlc-eda start codex` |
| Claude Code | `./jlc-eda setup claude --apply` | `./jlc-eda start claude` |
| DeepSeek Harness | `./jlc-eda setup dsh --apply` | `./jlc-eda start dsh` |

**想从零画板**，请使用可以运行终端命令的助手。在 Chat2PCB 目录启动会话后，可以这样说。

> 参考 `examples/design-board/panel.json`，做一块 3.3 V 控制板，最大 60 × 46 mm。上边接 I²C 传感器和下载器，下边接 SPI 屏和状态灯。左边进电，右边留串口和按键。缺什么电气条件先问我，先离线试算，给我看引脚表和电流预算。

**想检查已有工程**，在 macOS 上打开嘉立创 EDA 专业版，把工程路径和下面的只读请求交给助手。

> 先调用 `jlc_eda_doctor`。用检查副本打开我的工程，逐脚核对原理图网络与 PCB 焊盘，列出不一致的地方。完成后关闭副本，保留原件。

其他 MCP 客户端可通过 stdio 启动 `jlc-eda` 的绝对路径，参数为 `mcp`。操作工程前，自检应显示版本 `0.12.0-alpha.3`、37 个工具和 `editorConnected: true`。[工具调用与异常恢复](docs/mcp.zh-CN.md) · [功能与限制](docs/development-status.md)

## 生成面板工程

**完整布线目前需要 Apple 芯片 Mac**、嘉立创 EDA 专业版及官方 CLI、器件库访问权限、已关闭的空白 `.eprj2` 模板、指定版本的求解器和 Python 制造复核依赖。配置步骤见[从需求到可复验工程](QUICKSTART.md#从需求到可复验工程)。示例限低压信号板。

| 操作 | 查看结果 |
| --- | --- |
| `plan` | 离线核对器件选型、引脚分配和电流预算。 |
| `source` | 在新工程中查看原理图和未布线的 PCB，打开 `source.html` 核对料号和封装。 |
| `run` | 打开 `result.html` 查看选中的布局、可编辑工程、Gerber、NC 钻孔、BOM 和贴片坐标。 |

两条 I²C 信号线到 J3 都没有换层。

| ATtiny404 原理图 | PCB 布线图 |
| :---: | :---: |
| ![ATtiny404 原理图原生导出](docs/assets/boards/panel-schematic.png) | ![ATtiny404 双层布线与铺地](docs/assets/boards/panel-pcb.png) |

点击图片可看嘉立创 EDA 专业版导出的原图。保存并重新打开工程后，**58 个引脚**的网络与 PCB 焊盘逐一匹配，**待连和严格 DRC 错误均为 0**。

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

## 示例图库

| ATtiny404<br>双总线面板 | CH32V003<br>采集板 | ATtiny1604<br>共用 I²C |
| :---: | :---: | :---: |
| ![ATtiny404 · 双总线面板 装配渲染](docs/assets/boards/panel-assembly.jpg) | ![CH32V003 · 采集板 装配渲染](docs/assets/boards/riscv-assembly.jpg) | ![ATtiny1604 · 共用 I²C 装配渲染](docs/assets/boards/shared-assembly.jpg) |
| 60×46 mm<br>18 个器件 | 56×42 mm<br>16 个器件 | 54×40 mm<br>16 个器件 |
| [需求文件](examples/design-board/panel.json)<br>[原理图](docs/assets/boards/panel-schematic.png)／[PCB](docs/assets/boards/panel-pcb.png) | [需求文件](examples/design-board/riscv.json)<br>[原理图](docs/assets/boards/riscv-schematic.png)／[PCB](docs/assets/boards/riscv-pcb.png) | [需求文件](examples/design-board/shared.json)<br>[原理图](docs/assets/boards/shared-schematic.png)／[PCB](docs/assets/boards/shared-pcb.png) |

*点击需求文件可查看试算输入，点击图纸可放大查看原生导出图。装配图根据实际贴片坐标与制造文件渲染，器件外形简化，板色仅作示意。*

## 同一块板，少用两个过孔

ATtiny1604 板上的传感器和屏幕共用一条 I²C 总线。保持所有器件位置不变，调整走线后，SDA 从 U1 到 J3 全程走顶层。图中虚线是两个接口之间的底层走线。

![相同比例下的两版 I²C 走线。SDA 少了两个过孔，SCL 的参考地覆盖率从 65.7% 提高到 88.4%。](docs/assets/shared-routing.svg)

整板走线增加了 **2.08 mm**，时钟线在另一层的接地铜覆盖率从 **65.7% 提高到 88.4%**。实际信号质量还需上板测试。[查看测量方法](docs/validation.md#routing-example)

## 打样前检查

打开 `delivery/trial.eprj2` 可以继续编辑。在 `verification.json` 里核对网表、铜连接、设计规则和制造层。`verified` 只对当次保存的工程有效，改版后需要重新验证。

- **支持范围** · 部分双层主控板、传感器和屏幕接口板、[低通滤波](examples/design-board/filter.json)、[分压](examples/design-board/divider.json)及[外接热敏电阻](examples/design-board/ntc.json)电路。
- **暂不支持** · 通用多层板自动生成、市电电路和电机功率级。
- **实物待核** · 插拔空间、极性、装配方向、固件和电气表现。工具不会代下单。

## 升级

先在旧版完成未决任务，再把新版解压到新目录，重新生成配置并重启助手。可用 `./jlc-eda status` 检查过期配置。从 CopperBrief 或 codex-jlc-eda 升级时，原有的 `./jlc-eda` 命令、插件 ID 和 MCP 工具名保持不变。[版本记录](CHANGELOG.md)

## 参与贡献

如果某个约束让试算结果偏离预期，欢迎用最小虚构需求、预期行为和版本号[提交问题](https://github.com/aning0922/chat2pcb/issues/new/choose)。[本地测试与贡献指南](CONTRIBUTING.md) · [路线图](docs/roadmap.md)

工具结果可能传给 AI 服务商，查料可能访问嘉立创服务。请勿在公开反馈中附私人电路和完整日志。[私密报告安全问题](SECURITY.md)。

[MIT 许可](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.txt) · [图片与模型来源](docs/sources-and-licenses.md) · 本项目由社区独立维护。
