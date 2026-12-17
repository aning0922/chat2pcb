# CopperBrief · DIY 小板助手 · 第一次使用

运行包在解压根目录执行命令，中文说明也可从 `plugins/jlc-eda/README.zh-CN.md` 进入。后文的知识库复核是可选独立流程，未附带研究包，无须该包即可运行下方的普通试算与完整设计。

在 macOS 安装 Node.js 20 或更新版本、嘉立创 EDA 专业版以及你常用的一个助手。保留整个运行目录。右键解压后的文件夹，选择在此处打开终端。源码包需要先执行 `npm ci` 和 `npm run build`。

## 1　先看环境

```sh
./jlc-eda doctor
./jlc-eda example
```

`editorConnected` 为 false 时打开嘉立创专业版，等主窗口就绪后再运行自检。自定义路径分别使用 `JLC_EDA_NODE_PATH` 和 `JLCEDA_CLI_PATH` 指向可执行文件。缺少可选的 easyeda 引擎时可以继续检查工程。自检通过只说明连接正常，首板交付另行验收。

macOS 上默认使用桌面用户的临时目录连接编辑器，助手仍有各自的工作临时目录。只有手动更换过编辑器临时目录时，才需要把 `JLCEDA_EDITOR_TMPDIR` 设为同一个绝对路径，再重新生成配置。

## 2　选一个助手

| 助手 | 生成或更新专用配置 | 启动新会话 |
|---|---|---|
| Codex CLI | `./jlc-eda setup codex --apply` | `./jlc-eda start codex` |
| Claude Code | `./jlc-eda setup claude --apply` | `./jlc-eda start claude` |
| DeepSeek Harness | `./jlc-eda setup dsh --apply` | `./jlc-eda start dsh` |

默认配置在 `~/.jlc-eda/clients`。去掉 `--apply` 可先预览。可以设置 `JLC_EDA_CONFIG_DIR` 选择独立目录。启动命令只给本次会话加载配置，原有助手配置保持不变。在自己的项目文件夹也能用启动器的绝对路径。已有同名插件时请只启用一份。

请在新会话中输入下面这句话。

> 调用 jlc_eda_doctor，报告实际版本、工具数量与编辑器连接状态。先别打开工程。

核对返回版本与 `./jlc-eda --version`，工具数应为 37。换目录或换版本时，等原任务结束，从新目录重新生成所选助手的配置并重启。`./jlc-eda status` 查看配置状态。用 `./jlc-eda remove claude --apply` 移除 Claude 专用配置，其他两端各自独立。手工修改过的配置保留，换用空配置目录即可。

## 从功能需求生成新板

打开 [中文新建向导](examples/design-board/start.html)，选择功能、填入工况并选择板边。将保存的 `board.json` 放到解压目录，在该目录执行 `./jlc-eda design-board board.json`。表单在本地运行，不会自动启动编辑器。

### 自由组合与真实铺铜反馈

打开 [中文向导](examples/design-board/start.html)，在主控外设板的“自由组合”里勾选功能。输入实际的外部总电流、地址、线束总电容以及每个接口所在板边。只勾选按键和灯口也可以。闲置引脚会分组引出，安排在有余量的板边。选择不同功能后需要重填输出目录。完整模式下，先查看接线表、预算、位号和真实料号，再用生成的副本继续工作。

```sh
./jlc-eda design-board examples/design-board/panel.json
```

**主控选择**　同时输入所需程序空间和 SRAM 下限。SRAM 为 0 表示未指明。自动模式按下表顺序选择同时满足容量、复用和引脚需求的 AVR。RISC-V 需在自由组合中手动选择，避免更换固件平台和下载器。请计入屏幕缓冲、通信缓冲、全局变量、栈和中断余量。两个容量只能用于初筛，最终应编译并实测。

| 主控 | 封装 | Flash | SRAM | 参考 |
|---|---|---|---|---|
| ATtiny202 | SOIC-8 | 2 KB | 128 B | [引脚与存储器](https://ww1.microchip.com/downloads/aemDocuments/documents/MCU08/ProductDocuments/DataSheets/ATtiny202-204-402-404-406-DataSheet-DS40002318A.pdf) |
| ATtiny402 | SOIC-8 | 4 KB | 256 B | 同上 |
| ATtiny404 | SOIC-14 | 4 KB | 256 B | 同上 |
| ATtiny804 | SOIC-14 | 8 KB | 512 B | [封装、复用和时钟](https://ww1.microchip.com/downloads/en/DeviceDoc/ATtiny804-06-07-1604-06-07-DataSheet-DS40002312A.pdf) |
| ATtiny1604 | SOIC-14 | 16 KB | 1024 B | 同上 |
| CH32V003F4P6 | TSSOP-20 | 16 KB | 2048 B | [沁恒手册](https://www.wch.cn/downloads/CH32V003DS0_PDF.html) · [C5187096](https://www.lcsc.com/product-detail/C5187096.html) |

**[RISC-V 采集显示板](examples/design-board/riscv.json)**　从这里开始可调整板框、外设、板边和容量。仅接 3.3 V 外设，按 24 MHz 内部时钟估算分频。默认 100 kHz I²C 和 750 kHz SPI，连接前核对实测时钟。空闲端口按五或六个信号加一个地分组。五项功能全开且屏幕与传感器共用 I²C 时需要九组排针，超出八组上限。可保留两件 I²C 外设并关闭一项其它功能。

- 按 [CH32V003DS0 V1.7 第 2、3 章](https://atta.szlcsc.com/upload/public/pdf/source/20250604/86DFE64B14CD7099775DB96D45CE90A6.pdf) 核对 VDD 为第 9 脚、VSS 为第 7 脚。C1 近端去耦 100 nF，C4 接 NRST 到地 100 nF，内部弱上拉按 35 kΩ 下限计入拉低电流。J6 按 1 至 4 脚依次为电平参考、SWIO、地和 NRST。保留 PD1 下载、PD7 外部复位，HSI 保持开启。核对选项字节、下载器和复位波形后实测，不向电平参考脚送电。
- 默认 PC1/PC2 接 SDA/SCL，PD5/PD6 接 TX/RX。SPI 用 PC5/PC6/PC7 接 SCK/MOSI/MISO，PC1 同时是 NSS，固件须使用软件 NSS 管理、内部 NSS 高电平，PC3 单独控制低有效片选，PC4 控制 D/C。按键和指示灯启用时分别使用 PD4 和 PD0。
- 组合板上的同面去耦若遇电源与地脚间夹有信号脚且两脚中心距不超过 1.6 mm，优先保留两段同层直连。首轮无解时允许用普通试布量取方向，重新布局后仍须通过零过孔去耦检查才允许写入。实摆再比较多种网格。

14 脚主控保留 PA0 作为 UPDI，默认 PB1 与 PB0 接 SDA 和 SCL，PB2 与 PB3 接 TX 和 RX，PA1、PA2、PA3 接 MOSI、MISO、SCK。8 脚型号的 I²C 与 SPI 数据脚共用 PA1 和 PA2。SPI 片选为软件控制，8 脚型号用 PA6，14 脚型号用 PA4。屏幕 D/C 分别用 PA7 和 PA5。目标外设时钟按 10 MHz 计算。核实固件时钟源、分频与引脚复用。

- [咖啡机共线 I²C](examples/design-board/shared.json) 使用 5 V 输入，两个外设地址不同，整条总线共用一对上拉。704 B 的 SRAM 下限使 ATtiny804 容量不足，工具会选 ATtiny1604。
- [磨豆机 SPI 显示](examples/design-board/status.json) 使用外部稳压 3.3 V，需要至少 6 KB Flash 和 320 B SRAM，可选 ATtiny804。

| 可选功能 | 自由组合时的接法 | 软件检查与实物待办 |
|---|---|---|
| 传感器 J3 | 3.3 V、SDA、SCL、GND | 使用外部 I²C 模块，填写 7 位十进制地址。地址与屏幕不能相同 |
| 显示 J4 | I²C 或 SPI，详见结果的脚号表 | 共线时上拉和电容按全段计算。SPI 屏须有独立 D/C 和自身复位，若屏幕无读回则 MISO 不接外设 |
| 按键 J5 | KEY 和 GND，常开干接点 | R4 为 10 kΩ 上拉，固件消抖 |
| 串口 J2 | 3.3 V TX、RX、GND | 收发交叉。短线连接，核实际波特率、时钟与复用 |
| 状态灯 J7 | LEDA 接正极，LEDK 接负极 | 板上 [AO3400A](https://www.aosmd.com/sites/default/files/res/datasheets/AO3400A.pdf) 低侧开关，1 kΩ 限流。计入短接与栅极瞬态预算，亮度、有效栅压、极性和温升需实测 |

仅做低压信号板。传感器、屏幕、按键和指示灯为外部器件。禁止将灯口直接用于电机、加热器或继电器线圈。J1 是唯一电源输入，J6 在 AVR 上保留 UPDI，在 CH32V003 上保留 SWIO 和复位。地址采用 [普通 7 位地址范围](https://ww1.microchip.com/downloads/jp/DeviceDoc/jp021480.pdf#page=33) 8～119。SPI 使用软件片选，按主控手册配置主机及 SS 检测，不得占用下载脚。

**分批布线**　自由组合先对整板全部连线试布并检查。需要超过 32 条连接时，按完整网络分批，每批不超过 32 条，前一批写入后回读。共享分支优先，延后网络须证明分批产生的几何与全网预检一致。不能证明时会停在副本并报告原因。输出目录中保留各批回执。检查所有支路、真实制造图和 NC 后才通过软件复验。单个候选未试通只表示在搜索预算内没有求得结果。

**按实铜重布**　适用于由 design-board 完成并保留全部记录的 busBoard 主控板，要求同步工程未预先布线。向导中选“完整设计并按实铜调位复验”可从空白工程完成两个阶段。先核对基础设计，再用它的原始无铜工程派生一个独立候选。比较页位于 `feedback/comparison.html`，以响应中的 `board` 确认选中工程。已有 dev.47 或同版完整设计可另存以下需求，仅执行第二阶段。

```json
{
  "action": "refine",
  "designDirectory": "/work/completed",
  "outputDirectory": "/work/second-layout",
  "priority": ["SCK"]
}
```

`priority` 可省略，最多八个实际信号名。计算先核对原件、回执和两份制造图的哈希，再按实测接地路径、预计值的差距和换层数选择接口。朝该侧小步移动，试多个主控角度。比较目标网络和整板的加权代价，越小越好。对去耦、稳压与栅极局部回路设置退步限制。总线长增加不得超过 10%，新增过孔不超过两个，另保护 SCK、SDA、SCL 和指定网络。上述是择优策略。原件始终保留。若定位到代价、实铜或证据异常，需检查比较页或中止原因。重试必须使用相同请求和目录，未确认的写入不会自动重发。

对带板载稳压的外设板，未指定重点信号且储能至去耦的实铜往返长超过板框对角线的 1.5 倍时，固定所有排针，分别平移主控与去耦组、稳压器与输入输出电容组。试走直接馈电或同步保留回地端点，仍须覆盖完整网表。不同连接树和步长在同一姿态下先比较，保留每个姿态的最优试布。入口加馈电的总长也必须缩短，防止把绕行转移到另一端。若希望优先改善总线，显式填写 `priority`。

**局部补地与减孔**　试布读取当前工程的铺铜间距矩阵和板边退距。普通线距与铺铜规则分别保留，铺铜遇到不同类别间距时取较保守的上界。实摆会请求多种步长。对靠近信号换层孔、仍能双面接地的位置，尝试移动既有地孔，只改一条允许调整的接地支路，不增加总孔数。距离为孔中心的几何距离，不能替代电流、阻抗和 EMI 测量。

没有显式指定重点网时，较长的板载稳压馈电优先。其余组合板有至少 12 颗过孔、存在至少换层两次的支路时尝试减孔。按实铜支路中的换层次数与距离选择普通电阻，比较旋转 180° 以及主控和去耦的成组平移、供电树变化。原接口和锁定件保持。减孔版要求整板孔数确实下降，储能供电、入口、栅极下拉的局部代价不退步。单个换层按 3 mm 加权，只用于排序。保护编程口的正向信号过孔数、长度和信号加回地的加权总长，后者允许最多增加 5% 加 0.1 mm。具体换层、线长和原生参考地均保留供复核。

所有候选在落线前均未过筛时，若能证明只做了已关闭的只读捕获并有完整原版证据，响应为 `retained`，不产生第二份成品。任一未知写入仍须停止复验、保留现场。已得到两版实铜时，看 `feedback.selected` 与选中的 `board`。

**同网分叉**　当组合板的所有常规步长都没有可写方案、同网并行接点有风险时，可以保留已指定的干线，让同一焊盘、同层同宽、没有换层且未受距离约束的普通分支共用至多 120 mil 的起始段。对可能丢失的 0.1 mil 短段，拟合原始焊盘或换层点之间的水平、垂直与 45° 走线。拟合前后各段端点到另一组线段偏差上限为 0.1 mil。要求去重后实铜更短，保持支路的电气端点和整板过孔数不变，独立检查、整板拆线预检、分批写入检查均生效。若原生首批实际创建与回读几何不一致，工具中断写入。仅当错误是单一覆盖差异、原工程保持、无其他未决动作、能严格绑定并保存该隐藏副本时，以 `batch_readback_mismatch` 保全和重开核对后关闭。始终记为失败。可在 `route/joint/joint.json` 查看 `fanoutReview`。

**从实际走线选择调位方向**

```json
{"action":"explore","designDirectory":"/local/design","priority":["SCK"],"route":true,"motion":{"strategy":"joint","locks":[]}}
```

先检查指定网络是否存在，也可省略 `priority`。联合模式保留原位作为对照，沿已测去回移动主控及其关联阻容，比较四个朝向。再按实际线长、过孔和重点网络选择独立阻容，联合试布不同位置、朝向与对称两脚贴片的背面投影。接口、锁定、避让范围与距离约束继续生效。不要同时指定 `moves`。背面比较列在 `sideTrials`，只用于评估，缺少背面净空、独立面别实测和装配依据时不能写入。异形、不对称或带孔封装不做背面投影。

使用相同的设计目录、优先网络和运动约束，把 `action` 设为 `refine`，去掉 `route` 并增加新 `outputDirectory`，从已同步原始工程派生隐藏副本，按原面候选重新试布。打开 `comparison.html` 核对最终位姿、试算结果和选案。候选未达到目标会保留原版。

**比较功能组摆位**　在 `design-board` 中使用 `explore` 可只读试摆，不新建或写入工程。使用 `inspect` 的 groups 查看锚点（anchor）。传入 `route: true` 还会调用已验证的本地求解器和 CAM 试布。下面的需求比较保持原位及平移、旋转，可以先在副本试算。

```json
{"action":"explore","designDirectory":"/absolute/path/to/design","priority":["SCL"],
 "motion":{"limits":[{"ref":"U1","dxMM":3,"dyMM":3,"turns":[0,90]}],
 "moves":[{"anchor":"U1"},{"anchor":"U1","dxMM":1.5,"turn":90}]}}
```

`motion` 为显式约束，也可用于 `refine`。接口位置、角度和板面固定，`locks` 可追加位号。活动范围按原位沿 X 和 Y 分别限制，正向为右和上，旋转为相对原角度的逆时针度数。禁放区 `keepouts` 按 id、x、y、width、height 给出器件禁止占用的矩形，原点为左上角，不代替走线禁区。功能组随锚点刚性移动。未提供 `motion` 的原生调位命令保持原有逻辑。几何检查合格后还须试布和重开验收。

### 独立评价和历史对照（可选）

新建、试布、回退和选案都可以照常使用。需要第二份意见时，可用[独立复核向导](examples/design-board/review.html)，也可以另存下面任一请求为 `audit.json`，运行 `./jlc-eda design-board audit.json`。将示例路径替换为绝对路径。报告目录须在所有输入工程外，父目录已存在，末级目录尚未建立。

```json
{"action":"review","knowledgeKit":"/local/PCB-K45-local.zip","designDirectory":"/local/finished/design","outputDirectory":"/local/reports/audit-01"}
```

`review` 只读本工具保存完整回执的双层 `busBoard`。初版会做单板评价，缺少候选时不作优劣判断。指定调位版时自动找到原版。保留原始目录和文件名，程序会复核网表、物料、板框、位姿、实铜、严格 DRC、重开制造包和钻孔。历史未采用版只供比较，不能转为设计起点。dev.48 存档可能因后续新增下载口检查而出现分歧，报告并列当时选择与当前复算。

```json
{"action":"replay","knowledgeKit":"/local/PCB-K45-local.zip","outputDirectory":"/local/reports/replay-01"}
```

`replay` 复算冻结的 10 组试布比较与研发组指标，检查 225 个回路的跨项目检索。它只读取本地档案，不重新打开编辑器。外部 K5.1 本地包单独交付，工具核对固定的 SHA-256 和内部清单，不接收自定义脚本或自动下载。需要本机 uv 的 Python 3.12 离线环境，缓存中须有 gerbonara 1.6.3、shapely 2.2.0、numpy 2.5.5 和 scipy 1.18.1。

打开新目录下的 `review.html`。完整指纹、各项量测、去回路径、参照和建议见 `review.json`。缺证、未知和没有测量对象的项目不算通过。参考地投影仅描述几何覆盖，地铜上的可行路径不能证明实际电流分布。接口移动、同孔往返和得失并存的情况分别列明。建议仅供人复查，不会回写原板、触发下一次试布、更改选案或批准生产。

### 局部重布与复验

[复核向导](examples/design-board/review.html)也能生成以下请求。每次保存一个请求为 `audit.json`，运行 `./jlc-eda design-board audit.json`。需要设置上文的 `JLCEDA_PLACEMENT_ENGINE`。已有设计和报告请保留原路径。

**第一步　离线试算**

```json
{"action":"advise","knowledgeKit":"/local/PCB-K45-local.zip","designDirectory":"/local/finished/design","outputDirectory":"/local/reports/trials"}
```

只读取完整回执的双层主控外设板，自动定位有证据的同面两端信号多次换层。可传入可选字段 `net` 选择待核的网络。只选一个目标，固定全部位置、角度、板面、接口、线宽和规则。先尝试单条同层出线。空间不足时一次最多配合一条普通 VDD 或 VIN 供电支路，不动受保护的去耦、入口、地和其他信号。其余建议单列，不自动移动元件。

打开 `advice.html` 核对端点、局部去回、布线孔、间距与缺口。最多保存 48 个不同的候选。估计铺铜不代表实测结果，搜索未找到合格候选不能证明没有解。

**可选的供电与回地试验**

```json
{"action":"advise","goal":"power","knowledgeKit":"/local/PCB-K45-local.zip","designDirectory":"/local/design","outputDirectory":"/local/reports/rail"}
```

工具从已验收的功能回路提取储能、去耦、驱动地脚和主控地脚，在原网表内改接一条非保护支路。保持元件位姿和其他支路，重新验证整网。无外部驱动时复核馈电与主控旁路。此模式不接受 `net`。用下方复验命令，把 `adviceDirectory` 指向刚生成的供电试算目录，只复验预筛首选一组。复验后打开 `power.html` 逐条选择地铜回程，同步比较两份工程的顶层、底层和去回长度。未产生试验副本时查看 `comparison.html`。

专用评价允许最多增加两个整板过孔和 5% 线长。地铜可行回程逐条比较长度及计入换层后的代价，均不允许超过原值 0.01，换层每次计 3 mm。整板过孔每个计 6 mm。代价只用于相同端点与规则下的择优。主控旁路、稳压器、入口和其它网络参考地均受保护。默认的减孔试验仍禁止新增回程换层，超限会在写前被剔除。

**可选的信号参考地试验**

```json
{"action":"advise","goal":"reference","knowledgeKit":"/local/PCB-K45-local.zip","designDirectory":"/local/design","outputDirectory":"/local/reports/buses"}
```

在工具生成的双层主控外设板上，按重开的相反铜层检查 SPI、片选、显示控制、I²C、串口。最大直线段投影缺口超过 3 mm 或覆盖率低于 75% 时，自动尝试组合布线、调整出线与局部跨层。位置、器件、网表与供电保持不动，最多复验一组。将下一步的 `adviceDirectory` 指到本轮试算目录。比较页按信号展示原版和副本的实际总缺口、覆盖、分段最大缺口、线长变化和通孔接触层。通孔只有经 NC 镀孔位置、两面孔环和进入孔壁附近的铜线共同核实才计入。

禁止通过延长走线虚增覆盖率，限制总线长增量为 5%，不增加过孔，分别保护其它网络最长缺口、局部供电与回程。筛查与几何比较不保证阻抗、波形或时序。新试算沿用 `goal` 字段，未指定时使用默认的减孔目标。

**第二步　隐藏副本复验**

```json
{"action":"test-advice","knowledgeKit":"/local/PCB-K45-local.zip","adviceDirectory":"/local/reports/trials"}
```

此步会写入新副本。要求专业版已连接。工具重新验证独立评价、原始选案和候选图形，只对有明确驱动去回端点的任务进行原生试验。当前自动追踪支持主控引脚经串联电阻到单个 NMOS 栅极、源极回主控地的低压驱动回路。目标地脚不唯一或证据不足时保留原工程。地铜路径只说明几何可达。

默认减孔模式按预筛顺序最多实测六组。每组从同一份已关闭的空布线来源重新派生，在独立目录重建原布局与候选走线，校验保护铜线、严格 DRC、重开结果、Gerber 和 NC 钻孔。可加 `candidate` 正整数组号单试已入围的一组，此时仅产生这组的试验记录。再次运行完整请求会复用已核验的完整记录。未完成的写入要先查回执，不可改名重发。

**第三步　查看实测选择**

全部指定组完成后打开 `comparison.html`。先检查目标换层、去耦、供电、回地、其它网络缺口等硬条件，再按实际走线和回路成本比较。回退时仍指向原工程。选中副本也不修改原目录。需要再次核算或在所有副本完成后重建丢失的报告时可单独运行下列请求，它不会启动编辑器。

```json
{"action":"select-advice","knowledgeKit":"/local/PCB-K45-local.zip","adviceDirectory":"/local/reports/trials"}
```

若派生丝印副本时打开请求已返回隐藏会话，但路径暂时无法核准，工具会用同一会话的只读身份记录核实原文件。只在尚未开始丝印修改、来源与副本一致时支持用原请求继续。无法证实身份或已有未知写入时会停止，保留工作目录与首次异常回执。

向导、评价报告和工程回执只供本机使用。只有通过整轮复验且实际被选用的试验副本可作后续设计起点。

**导出重开量测**　将下列请求另存为 `inspect.json`，在本地运行 `./jlc-eda design-board inspect.json`。适用于保留完整回执的双层 `busBoard` 设计目录，支持初版及自动比较后采用的调位目录。需要保留原始目录、原版和无铜工程。单独的工程文件或裁剪过的示例包无法代替这些回执。

```json
{"action":"inspect","designDirectory":"/absolute/path/to/design"}
```

此命令只读复算，不调用编辑器。使用完整设计所需的本地 CAM 环境。返回 `review`，格式为 `diy.board-review/v1`。原点在板框左上角，单位为 mm，向下为负。包含板框、网表、规则、材料与接口的独立摘要，器件、逐脚坐标、实线、过孔、供电与回地、NC 和两次制造图的绑定。供外部评价器使用，不能作为写入授权或硬件验收。导出前注意工程数据的私密性。

**查看工程评价**　完整外设板设计在输出目录写入 `quality.html` 和 `quality.json`，命令返回 `qualityReport` 与 `quality`。在自动优化模式下请打开 `feedback/quality.html`。页面先列选用版本，然后列另一版，原工程的板图和验收记录保持不变。分支长度可能共用一段铜，逐网线长和整板线长按原生图元去重统计。点击「同层并行与扇出」及「引脚出线与换层孔」查看两线同层最长单段重叠、边距、引脚起始线段及过孔坐标。折算回地取实际地铜和钻孔的一条可达路径。软件没有求电流分布、阻抗或实际线束负载。

参考地覆盖低于 75% 或单段缺口大于 3 mm 提醒排查总线。命令返回的 `referenceReview` 按选用工程的 SHA256 绑定重开实铜，列出已查信号和超出提示值的信号，包含 UPDI、SWIO 和 NRST。保留原版时以原版为准。`expectedGapMm` 只作预测对照。返回的 `returns` 区分一条地铜路径的换层次数、实际匹配的不同地孔以及重复到访。未匹配到唯一地孔的换层另列，可包含通孔焊盘。未计算新工程评价时该项为 null。显式走线在顶面经过地孔铜环时可以保持同层。地铜寻路也可能用该孔换层再返回，这两项不能相加。同边排针中心退距差超过 0.25 mm 或轴向不同会提示复查。数值只用于定位问题，择优使用前文的相对退步边界。封装外框仅反映二维图元，插头、引线方向、安装高度、外壳和插拔空间按实物另验。

### 原有三种主控外设预设

选择「主控 · 传感器与 SPI 外设」，先确定总线需求，再按实际供电、容量、接口和温度修改。设计结果包含板上控制器和排针，板外模块、线束和固件需要另备。以下命令只做离线试算。

```sh
./jlc-eda design-board examples/design-board/sensor.json
./jlc-eda design-board examples/design-board/hub.json
./jlc-eda design-board examples/design-board/spi.json
```

| 需求示例 | 默认匹配 | 端口与供电 |
|---|---|---|
| 咖啡机数字传感器 | ATtiny402，4 KB | 5 V 输入，板载 MCP1700，I²C、串口、模拟输入 |
| 烘豆机双总线采集 | ATtiny404，4 KB | 外部 3.3 V，I²C、SPI、串口和 3 根 IO |
| 磨豆机 SPI 扩展 | ATtiny202，2 KB | 5 V 输入，板载 MCP1700，SPI 和事件输入 |

**怎样选择**　`busBoard` 面向双层矩形小板，宽 40～90 mm、高 32～70 mm。主控选自动时，双总线使用 14 脚型号。单总线先尝试能满足存储容量的 8 脚型号，容量不足时可选 14 脚型号。也可明确指定。8 脚型号的 PA1、PA2 会被两条总线共同占用，不能按本模板同时接入。要求的存储容量只作为初筛，编译产物、启动代码和 RAM 使用仍须核对。[主控手册的端口复用和电气章节](https://ww1.microchip.com/downloads/aemDocuments/documents/MCU08/ProductDocuments/DataSheets/ATtiny202-204-402-404-406-DataSheet-DS40002318A.pdf)

**怎样接线**　按结果页上的实际针序和封装 1 脚标识接线。板上 IO 均为 3.3 V 逻辑，串口的收发交叉并共地。J1 仅接所选稳压电源，容差按 ±5% 核算。禁止从外部模块、下载器或两个电源同时供电。J6 的 VDD 只给下载器作电平参考。

| 位号 | 从 1 脚起的顺序 |
|---|---|
| J1 | VIN 或 VDD、GND |
| J2 | 有串口时为 TX、RX、GND。14 脚主控时为 TX、RX、PA7、PA6、PA5、GND |
| J3 | I²C 为 VDD、SDA、SCL、GND。14 脚不启用 I²C 时中间两脚保留为 PB1、PB0 |
| J4 | SPI 为 VDD、SCK、MISO、MOSI、CS_N、GND。14 脚不启用 SPI 时中间四脚保留为 PA3、PA2、PA1、PA4 |
| J5 | 单总线 8 脚型号提供 AIN3 或 READY、GND |
| J6 | VDD、UPDI、GND |

**工作条件**　填写所有板外模块同时工作时的峰值电流。模型预留 15 mA 给本板主控与 IO，再计上拉最坏值，设计预算设为 100 mA。板载 [MCP1700](https://ww1.microchip.com/downloads/aemDocuments/documents/APID/ProductDocuments/DataSheets/MCP1700-Data-Sheet-20001826F.pdf) 按 400 °C/W 的假设热阻、105 °C 的结温目标初筛。检查实际热阻、压差、瞬态和输入纹波。4.7 µF 为标称值，按偏压和温度核对实际容量及 ESR，稳压器输出端有效容量至少 1 µF。

- I²C 需计入连接器、全段线缆和器件输入电容。按 [TI 上拉计算](https://www.ti.com/lit/an/slva689a/slva689a.pdf) 估算 30%～70% 上升时间，100 与 400 kHz 分别以 1000 与 300 ns 为上限。按 0.4 V 低电平下最弱对端的灌电流能力核对。若外设已有上拉，只填写每线等效阻值，假定两线相同且偏差不超过 ±5%。不要为通过检查虚填外部电阻。
- SPI 使用默认引脚，按目标外设时钟 10 MHz 选择不超过输入上限的分频。CS_N 上拉。固件需配置主机模式、片选 GPIO、SS 检测以及外设要求的极性和相位。下载引脚保持 UPDI，外部事件输入和模拟输入没有额外信号调理。
- 未启用自由组合的三种预设仍按单批最多 32 条支路。14 脚同时选板上稳压和板上 I²C 上拉会超过当前上限。可用外部 3.3 V，已有外设上拉时也可按实填值。软件会在创建工程前拒绝无法完成的组合。

**怎样读结果**　按完整供电去回、器件朝向和实测焊盘比较试布。相邻层地铜连续性和接地端的预计路径会影响排序，SPI 时钟、数据和片选单独评价。带 SPI 的候选若另一个朝向的局部换层相同且评分相差不超过 8%，保留两个方向继续尝试。实板坐标使过孔间距不合格时，可按原规则改变搜索步长，所有候选重新检查。

完成后在 result.html 核对预测值与重开制造图测得的数值。回地通路按扣除钻孔的接地铜面检查，换层点需接触两面孔壁。投影不含板厚，通孔起点补偿至孔中心，仅用于几何比较。未证明绝对最短路线、信号完整性、噪声、载流或散热。若结果标为待复核，应先查看报告。

### 带主控测温板

切换到「主控 · 测温与状态灯」。先选咖啡机或烘豆机进风的示例工况，再按实际探头、工作温区、供电和接口修改。先离线试算可直接执行下列命令。

```sh
./jlc-eda design-board examples/design-board/coffee.json
./jlc-eda design-board examples/design-board/intake.json
```

`coffeeAux` 采用 [ATtiny402 的 8 针 SOIC 型号](https://ww1.microchip.com/downloads/aemDocuments/documents/MCU08/ProductDocuments/DataSheets/ATtiny202-204-402-404-406-DataSheet-DS40002318A.pdf) 和 [AO3400A](https://www.aosmd.com/sites/default/files/res/datasheets/AO3400A.pdf)。J1 使用单路外部稳压 5 V，输入偏差不超过 ±5%。本板没有市电接口、电源变换、隔离、反接或整机保护电路。只接低速状态指示灯，电机、继电器线圈、加热器和功率负载不适用。主控固件另行编写。请按以下脚号核对接线，使用板图中的 1 脚定位，不要按接口朝向猜测。

| 接口 | 从 1 脚开始 | 用途 |
|---|---|---|
| J1 | VDD、GND | 一路外部稳压 5 V |
| J2 | TX、RX、GND | 5 V 逻辑串口，交叉接收发，使用共同参考地。没有 RS-232 或电平转换 |
| J3 | NTC、GND | 板外两线探头，按实际 25 °C 电阻、B 值和探头功耗填写 |
| J4 | LEDA、LEDK | 指示灯正极、负极，低侧开关，已串限流电阻 |
| J5 | KEY、GND | 低压无源常开触点，闭合低电平 |
| J6 | VDD、UPDI、GND | 编程口。VDD 仅作电压参考，避免第二路供电 |

板宽 38～90 mm，板高 30～70 mm，双层矩形。可指定每个接口的板边，每边最多两只，具体朝向和位置由工具试算。按实际焊盘检查去耦两端、入口、采集和栅极距离。工具会尝试主控四个朝向，对整板已试通候选测量支路，再向走线代价高的接口方向移动并重布。候选总分仅用于比较。可在结果页查看调整前后代价及最终工程实际线长。

稳定时间按外部 RC 满幅阶跃降至半个 10 位最低有效位估算，按探头开路时的源阻抗上限筛选电容。按 VDD 为 ADC 参考估算理想码值。实物仍需检查采样保持、输入漏电、偏压降容、传感器容差、自热和校准。串口计算假定外设时钟已配置为 10 MHz，按正常异步 16 倍采样分频，实际时钟、烧录和通信需验证。指示灯只按短接电流上限筛选电阻，实际亮度取决于负载。开关管栅压仅按标称 5 V 手册工况估计。

### 无源信号板

也可按频率、分压比或探头条件生成低压双层板。先在解压后的目录试算，下列命令完全离线，不写入嘉立创工程。

```sh
./jlc-eda design-board examples/design-board/filter.json
./jlc-eda design-board examples/design-board/divider.json
./jlc-eda design-board examples/design-board/ntc.json
```

示例中的参数是试验工况。复制一个示例，编辑 `brief` 中的参数。尺寸为毫米，电阻为 Ω，电容为 nF。J1 和 J2 分别是输入或参考电源、输出，NTC 板另有 J3 探头口。每个排针 1 脚为信号或电源，2 脚为地。将 `board.input`、`board.output` 及可选 `board.probe` 设为互不相同的 `left`、`right`、`top`、`bottom`。打开 `testPoints` 可增加输入、输出和地的测试点。

| 示例 | 核心约束 | 仍需自行核实 |
|---|---|---|
| lowpass | 指定截止频率 targetHz、最小直流增益 minGain 和极点最大偏差 maxErrorPct | 真实源阻抗、负载与电容降容 |
| divider | 指定分压比 targetRatio、输入上限 maxInputV、输出上限 maxOutputV 和允许的比值偏差 | ADC 采样保持、异常输入和必要的保护 |
| ntc | 指定参考电压 referenceV、25 °C 阻值 r25Ohm、B 值 betaK、测温范围 rangeC 和探头允许功耗 maxProbeMW | 探头规格、标定、耗散常数和断线处理 |

滤波与分压按给定的源电阻上限和负载电阻下限计算。未填时分别采用 100 Ω 和 1 MΩ。分压默认 10 nF，NTC 默认 100 nF。以目录电阻 1% 和电容 10% 计算边界。NTC 模型假定参考源内阻可忽略，按 [Vishay 阻温资料](https://www.vishay.com/docs/29053/ntcappnote.pdf)的单一 B 值近似，负载为电阻，外接探头不包含在板上 BOM。接入真实 ADC 时另核采样条件，可参考 [TI 采样电路说明](https://www.ti.com/lit/an/sbaa338a/sbaa338a.pdf)。

### 从需求到可复验工程

要生成原理图与无铜 PCB，请把示例顶层 `action` 改为 `source`，在同层增加两个绝对路径。将 `blankTemplatePath` 设为自己从嘉立创专业版另存且已关闭的空白单页双层 .eprj2，将 `outputDirectory` 设为新目录，父目录须已存在。再次运行同一命令即可。程序强制隐藏，先按现场器件身份建立网表，再严格核对空白 PCB 并首次同步。创建完成后查看 `source.html` 和 `source.json`，此阶段尚未布线。

选择“完整设计与制造复验”或将顶层 `action` 设为 `run`，保留两个绝对路径。在同一版本、同一需求下，可以直接使用刚完成 `source` 的目录。也可以从空白模板一次生成全部结果。工具自动比较候选，选择完整通过试布的布局，在独立副本落线、双面铺地、复核丝印，必要时在下一份副本中只移动位号。完成后会从交付文件重新导出制造图层、钻孔和物料表。

```sh
export JLCEDA_PLACEMENT_ENGINE="/绝对路径/easyeda"
./jlc-eda design-board board.json
```

完整设计当前支持 Apple 芯片 Mac、Node.js 20 以上、已连接器件库的嘉立创专业版和另备的 easyeda-agent v1.26.1。写入前按 SHA-256 锁定已实测的求解器。复核依赖 `uv`，本地需有 Python 3.12、gerbonara 1.6.3 与 shapely 2.2.0 及脚本列出的依赖缓存。工具只在本机调用求解器和制造复核脚本，隐藏工程仍需编辑器正常运行。原理图查料需能访问器件库。

| 输出文件 | 用途 |
|---|---|
| `result.html` | 查看最终板图、候选取舍、实线、回地、物料和装配待办 |
| `delivery/trial.eprj2` | 从最终已关闭版本复制并独立重开的交付工程 |
| `source.html` | 查看源原理图、参数、器件编号、封装及查料链接 |
| `verification.json` | 记录引脚、朝向、回路、原生 DRC、制造层和钻孔的复验依据 |

只在 `status` 为 `verified` 且复验文件齐全时，才通过本工具的软件检查。制造图层、贴装和物料文件从结果页进入，初次导出的副本可能留有待修复的标注。保留完整输出目录可查中间过程，改板另开目录。
- 接线使用分段水平干线，`nets[].busY` 为可选的原理图纵坐标，与单一 `junction` 互斥。旧请求可以继续使用原来的格式。
- 选料采用有限的真实料件集合。所有初选项目附带目录链接，正式生成前逐项核对原生库中的订货号、型号、关键规格和封装。料件不足时停止，不放宽输入条件。
- 相同输入可复用完成回执。若设计参数、模板或版本发生变化，使用新的输出目录。每个写操作保留请求和响应。只有请求而缺少响应时，不重试未知写入。保留整个目录以便审查工程状态。
- 电源主板、市电与控制保护电路超出这些信号小板的验证范围。几何和连通检查不能证明实物安全或性能。

## 3　准备一块 RC 小板

1. 在嘉立创专业版新建一个本地工程，保留一块板、一页空白原理图和空 PCB。另存为 `blank.eprj2`，关闭工程。
2. 运行 `./jlc-eda example`，在浏览器打开输出的 SVG 示意图，对照 8 个器件、13 个引脚及 IN、OUT、GND 三个网络。示意图只用于解释连接。真实库模型和原生工程由本机提供。
3. 告诉助手模板文件的绝对路径和一个尚不存在的副本目录，先创建副本并核对空白状态。路径出错后可以修正再试。已有其他内容的目录请保留，另选新位置。

## 4　检查现有小板

在会话中说“请用 jlc_eda_read_board_snapshot 读取这个本地工程，报告固定件、待核实项和快照路径”。提供单页单板工程的绝对路径。助手只打开新的检查副本。没有板框、未读全的焊盘、已有铜线、特殊规则或暂不支持的几何会限制自动试算。临时目录内的快照含有设计信息，请当作私有工程资料保管。

对有唯一可识别去耦对的双层无铜样板，可将 `JLCEDA_PLACEMENT_ENGINE` 设为已核验的 macOS arm64 版 easyeda-agent v1.26.1 路径并运行 `./jlc-eda verify-solver "快照绝对路径"`。它只测试固定位置的一组供电和回地。外壳、插拔区、布局优劣和其他网络仍需另行核查。

## 5　试排元件

读板后可告诉助手“用刚才的快照做初排。板宽 30 mm，高 20 mm，左上角为原点，输入排针靠左，输出靠右，两只排针旋转 270°。板边留 1 mm，器件之间留 0.5 mm。先给我看方案。”这里的尺寸和角度只适用于相应的 RC 样板。

`jlc_eda_preview_placement` 需要快照路径及明确约束。板上已有机械锁定时自动保留。无板框时仅使用明确提供的尺寸。固定接口按器件唯一标识、坐标和角度输入。禁放框只限制器件，布线禁区需另外验证。预览页面可切换铜层、查看焊盘网络和位置表，输出目录见返回值中的 `preview`。

初排可独立运行。若需要联合试布，在生成助手配置前设置 `JLCEDA_PLACEMENT_ENGINE`，并让变量在启动时保持生效。预览会优先保留明确的供电与回地，再补齐网表的其余端点。核对完整输入后先调用离线引擎。若搜索未产生可核实的整板方案，工具可在同一板上优先寻找同层走法，再把候选交给独立检查。两个算法的搜索预算分别记录。

当符合条件的可动供电电容涉及换层时，工具会比较原位、改线次序和器件旋转。预览可切换前后位置及铜层。实际推荐还需考虑机壳、操作空间和回流。离线检查不能代替原生严格 DRC、保存重开与制造层复核。当前联合试布限定双层、矩形边界与已核实的无铜输入。四层、六层和自动选层仍在研发计划中。

## 6　处理中断

请求排队时可取消。原生动作已开始时要等结果写入工作记录。使用 `./jlc-eda work-status "/完整路径/工作目录"` 只读检查记录。遇到 `pending`、`unknown` 先在助手中核对原请求和原工程现场，避免重复落件或布线。不要手工清理写锁。旧版客户端请结束写入后再切换。

更完整的操作见运行包内 `plugins/jlc-eda/README.md` 与 `plugins/jlc-eda/skills/jlc-eda-project/SKILL.md`。

## auto-board

双层无铜板在固定布局试布遇阻后，会用剩余的本地搜索预算尝试局部拆线和恢复。查看 `local-congestion` 记录中的完成数和恢复过程。仍须有独立求解器复核、全部连接的焊盘路径和本地铜检查，再按原有授权流程写入副本。

**自动摆件与布线**

在运行包目录执行 `./jlc-eda auto-board /绝对路径/请求.json`。要求 Node.js 20+、已运行的嘉立创专业版、已验证的 macOS arm64 离线引擎 `JLCEDA_PLACEMENT_ENGINE`。使用本工具已同步、无铜、单板单页的双层副本，保留同目录的 `work-project.json`。输入为原理图、PCB 已经同步的源工程，不能把它当作任意成品板的替换布线入口。

```json
{
  "sourcePath": "/绝对路径/来源/work.eprj2",
  "outputDirectory": "/绝对路径/新的预览目录",
  "action": "preview",
  "placement": "auto",
  "routing": "compare",
  "optimizeSameNet": true,
  "constraints": {
    "board": {"x": 0, "y": 0, "width": 46, "height": 36},
    "edgeClearance": 1,
    "componentClearance": 0.5,
    "locks": [{"key":"J1","x":29,"y":-4,"rotation":0}],
    "distances": [{"from":"U1.5","to":"C1.1","maximum":3}]
  }
}
```

尺寸单位 mm，角度单位度，Y 向上。示例位号和尺寸仅用于说明。适配新板时按实测接口修改 `locks` 或指定 `ports`，在 `keepouts` 里列出机械禁放矩形。用 `distances` 规定关键焊盘的最远中心距。名称解析必须唯一。引脚的功能和电气约束由使用者或助手按原理图确认。

- 省略 `action` 时只读快照并生成 `placement.html` 和 `placement.json`。用 `"action":"run"` 和另一个全新输出目录执行，先重新读取输入。每次生成独立副本，始终隐藏，不主动切换窗口。
- `placement` 为 `auto` 时，用联合试布选一个合法布局。可指定 `original`、`local`、`area`、`satellites` 或 `spread`。选择 `compare` 时保留每个摆件来源的原朝向，允许调整走线顺序，最多取三个已通过全网试布的不同候选。无法验证的布局不会发给编辑器。
- `routing` 为 `native` 时使用嘉立创原生全网布线，为 `joint` 时用经过实测焊盘重新绑定的本地联合试布。默认 `compare` 在两个不同副本上分别执行。两项都选 `compare` 时最多六份独立副本。原生引擎自行决定网络拓扑。同网起点优化用于联合试布分支，默认开启，可设为 false。
- 每个分支先核对实际器件和焊盘，再应用原规则、写线、检查、关闭、磁盘复验并导出制造包。只在完整、无待连、严格 DRC 通过且未见开孔压钢网等阻断问题的方案里选优，先比较孔环风险。默认 priority=decoupling，优先减少具名去耦路径的换层和最差去回长度，再看全板过孔、线长、丝印压窗。priority=vias 或 length 可优先看全板过孔或线长。没有去耦对时跳过该项，识别出目标却无法沿中心线复算时不参与自动选择。长度按板面计算，不含孔壁，不代表电气仿真。结果见 `result.json` 和各分支的回执。选中的板仍需按 `dfm.json` 检查丝印、装配方向、接口空间、真实回流和制造要求。未自动下单。
- 中断后读取原请求回执和 `work-status`。对未决写入只走原工具允许的复核路径。不会复用已有输出目录。部分完成时返回码 2，全部阻塞时为 1。

### 已经拟定了连接路径

`./jlc-eda optimize-batch /绝对路径/比较请求.json` 仅离线读取同一工作目录内已核实的首次布局和规则，不启动编辑器。请求字段为 `workDirectory`、`layoutRequestId`、`unit`、`batch` 和 `changeablePaths`。批次与 route_pcb 的 batch 格式一致。用从 0 开始的编号显式指定允许换起点的连线，例如只允许最后一条时，10 条连接填 `[9]`。须提供整板拟布的焊盘到焊盘连接，禁止将指定去耦、返回、等长、强制星形拓扑等必要路径列为可改。入口只评估未布线的布局快照，历史工程的结果仅供对照。

移去候选边后只从原起点所在连通分组找新起点。禁止把单焊盘末端变为中转点，也不接受让起点一侧多焊盘器件到目标的计划路径变长的方案。随后核验所有焊盘、间距、钻孔、线宽和全板连通。最多三轮、96 个候选，整板走线至少缩短 0.1 mm 且过孔不增加才采纳。未带来收益时返回原案。联合试布自动固定去耦供电与返回对及明确的距离约束对，改接后再做独立引擎检查。已有 `prepare-transfer` 流程可显式加入 `"optimizeSameNet":true`。离线提议不能覆盖既有铜线，写入前仍须核对目标工作副本。

## reroute-board

**将已有布线的 V2 双层板从原工程重布到新副本**

先按下节准备 `benchmark-board` 的快照请求。用原板同版导出的器件、走线和制造文件，给出接口锁定、物理层、规则和要比较的关键回路。只有评测时用 `benchmark-board`，它全程离线。`reroute-board` 会写新工程，需显式指定 `action`，并要求专业版客户端已连接。`run` 会按通过校验的布局调用原生布线。以下内容保存为单独的重布请求。

```json
{
  "action": "run",
  "benchmarkRequest": "/path/to/capture-request.json",
  "source": "/path/to/original.epro",
  "hostProject": "/path/to/local.eprj2",
  "outputDirectory": "/path/to/new-run"
}
```

- 在运行包目录执行 `./jlc-eda reroute-board 重布请求.json`。多板工程在顶层再给出 `boardName`。用于接入导入接口的 `hostProject` 只打开隔离读取副本。仅使用独立隐藏会话。基准请求的 `outputDirectory` 不会被复用。当前要求 `captureDirectory`、纯走线和本地求解。外部参考工具与铺铜另行比较。
- 先重新计算同板各方案。只有 `preferred` 的端点全部连通且独立几何检查通过时，才会导入新副本。保留铜字时会额外导出无布线制造包核对独立图形，未知区域约束需单独复核。锁定铜、缺失目标、原生身份不一致时停止。工具先写入 `prepared/unrouted.epro`，再把导入结果复制到 `capture/trial.eprj2`，只在后者上操作。
- 关闭并重新打开，核对落盘前后走线与孔、器件位置和焊盘、原理图网表、严格 DRC、两层 Gerber 和 NC 钻孔。离线复查用 `./jlc-eda review-reroute 新请求.json`，沿用运行目录 `review.json` 的 `comparisonDirectory` 和 `captureDirectory`，把 `outputDirectory` 指向新目录。输出 `review.json` 包含原生与本地的回路长度差、过孔、开短路及 DRC 示例。
- 原生回路与本地估值逐对比对供电脚、去耦两端和回地脚。默认最多实跑 3 个不同摆位。原生槽距或可处理的布线错误、实际回路比本地估值同时多 25% 及 1 mm，会启动下一轮。调位只改自由器件，按问题网络和较长的一段尝试旋转、平移、换网格、反向搜索。网表错误不会通过改摆位解决。每轮按原约束检查，重新导入，走新副本。建议先做离线评测，确认接口、装配间隙和电源回路。
- 可在重布请求中增加 `"feedback":{"maxAttempts":3,"excessRatio":1.25,"excessMM":1,"maxLoopMM":15}`。前三项是搜索预算与触发条件，取值为示例默认值。最后的 15 mm 是示例用户硬上限，省略时不设硬上限。如提供上限，必须在基准请求里指定 `loops`。把 `maxAttempts` 设为 1 即可仅跑首轮。设置搜索触发条件不代表工程满足电气设计要求。
- 输出目录的 `selection.json` 汇总每次摆位变化、触发原因、落盘摘要、实铜回路和错误。按 `selected` 和 `work` 取胜出工程。每次重试的 `retry-N` 独立保存搜索和原生回执。只有网表、严格 DRC、制造铜、槽距、持久化及用户硬上限一起通过才能参与择优。默认先比较实测最长回路，再比较换层与过孔、线长。可按评测的 `priority` 改为过孔或线长优先。后一次结果更差则保留较好副本。验证不充分的写入不会自动重放。
- 孔槽用真实 NC 轴线、刀径与原生间距矩阵。圆孔和圆头直槽支持斜向。板框内闭合切口只接受能复核的圆孔或圆头直槽。板边镀孔需要上下层铜环和板内落点证据才试布，保留原始端子与严格板边检查，有冲突时以 `PLATED_EDGE_REVIEW` 停止。工程可能需要另行确认半孔工艺。普通近边孔不豁免。铜字通过清铜后与重开后的独立铜岛几何指纹核对。未知区域保留并阻断。
- 如果有实际相交且可验证的板边镀孔，纯走线评测会额外按原位和初排各试两档网格，优先接入板内侧铜环。所有原始连接需求都保留。`edgeReview` 列出每个接入点、全板完成数量和未连网络。此诊断不覆盖普通候选，不改变制造规则，也不会单凭半孔接入数量生成合格工程。
- 退出码 0 仅表示这组检查通过，2 表示仍有需核对的错误，1 表示输入或运行受阻。保留失败目录，重新运行使用新目录。原生路由可能随运行变化。严禁凭此认定电气性能、装配、载流或制板就绪。

当 `run` 采用局部重布推荐的摆位而原生布线出现可重试的槽距、间距或断连问题，且当前还没有通过复核的副本时，下一轮会先重新计算常规搜索的对照。若该摆位已通过几何检查且本轮从未试过，则复试它。否则按原流程调位。该实跑计入 `maxAttempts`。查看 `selection.json` 中的 `original-search-control` 可核对触发原因和位置是否不同。网表不一致和缺失的审计证据仍会停止流程。

**检查位号、封装和引脚**

当同一快照目录含有 `connectivity.json` 时，查看 `result.json` 的 `bindings`。按工程、器件唯一身份、封装、脚号和网络检查。未列网络的缺失脚仍是未确认项。交换工程的 `identity.footprintOverrides` 比较工程内器件封装和当前 PCB 模型的脚号与焊盘数量，局部封装原样保留。

仅当已确认需要在独立诊断副本测试位号差异时，在重布请求中指定 `"action": "inspect-local"` 和 `"alignDesignators": true`。要求完整的同版原理图连接快照、可唯一匹配的器件、料号、封装、全部脚号和网络。工具从该工程原理图读取目标位号，在新交换副本中仅变更相应位号属性，不接受手输映射。锁定标签、重名、焊盘缺失、网络差异、缺少身份或相关保留图形会阻止此实验。导入后、布局后和磁盘重开时重新核对。查看 `aligned.json` 和复核结果的 `aligned` 与 `bindings`。原生网表仍报错时，保留错误并停止。默认不对齐。

**有网孔缺少铜环时**

当圆孔的焊盘直径和钻径相同，汇合处落在孔中会使原本相连的线在钻后分离。纯走线试布会为这些孔额外尝试孔外汇合，原始孔径、坐标、网络与板面保持不变。评测会对存在这类孔的网络扣除钻孔，确认剩余铜的连接关系。`OPEN_AFTER_DRILL` 表示钻后断开，`UNRESOLVED_AFTER_DRILL` 表示无法确定端子接到哪块铜。孔壁镀层、最小环宽和板厂工艺仍需人工核实。此检查不代替重开后的 Gerber 与 NC 核对。

**单独复查局部重布的实际铜**

使用同一种重布请求，把 `action` 设为 `inspect-local`，另指定一个全新输出目录。工具重新计算方案，不接受外部提供的线段、过孔或写入指令。该模式仅供复核，不运行原生自动布线，也不参加 `run` 的自动择优。只接受全网已通、回路可复算且几何检查通过的候选。若仅剩板边镀孔复核，必须逐一匹配已接入的板内落点，其他问题仍会阻止写入。

- `comparison` 保留统一规则的试算。如果没有额外候选，默认 `auto` 会另行比较所有初排与原位方案。仅当工程有唯一可读的固定线宽且比通用线宽更宽时，才自动加宽并将重算结果另存到 `inspection`。逐网显式指定的线宽如有冲突，或必须减小线宽才能满足工程规则，复核会停止。检查记录中的 `track` 给出原请求和复核值。若有多个几何合格的候选，`congestion.inspection` 优先采用未检测到同网平行吸附风险的方案。几何改变仍会阻止通过。
- 每批创建前记录意图，在专用隐藏副本内逐段创建走线和过孔。写入结果不明时停止，禁止自动重复提交。保存、关闭并从磁盘重新打开后，检查坐标、层、角度、孔、网表、严格 DRC、双层 Gerber 和 NC。原生编辑器如在创建时合并共线段，检查同网、同层、等宽铜的覆盖与重叠次数。保存前后仍要求铜对象身份稳定。
- 查看 `review/review.json` 中的 `local`、`persisted`、`strictErrors`、`geometryIssues`、`loops` 与 `copper`。全部通过时状态为 `inspected`，有遗留项为 `incomplete`。两种结果均保留 `selected: null` 和 `manufacturingReady: false`。原生严格错误不会被豁免。复算时复制 `review.json` 并换用新输出目录，交给 `review-reroute`。

## compare-routes

**从已有的隐藏副本中推荐走线**

先分别完成原生重布和本地逐线复核。将各自 `review.json` 里的 `comparisonDirectory` 和 `captureDirectory` 原样填入下表所示请求。保留原目录中的工程副本、关闭回执和制造包。运行 `./jlc-eda compare-routes 对比请求.json`。这一步全程离线，不打开编辑器。

```json
{
  "candidates": [
    {"comparisonDirectory":"/work/native/comparison","captureDirectory":"/work/native/capture"},
    {"comparisonDirectory":"/work/local/comparison","captureDirectory":"/work/local/capture"}
  ],
  "priority":"loop",
  "maxVias":20,
  "outputDirectory":"/work/new-comparison"
}
```

- 可比较 2 至 6 个不同的实际工程，须包含两种引擎。逐个重新校验工程文件、原生规则、严格 DRC、网表和独立制造铜。要求原始输入、板框、器件位置与朝向、板面、封装、引脚、规则和指定回路一致。不同摆位请先分组。
- `priority` 可选 `loop`、`vias`、`length`。默认优先缩短最差的指定回路，再比较换层、整板过孔与线长。可选 `maxLoopMM` 和 `maxVias`。未提供回路端点时不推算回路长度，设置回路上限会排除无测量的结果。
- 输出 `comparison.json`。按 `rows` 核对每份文件的实际指标和被排除的原因。`recommended` 为从零开始的候选序号，`byPriority` 分列三种偏好。如果没有合格候选则返回 `incomplete` 和空推荐。仅推荐人工复核对象，`selected` 保持为空。不会写入原件或选择生产文件。

## accept-board

**适用范围**为本工具 `reroute-board` 或 `inspect-local` 输出的单页、双层工程，最多读取 200 个组件。需保留完整本地试布目录，包括 `prepare.json`、`prepared/receipt.json`、`review.json`、`comparison` 或 `inspection`，以及保存关闭后复验的 `capture` 子目录。源归档与请求中的绝对路径须可访问。只有裸 PCB 或制造包时，先完成基线试布与复验。新板从自己的基线开始，不复用另一份板的决定。

把下面的 JSON 保存为请求文件，替换为实际路径，然后运行 `./jlc-eda accept-board /work/accept.json`。每次使用尚不存在的输出目录。

```json
{
  "action": "run",
  "captureDirectory": "/work/trial/capture",
  "outputDirectory": "/work/check-01"
}
```

- `run` 只在新的隐藏副本中读取最终磁盘文件。核对文件哈希、PCB 文档与本次原生会话。关闭后用独立的制造解析器比较前后铜层、阻焊、轮廓、NC、焊盘和路径。复算试布时声明的供电与回流、差分长度和受保护铜线。不会重排元件或修改源文件。
- 分两次运行时，用 `capture` 和上述两个目录参数采集，得到带文件摘要的回执。再以 `check`、原 `captureDirectory`、指向此次采集目录的 `freshDirectory` 和新的 `outputDirectory` 离线复算。一次运行的采集目录在输出的 `fresh` 下。只采集未完成验收。取证文件或原件变化时需重新采集。
- 来自 `compat-board` 的修复副本须在 `run` 或 `check` 增加 `"proposal":{"directory":"/work/repair/proposed","source":"/work/source.epro","originalCapture":"/work/source-read"}`。工具从原档重建并核对修改内容。若输入仍是上一轮 `candidate.epro`，在 `proposal.previous` 数组按由近到远补齐上游同结构对象。当前只接受上游纯线段格式恢复，未支持的修改会停止。
- 已确认的机械移位需给出 `caseDirectory`。邮票孔另填 `edgeOriginal` 指向应用局部规则前的原始试布取证目录。只接受与当前文件匹配的正式案例和精确的孔位范围。工具代选移位不会计作实物验证。

### 看懂结果

`result.json` 中 `software` 记录本轮文件复验。`automatic` 记录可复算的位号、保留的局部封装、准确的单位换算、逐脚匹配和工艺几何。相同标称量只证明数值相同。历史料号仅供比对，耐压、精度、额定能力和采购可用性不在自动认定范围。无供应商编号的位号见 `software.material.unassigned`。原生 BOM 不改动，`combined-bom.csv` 逐位号展开，附加有逐脚证据的插装器件并标明来源。

`design.csv` 单列需要目标参数、料号或设计依据的项目。`physical.csv` 单列插装、机壳、接触、补强、半孔等工艺与实测事项。没有发现待办显示 `checked` 或 `no_open_items`。这只覆盖本次工程及工具能识别的变化。外部记录显示为 `recorded`，工具仅核对关联、文件完整性与记录类别，证据真实性及测量结论由签认者负责。所有状态下 `manufacturingReady` 保持 `false`。

返回码 0 表示所请求步骤完成，2 表示 `needs_confirmation` 或 `review_failed`，1 表示输入、证据或软件核验失败。中断或失败时查看 `summary.json` 或 `failure.json`。以完整的 `result.json` 为准。只有 `capture` 回执时不能宣称复验通过。

### 录入独立依据

取得实际依据后，为同一板的 `check` 或 `run` 请求增加 `"records":"/work/records.json"`。使用该板上次输出的 `reviewId` 和具体事项的 `id`，以下字段需替换为实值。用 `shasum -a 256 /work/proof.pdf` 计算附件摘要。重复复核时传入要保留的所有记录，旧输出保持不变。

```json
{
  "reviewId": "本板的64位摘要",
  "entries": [{
    "id": "具体事项的64位摘要",
    "category": "design",
    "by": "实际签认人",
    "outcome": "keep_as_designed",
    "finding": "核定参数、适用工况和所依据的页码",
    "proofFile": "/work/proof.pdf",
    "sha256": "附件的64位摘要"
  }]
}
```

参数类 `design` 仅在维持当前设计时填写 `keep_as_designed`，实物类 `physical` 需提供实际工艺或测量依据并填写 `verified_in_process`。任何一类需要修改均填写 `requires_change`，修订后从新工程重新验收。记录错板、跨类别、重复、附件变化或缺失时停止，不能用确认跳过软件校验。

## pour-board

对已经完成 `accept-board check` 的本地单页双层工程，使用 `./jlc-eda pour-board /work/plane.json`。保存原来的验收请求和证据目录。下列请求只预览。将 `action` 设为 `run` 并使用另一个全新输出目录，可在隐藏副本实际创建并重铺地铜。

```json
{
  "action": "preview",
  "acceptanceRequest": "/work/accepted.json",
  "layers": [2, 1],
  "outputDirectory": "/work/plane-preview"
}
```

从已验收的磁盘副本重新取证。当前只接受唯一接地网、无禁铺区的矩形或圆角矩形板，已有铺铜、柔性补强、特殊边缘和未结设计或装配事项不进入该写入流程。依据原生板边距和线宽计算界线，保留已锁线路。写入后执行严格 DRC、保存、关闭、异路径重开、网表及 Gerber/NC 比对。原有铜面积不可减少，新增铜须能归属到目标地网。任何未能证实的写入只保留调查材料，不能用旧输出目录重试。覆盖率是几何投影，实物性能和制造批准另验。

## improve-reference

对已通过 `pour-board run` 的双面地铜候选，可在本机执行 `./jlc-eda improve-reference /work/retry.json`。

```json
{
  "action": "run",
  "priorDirectory": "/work/poured",
  "hostProject": "/work/blank.eprj2",
  "outputDirectory": "/work/refined"
}
```

这里的宿主是已关闭且可用于本地导入的空白模板。保留之前全部证据目录。程序从实际铜图取出对侧地铜缺口最大的至多三条网络，保持器件位置、引脚、网络及约束，改变线序和走线网格。按投影缺口筛选，再创建独立的无铜副本并重布。原生工具把同网分支吸附成其他图形时，原计划失效。重新写入、重开、重铺、再次重开，最后比较两个版本的制造文件。

当前限不超过 100 条连接的已布通单页双层板，需有已声明的供电回路。明确差分调长、特殊工艺、机械移位或未完成的设计冲突不能套用。每次输出路径必须全新。已完成受控重布且有有效记录时，可另用 `finish` 加 `routeDirectory` 取代 `run` 与 `hostProject` 接续重铺。

`improved` 只表示同一布局下选定网络组与全板缺口长度均减少、覆盖比例提高，供电去回长度、换层和过孔均未增加，总线长增幅不超过 2%。若预测存在同网平行线合并风险则跳过该方案。实测未绑定铜岛不得增多。按层比较地铜狭颈风险数和分裂块数，任一层恶化均保留原版。`retained` 表示保持原版。输出包含地网缺口位置、未绑定铜块及按 0.25 mm 试探宽度检查的地铜狭颈风险。实际阻抗、温升、回流电流和狭颈处载流仍需独立核对。

## revise-board

已支持的手册规则拦下设计后，可使用 `./jlc-eda revise-board /work/proposal.json` 准备一份独立 V2 工程候选。

```json
{
  "action": "prepare",
  "acceptanceRequest": "/work/accepted.json",
  "outputDirectory": "/work/proposed"
}
```

要求 `accepted.json` 为可重放的 `accept-board check` 请求，保留同源交换档、首次配对取证和试布目录。此流程从修订前的同源交换工程重新生成候选，会重做布局布线。只修改与目标关联的记录，保留旧设计和库。遇到不支持的封装、未知支路、用户锁定器件或没有可信同型料件时停止。

- MP1584EN 的频率电阻只在同一工程已有相同封装和匹配符号的电阻中挑选。按给定频率或旧标注的参考频率排序。进入手册范围并不确认目标频率、输出或补偿设计。
- SL2.1A 的通用未绑定物料电容可生成单颗 4.7 µF 改值候选，单颗改值不保留原 100 nF。加入 `"parallel":true` 可为满足几何条件的双支路生成保留旁路的候选。限同列、同向、水平端子间距 40 图页单位的两只通用电容，必须能唯一追溯公共地线和两个不同的电源端点。自动分配位号和新身份。先定位试放空间，再由整板试布重新验证，仍需核准料号、电压裕量和有效容量。

将 `action` 改为 `test`，加入 `hostProject` 指向已关闭的本地空白宿主和 `"route":true`，另选输出目录。程序先在隐藏项目导入并逐脚核对两侧网表，再进行试布、写入及重开。若只完成导入，原版或新增焊盘仍可能存在未连问题。`candidate_routed` 才表示修订副本已经通过该次重布复核。

最后以 `{"action":"review","candidateDirectory":"/work/routed","outputDirectory":"/work/final-check"}` 从相应的 `test` 输出目录再次核准改动后的实物清单、原生 DRC、实铜和 NC。核对结果不放行采购或生产。不要用未重布的中间交换档制作实物。

## power-review

### 参数筛查和确认

dev.42 在 `accept-board` 的 `run` 和 `check` 中自动检查实际引脚和网络。输出 `parameters.csv` 与 `result.json` 的 `constraints`。供应料号、厂商、封装、引脚角色和相邻支路必须足以识别模型。无适用模型时仅保留原有检查。空清单不能证明整板电路已经过电气验证。当前为内置、带版本的公式与约束，未提供任意 PDF 的自动提取功能。

- [MP1584 Rev. 1.0](https://www.monolithicpower.com/en/documentview/productdocument/index/version/2/document_type/Datasheet/lang/en/sku/MP1584EN-LF-Z/document_id/204) 第 1、2、3、8、9、10、13 页。按真实脚位定位反馈分压、频率电阻、使能和补偿支路。给出典型值与超范围提示。补偿估算受有效电容、负载、ESR 和环路响应影响，不能作为稳定性证明。
- [CoreChips SL2.1A V4.0](https://datasheet.lcsc.com/datasheet/pdf/df332af74440545569134d5952707942.pdf?productCode=C192893) 第 8 页和第 20 页图 18。分别检查 13、14 脚对地的 4.7 µF 电容，另报参考图中的 100 nF。不同供电网不能互相抵扣。
- [KT-0805G](https://jlcpcb.com/partdetail/C2297) 历史料号。只有原工程和现版的型号证据、极性、封装、支路和电源网名支持时才作名义电流筛查。测试点压降无法给出低电流的准确亮度。

设计已有明确输入要求时，将以下字段加入验收请求。每个目标仅绑定一个控制器，`sourceSha256` 是首次修复前输入归档的 SHA-256。附件的摘要可用 `shasum -a 256` 计算。附件应附相应参数的出处，工具核对文件绑定，调用者负责准确录入原始条件。

```json
{
  "targets": [{
    "ref": "U8",
    "sourceSha256": "原始输入归档的64位摘要",
    "evidence": "/work/specification.md",
    "sha256": "条件文件的64位摘要",
    "inputV": [12, 24],
    "enable": "input_window"
  }]
}
```

示例的 `input_window` 仅检查输入范围内的静态使能。需要特定欠压点时用默认 `custom`，启停要求保留为待核项。可选 `targetOutputV` 和 `frequencyKHz` 分别触发输出偏差和设定值试算。范围、器件或依据变化后旧签认需要重新核对。

`screened` 表示所列条件内的筛查。未自动替换任何料件。`review` 表示还需独立设计依据。`conflict` 表示需修订工程，结果为 `review_failed`，不可用 `keep_as_designed` 跳过。读取 `design.pending` 与 `design.rejected` 时请分别统计待核和需改项。原生几何复验与参数状态分别保留。

### 供电、回流与地铜

`power.csv` 和 `power` 按引脚及实际网络识别供电、配对地和附近电容，展示三组以内的候选。共享电容会列出多个使用者。声明过的关键回路始终按原端点单独核对。接口上的电源去回长度不能当成主控的本地去耦长度。遇到只有面铜连通、中心线无法唯一求解的路径会保留未测状态。

`power.reference.actual` 依据 Gerber 和 NC，以焊盘和金属化孔将铜面绑定到地网。测量非地直线段中心线在另一层已接地铜上的投影。结果按长度加权，不代表阻抗、辐射或真实回流分布。限唯一声明的地网，分裂或混网不报覆盖率。可试算时，`preview` 固定现有线路，以 0.30 mm 退让和 0.25 mm 颈宽作离线实心填铜对照。剔除同面没有接地铜接触的碎片，禁铺区、既有铺铜、特殊边界和柔性板等不自动填充。未执行热焊盘、开关节点耦合、载流或温升验收，不能据预览直接写板。

在已完成密集板试布的同一份 `benchmark-board` 请求中，可加入 `"powerRefine":{"captureDirectory":"/work/last/capture","sha256":"上一份已验收trial.eprj2的64位摘要"}`。保持作者输入、原生间距、规则、固定件和关键端点不变。需启用密集反馈和减孔，有已测回路，暂不与差分调长、机械试位或重建地铜同时运行。继续写入只允许 `reroute-board` 的 `inspect-local`。优化包含对可动器件的局部位移和对原位方案的细网格重试。去程与回程分别比较，换层和总过孔不得增加，总线长增幅上限 2%。没有合格增益时不写入。最终以保存关闭后的原生读回和 CAM 实测为准。

## confirm-board

适合已有双层 V2 工程的自动试布与复核。首次使用可对助手说「检查这块双层板。没有风险就返回结果，需要处理半孔、改孔或挪接口时先给我看方案，等我选定再继续，只动隐藏副本」。宿主负责整理文件、规则、锁定接口、关键端点和位移限制。用户只需按板子实际用途做选择。

**1　从工程或已有回执发起**

准备一份 [reroute-board](#reroute-board) 的 `inspect-local` JSON 请求，包含原板、宿主、同版评测请求和固定约束。使用 `./jlc-eda confirm-board /work/start.json` 发起。

```json
{
  "action": "start",
  "mode": "user",
  "runRequest": "/work/inspect.json",
  "outputDirectory": "/work/review-01"
}
```

默认在本次目录内的 `baseline` 运行全新隐藏检查。已有该请求对应的完整关盘回执时可加 `"reuseRun": true`。工具从请求内的原输出目录独立复算后再继续，亦能读取已明确在写前停止的固定件冲突。用新的绝对路径保存本次确认，勿把它放入旧输出目录。输入、规则、评测快照和制造资料须来自同板。使用 [benchmark-board](#benchmark-board) 所列的本地运行依赖。

- `verified` 表示常规检查通过，无须额外选择。
- `needs_input` 表示证据不足或有其他硬错误。按具体说明补全资料，重新发起。不能靠勾选确认绕过未连、短路、缺失模型、原生锁定等问题。
- `needs_confirmation` 表示有可执行方案。请先查看 `review.html` 或直接启动下方本地确认页。工具只做诊断准备，必要时会在独立目录导入原件的副本或提案以读取封装、网表和孔位，尚未采用任何方案。
- `mode` 默认 `user`。自动化回归必须显式改用 `rehearsal`，演练回执的 `userConfirmed` 始终为假。既有回执不能改换用途。

需要核对机壳总高时，可以在启动请求中加入 `assemblyHeight`。例如上下平面总间距为 14 mm，板厚 1.6 mm，顶部和底部各有一个关键件，可以传入下列字段。位号、供应商编号和型号以同一板的读回结果为准。

```json
{
  "assemblyHeight": {
    "limitMM": 14,
    "boardMM": 1.6,
    "parts": [
      {"ref":"J1","part":"Header-A","supplierId":"C101","heightMM":6.5},
      {"ref":"J2","part":"Socket-B","supplierId":"C202","heightMM":4}
    ]
  }
}
```

每项高度从所在板面向外测量，按各面最高值加板厚。超限或无法绑定时返回 `needs_input`，不能通过确认强行继续。确认后重开时再次核对位号、板面和料号。输入应含实际配套件所需的空间。局部避空、支柱和插拔轨迹需单独复核。已列器件的合计只给出下限。

**2　浏览风险并明确选择**

从运行包目录执行下方命令。它仅打印一次性的本机地址，不会主动打开浏览器或激活编辑器。

```sh
./jlc-eda confirm-board --serve /work/review-01
```

打开命令打印的本地地址，选择方案并逐条核实影响。未预选或预勾选。可填写结构图版本、变更依据等备注。点击「确认并自动复验」后保留命令运行，等待最终工程和回执路径。服务只监听本机回环地址，一次只处理一个确认目录。未提交时约 15 分钟后关闭服务，决定不会自动生效。提交后服务等待复验完成并短暂保留结果页。重新启动可读回执。请勿对外分享该地址或本地文件。

多种安装位置均可行时，可以委托工具选定。它只在卡片上已验证布通、投影完整、位移和间隙合规的候选内比较，优先少过孔，再看间隙大、铜线短、位移小。页面同时列出与最短方案的线长差。助手收到明确委托后可提交 `choice` 为 `recommended`、`actor` 为 `delegated` 的决定，仍须绑定同一 `reviewId`、本次所有风险 ID 和委托依据。回执用 `resolvedChoice` 标明采用的位置，`decidedBy` 为 `tool`，`userConfirmed` 为假。这个选择仅适用于本轮设计副本的接口候选，不能借此推断半孔用途，不能代替装配和制造确认。

如果使用离线 `review.html`，请选择并下载决定文件。把文件交给助手，或执行 `./jlc-eda confirm-board /work/decision.json`，最后一个参数替换为实际文件路径。静态快照本身不写工程。暂缓保留选择权，拒绝会结束当前记录，之后改选需创建新记录。

**3　核对自动续作**

| 情况 | 等待确认时列出 | 选定后自动进行 |
|---|---|---|
| 半孔 | 原始严格错误、实际接点、直边和圆角、要改的两项局部间距 | 多孔时先做单孔对照，只在预期错误逐项对应时继续全范围试验。重新核对原生规则和双层制造图形。 |
| 机械冲突 | 受影响的针脚、孔位、间隙、过孔与铜长，以及每个候选的具体位移 | 重新求解并比对原选项，只写入该位置的试验副本。复核其他固定件、板面、孔、实际铜及指定路径。 |
| 工程兼容 | 能够证明来源的孤立属性、位号、空网焊盘或单列排针身份 | 重新生成同一份变更，核对摘要和旧焊盘，再重新导入、试布和读回。 |

新板可以按结构图提供 `motion`、`paths` 和 `limit`，格式见 [fit-board](#fit-board)。`maxBoreMM` 为独立圆孔的试算移动上限，单位 mm。设为 0 禁止移孔，设 `motion` 为 false 禁止接口试移。没有给出范围时，只对唯一可辨认的冲突接口试排，沿两轴搜索至板框短边的四分之一且最多 8 mm，步距 0.127 mm，最多取 8 个样本。独立孔按间距缺口向上取整到 mil 试算最小值，超过 1 mm 停止。搜索范围仅用于生成诊断方案，不能替代机械公差。原生锁定不可解除。需要复用证据时，`captureDirectory` 指向本板的 [compat-board](#compat-board) 原始取证，`previewDirectory` 指向同一提案归档的取证，两者都需与当前文件对应。

**4　查询结果与处理异常**

用 `./jlc-eda confirm-board /work/status.json` 查询。同一指令可在支持本地命令行的不同助手中使用。

```json
{"action":"status","caseDirectory":"/work/review-01"}
```

- `design_verified` 表示明确选择的设计副本通过本次软件复验。仅 `rehearsal_verified` 表示演练成功。两者都不构成制造许可，结果中的 `manufacturingReady` 为 false。
- `deferred` 可稍后继续，`declined` 已结束。重复同一决定只读回执。输入、规则、工程、方案或结果改变时，停止复用并重新检查。
- `in_progress_or_interrupted` 或 `review_failed` 时先检查执行进程、`decision.json`、`continuation`、关盘和失败记录。未知写入不自动重试，不修改原回执解锁。保存关闭明确的装配试验可以使用 [fit-board](#fit-board) 的磁盘恢复功能。
- 对接助手时从返回数据取 `caseDirectory`、`reviewId`、`options[].id` 和 `risks[].id`。明确收到用户选择及对应的风险确认后，提交 JSON，字段为 `action` 等于 `decide`、上述目录与记录标识、`choice` 等于选项标识、`actor` 等于 `user`、`acknowledged` 等于已确认风险标识数组、`note` 为决定依据。暂缓和拒绝的 `choice` 分别为 `defer` 和 `decline`，不填风险标识。演练的 `actor` 必须为 `rehearsal`。本机记录用于工程追溯，不提供独立身份认证。

## edge-board

当双层板的有网圆形通孔需要切开作为边缘接点时，先在 `reroute-board` 中使用 `inspect-local`。关盘重开记录中的其余连接、网表和几何检查应当通过。仅适用于每个独立焊盘都能与原生板框错误、实际双面铜环、NC 钻孔及板内接点一一对应的情形。原始文件和默认间距表保持只读。以下流程都在本地运行，输出目录应事先不存在。

第一步运行 `./jlc-eda edge-board 请求.json` 做离线核查。使用本轮重布目录的 `review.json` 请求文件，文件中有对照目录和读回目录。

```json
{
  "action": "screen",
  "reviewRequest": "/work/reroute/review.json",
  "outputDirectory": "/work/edge-screen"
}
```

第二步核对 `result.json` 中的 `sourceHash`、`scope` 和 `screen`。请用本板的记录核对所有接点，不能将普通安装孔声明为半孔。明确工艺用途后，改为 `action: "trial"`，用新目录，并增加 `intent` 对象。

| 字段 | 填写方式 |
|---|---|
| `intent.sha256` | 使用上述 `sourceHash`，绑定到已验证的磁盘工程。 |
| `intent.terminals` | 用每个接点的 `scope[].id` 组成完整数组，不用网名或位号代替。 |
| `intent.reason` | 写明接点用途与声明依据。 |
| `controlId` | 可选的顶层字段。单孔对照填入上述数组的一个 ID。全孔试验省略该字段。 |

建议先跑单孔对照。仅目标孔的两项检查结果应变化。其余每项错误的原生对象和几何位置仍须匹配。对照通过输出 `control_verified`，全部指定接点通过输出 `scoped_verified`。已有约束区、非默认网络安全间距、网络对安全间距、相邻通孔或过孔侵入时停止试验。

**局部规则的含义**　在明确限定的独立圆区中，以默认安全间距的副本建立一条非默认规则。只把板框对通孔焊盘、板框对孔这两项局部最小间距设为 0，允许有意切开孔。所有检查照常运行。对照组、局部例外数量及改动前后的数值保留在结果中。程序核对重新打开后的区域边界、非目标规则、铜层、阻焊、板框和钻孔。该结论只对本次工程快照有效，后续改板应重新核对局部范围。

[区域规则的原生优先级](https://prodocs.easyeda.com/cn/pcb/place-constraint-region/)高于网络规则。工艺几何参考[嘉立创刚性 PCB 工艺能力](https://www.jlc.com/portal/vtechnology.html)。圆角报告单列半径、孔中心径向内缩、开口弧长和到切点的弧长。切点弧长不能替代直边的端部余量。仍需核对成品板厚、孔壁、圆角加工和板厂意见。

## fit-board

用于已有电气检查合格副本上的跨面装配试验。先用 [compat-board](#compat-board) 对同一份双层 V2 交换工程执行 `capture`。多板工程先在取证时选中目标板。输入的封装必须有可投影的闭合直线轮廓，原生锁定的器件不能移动。运行 `./jlc-eda fit-board 请求.json`。

```json
{
  "action": "plan",
  "source": "/work/fitted.epro",
  "captureDirectory": "/work/capture",
  "benchmarkRequest": "/work/benchmark.json",
  "motion": {"ref":"J4","axis":"both","maxMM":3.5,"stepMM":0.125,"samples":10},
  "paths": [["J4.1","R3.1"],["R3.2","U2.4"]],
  "limit": 3,
  "outputDirectory": "/work/offset-plan"
}
```

`benchmarkRequest` 是该板的走线版快照请求，写明所有固定接口、网络、线宽和间距。示例位号、引脚、移动范围要换成新板的实际值。被点名的接口必须在评测的 `locked` 中，且有穿板焊盘与另一固定件实体投影冲突。其他固定件、安装孔、板面和接口朝向保持不变。仅在独立试验中允许这个接口沿指定轴移动。可选 `x`、`y` 和 `both`，最后一项分别沿两个轴搜索。最大范围 8 mm，每一轴的正负方向按给定步距筛查，最多抽取 16 个可行位置。

每个位置重新摆放周围可动器件并试布。先检查原件位置与邻近位置，再比较旋转和更大范围的重排。原位对照不得参评。可用 `paths` 指定同一网络的实际焊盘对测线长和换层。器件内部通路要分段指定，未设置的电流回路不会自动推断。工具从合格方案中按过孔、位移、线长选出最多 4 份不同样本。

实测用 `action: "test"`、新的 `outputDirectory` 并提供 `hostProject`。每个方案使用独立隐藏工程，结果文件在 `trial-序号/assembly.json`。若中断时已经保存并关闭，保持原输入不变，将旧输出目录填入 `resumeDirectory` 并给新的输出目录。只有目录、方案摘要、原始输入、保存和关闭证据均对应时才从磁盘重取证。未开始的方案继续执行。尚未确认的写入不会自动重放。

`projection_verified` 表示所测副本通过网表、原生严格 DRC、双层实际铜与钻孔核对，以及穿板焊盘包络到对面器件轮廓的二维检查。实际焊点高度、装配公差、机壳定位、载流和散热需单独复核。结果保留 `mechanicalApprovalRequired: true`、`selected: null` 和 `manufacturingReady: false`。

## compat-board

用于双层 V2 `.epro` 交换工程的兼容性诊断。每次执行 `./jlc-eda compat-board 请求.json`，路径均为绝对路径。输入不能覆盖，输出必须指向尚不存在的目录。依赖见 [benchmark-board](#benchmark-board)。导入和重布需要已连接的专业版，命令只在新建的隐藏工程中操作。只支持选中一块板和对应的一张原理图，多板工程用 `boardName` 点名。

**第一步，取证。** 先比对同次导入的原理图、PCB 原生网表和引脚，再从严格 DRC、Gerber 和 NC 确认板框和钻孔。保留两侧网表原文、快照、文件摘要、导入与关盘回执。准备一个可供导入的本机原生工程作为 `hostProject`，它本身只读。

```json
{
  "action": "capture",
  "source": "/work/input.epro",
  "hostProject": "/work/host.eprj2",
  "outputDirectory": "/work/observed"
}
```

**第二步，按证据提议。** 先核对 `result.json` 中的 `pair`、`bindings`、`footprintOverrides`、`holes` 和 `pinProjection`。离线执行下例仅生成 `candidate.epro` 和改动清单。位号和选项按自己的工程填写。

```json
{
  "action": "prepare",
  "source": "/work/input.epro",
  "captureDirectory": "/work/observed",
  "edits": {"alignDesignators":true, "clearOrphanOverrides":["U3"]},
  "outputDirectory": "/work/proposal"
}
```

| edits 选项 | 支持范围与停止条件 |
|---|---|
| `alignDesignators` | 仅在位号对应的唯一 ID、器件、封装和脚号网络能够相互核对时按原理图对齐。锁定列表与回路端点一并映射。 |
| `clearOrphanOverrides` | 只允许删除指定器件 PCB 私有的 `Standardization Check` 字符串 `false`，需证明原理图和工程库没有同名属性，所有引脚网络一致。绝不更改 DRC 开关或规则。 |
| `restoreLands` | 单个器件，例如 `["J2"]`。要求局部封装未共用，能证明原库来源、坐标原点、保留焊盘和引脚网络。仅复制唯一、未分配网络的表贴焊盘。原有重复焊盘保留。空网不能证明实际应悬空。 |
| `linkHeader` | 单个位号，例如 `"J4"`。仅针对唯一缺少身份的单列排针，要求工程内器件、符号、封装、引脚、PCB 连接和原理图已有网名全部对应。新增原理图连线需人工复核意图和图面。 |
| `boreTrial` | 例如 `{"ref":"DRILL2","maxMM":0.06}`。只对矩形板、无网络且无铜环、未锁定的单独圆孔测试小幅内移。按原始孔与通孔焊盘两项间距取较严者，向上取整到 mil。任何移孔都不能自动验收。 |

一次只修复一类身份或封装问题。位号与孤立属性可组合，移孔假设可另加。无法查证时停止。即使专门要求测试也不会改动源归档。

**第三步，实测。** 将上例的 `action` 改为 `test`，改用新的输出目录，并加入 `hostProject` 和 `benchmarkRequest`。后者指向同板的 [快照版 benchmark-board 请求文件](#benchmark-board)，含锁定接口、布线规则和需测量的回路。仅支持无铺铜、无第三方引擎的走线试验。工具用新导入的快照重跑，检查旧走线、角度、板面、器件、引脚与装配孔的变化，再在单独副本重布。仅支持保留可逐段比对、只禁止铺铜的区域。其他禁止规则停止处理。

`trial_verified` 仅表示该诊断副本通过关盘重开、原生严格 DRC、网表、布线及制造数据检查。请核对 `trial/capture/trial.eprj2` 和 `trial/review/review.json`。有未决项时为 `incomplete`，退出码 2。阻断时退出码 1，若写入结果未知，先核实回执。所有结果均为 `selected: null` 和 `manufacturingReady: false`。

半孔只按[嘉立创刚性板工艺能力](https://www.jlc.com/portal/vtechnology.html)作几何筛查，按[设计说明](https://www.jlc.com/portal/server_guide_4068.html)额外提示小铜环。直边端部余量量到直线段终点，圆角另列。普通重布流程保留全部板边错误。已声明的半孔另用 [edge-board](#edge-board) 比较新规则副本。跨面装配投影只采用可读的封闭直线外形，无法排除器件实体碰撞。

**网表兼容与装配核对**

先看 `capture` 的 `pair`、`bindings` 和 `proposals`。前两项分别检查两侧网表与原生实体，第三项只列出可供验证的操作。修改都发生在 `prepare` 生成的独立工程中，`test` 会重新导入并核对身份、几何、全部网络和规则。以下三个 `edits` 请求一次只选一个。

| 操作 | 适用范围 | 保留的证据 |
| --- | --- | --- |
| `{"useSchematicDevices":true}` | 两侧仅器件引用不同，逐脚网络、封装和位号已匹配。按原理图器件与数值制备副本。 | 新旧器件、数值、供应商编号与每个引脚。原理图使用通用器件时，必须重新核对具体采购料号。 |
| `{"socketed":{"part":"U1","socket":"SK1"}}` | 唯一缺失的插件由同脚号插座承载。检查两副真实通孔排列、引脚名称与插座实网。重开时须有不转 PCB 的明确标记及逐脚 NC 证据。 | 保留原理图芯片，插座仍在 PCB。另存 `assembly-parts.json` 和 `assembly-supplement.csv`，与原生 PCB 料单去重并核对安装方向。 |
| `{"unwrapWireSegments":true}` | V2 单页导线全部多一层数组，原生逻辑网表没有有效网络，且每根线都有唯一 NET 标签。只恢复每段四个原坐标的格式。 | 保留所有原名、坐标、网络标签和 PCB。只复验恢复出的逻辑网络，仍须人工核对，禁止根据 PCB 倒填空网。 |

`alignDesignators` 仍要求一对一身份、完整脚号和相同封装。缺少供应商编号时，兼容入口还要求同工程两份原生网表和实际实例给出相同器件 UUID。来源不一致时停止。装配和料单问题在 `geometryIssues` 中单列，`routingStatus` 只说明布线复验。

## benchmark-board

**沿用工程里的间距规则**

用 `captureDirectory` 指向同一块双层板的原生快照。纯走线模式下，把 `rules.clearance` 设为 `"native"` 或省略这个字段。其余线宽、板边和过孔参数仍要按工程填写。命令会从 `routing.json` 读取默认表，按贴片焊盘、通孔焊盘、线、过孔、孔和槽逐对计算间距。看 `result.json` 的 `profile.spacingMil` 可核对换算值。未启用、缺项、单位不明或自相矛盾的表会阻断。固定数值仍可用来做统一间距对照。直接用交换文件、铺铜试算或另外指定参考规则时请给数值。

`reroute-board` 用配对的 V2 工程检查网络类与逐网线宽。只有两边相符时才补上未指定的线宽，冲突时停止。离线 `benchmark-board` 可增加 `"ruleSource":{"source":"/绝对路径/设计.epro","boardName":"板名"}`，工程哈希须与快照目录的 `imported.json` 一致。工具按工程声明的差分对及正负端采用专用的同层线间最小距离，不根据网名猜配对。只有快照时，请在 `rules.widths` 补充不同线宽，此时没有工程声明的差分对约束。等长、阻抗、耦合、特殊区域和制造工艺仍需单独评审。

**历史工程中的独立阻容**

1. 若导入后全部逻辑脚都没有网络，先检查原始图页。仅符合上述导线条件时使用 `unwrapWireSegments` 做 `test`。保留首次导入的完整结果。新一轮的 `source` 取这次生成的 `proposed/candidate.epro`，`captureDirectory` 取同次 `reimport`。
2. 若两侧出现成对的独立 R 或 C，选择 `"edits":{"reconcilePassives":true}`。工具核对位号、封装、器件来源、料号、端点、两侧原生网络和实例映射。仅处理一对一的临时身份与双引脚器件。标注和显式空属性按原理图制备副本，旧值与采购差异留在 `changes` 中，换料及电路参数仍待确认。
3. 未接脚只有在原图全局符号端点与真实引脚精确重合、已有同名线标、PCB 网名一致且没有其他占线时，才能补一段显式连接。最多处理一处。复导后核对其他逻辑脚、板上焊盘和已有铜。不要根据 PCB 单侧数据回填。
4. 若允许背面装配，显式给出可换面的位号，例如 `"edits":{"reconcilePassives":true,"backPassives":["R8","C4"]}`。也可单独使用 `backPassives`。仅支持未锁定且焊盘相对原点左右对称的双脚矩形贴片阻容。不能移动通孔、接插件或锁定器件。换面后的旧铜只作对照，必须完整重布。用 `test` 读回后检查 `routingStatus`，核对背面空间、插装、极性和物料。默认不自动换面。

**双层柔性板**

- 在 `capture` 请求加 `"flexEvidence":true`。检查原图与底面 PI 补强的厚度和矩形范围、板框端点、接触指及原生间距错误。状态 `flex_review` 仅供取证。
- 使用同一原始文件及其取证目录，在 `prepare` 或 `test` 中单独指定 `"edits":{"flexContacts":{"insetMM":0.08}}`。示例改动量要按插座接触长度、伸出量与板边间距另行选择。仅处理同一条直边上、全部由原生错误点名、有补强覆盖的规则接触指。保留内边及节距，缩短量不超过原长度的十分之一。间距规则不变。
- 仅修复唯一配对的直线和圆弧之间不超过 0.002 mm 的端点差异，保留圆弧。遇到缺失焊盘，要有同项目原封装、相同原点、留存焊盘和原理图明确的 `NO_CONNECT` 标记。保留本地封装已有的焊盘形状。当前仅支持单层单个实心铺铜区的重新填充。保存、关闭后重新读盘，查 `preservedRouting`、`strictErrors`、两侧网表、`flex` 和制造铜。
- 要继续做无铜重布，使用 `proposed/candidate.epro` 及 `reimport` 配对，保持原有摆位，选择 `reroute-board` 的 `inspect-local`。试布和重开都要求过孔的整个铜环落在已验证的补强范围内。遇到狭长曲折的外形，可在实际尺寸允许时增大 `detour`，单位为 mil。工具没有弯折寿命、最小弯曲半径或插座接触可靠性模型。保留走线和重新布线分别记录，不授予生产许可。

**密集板和差分网络**

- 双层原生间距模式下，96 个以上焊盘的快照默认开启 `denseFeedback`。也可以显式开关。达到 40 条连接需求且初次试布没有全通结果时，按未连端点选取可移动件，检查移位和转角，再比较不同出线顺序与网格。反向搜索只用于导向，前向仍要检查线宽、障碍与换层。只在已有实铜路径能够证明两端仍连通时才换同网接点。会保留原位和失败尝试。
- 用 `rules.widths` 显式指定允许改变线宽的信号网。工具不会自动缩窄供电或猜测未知网络的用途。更细的线宽和过孔仍须符合工程规则。只有布局合格、试布无几何问题且逐脚身份匹配的高连通率方案，才能在 `run` 中作为位置参考交给原生引擎重新走全部网络。部分铜不写入，完整结果须独立重开。
- 若编辑器自行改变铜线，首次检查仍记录失败。仅限其余检查全过、同网同层同宽、全部过孔不变、原路径与新路径互相处于三分之一线宽以内的密集板，才将实铜作为新候选复算。复验前还要确认回路没有增长。至多两次，使用独立新副本，只有重新写入与再次读盘一致才算通过。查 `selection.json` 的 `history` 与 `finalDirectory`。
- 原生工程声明差分对及长度差上限时，按每网各层走线中心线总长度计算，逐段比较短线可容纳的 45° 绕行，保留端点、层别、宽度及过孔。结果记录 `pairLengths`，重新进行整板铜检查。未按介质、换层或阻抗模型计算时延。

**密集板全通后的调位与减孔**

- 初排被大件分割时，在评测输入中选 `"strategies":["local","area","compact"]`。紧凑摆放从板边、已摆大件、禁区和同网引脚推导位置。可以用 `compactVariant` 的 0～7 值比较从不同角和轴起排。每个方向独立受搜索预算约束，仍需通过相同的摆位、严格间距和实铜检查。紧凑摆放及补强轮廓可从 16 条连接需求起启用密集板反馈。
- 在原生间距、纯走线、开启 `denseFeedback` 和 `trimVias` 且已有至少 40 条需求的合格局部重布解时，工具会尝试其他网格、减孔及最长指定回路两端的有限位移。用 `polishDense:false` 关闭这一步做对照。通过 `loops` 绑定回路的四个真实焊盘，每条去程和回程都不能增长，换层次数与总过孔不能增加，整板走线最多增长 2%。至少一项回路或孔数有改善，才会进入新的候选集。可在 `quality.attempts` 复查位移、测量和淘汰原因。
- 写入中文路径下的普通重布副本时，先用唯一的英文临时目录。只在识别唯一隐藏会话后写入。关闭后，`seal.json` 绑定保存的文件摘要、会话和目标副本，再从最终文件独立重开。失败复验和较差的候选不会覆盖上轮验收文件。

**按源图核查非圆切口**

`benchmark-board` 另支持以下只读制造核查。按实际制造包填写文件名。坐标以毫米表示，须先转换到加工原点及板面方向，首尾相同。每个目标只允许唯一匹配一条完整的闭合轮廓。下例间距仅用于演示。

```json
{
  "cutoutReview": true,
  "fabrication": "/绝对路径/制造包.zip",
  "outputDirectory": "/绝对路径/新建开口复核目录",
  "films": {"outline":"outline.gbr","top":"top.gbr","bottom":"bottom.gbr","drills":["PTH.drl","NPTH.drl"]},
  "minimumMM": 0.1,
  "targets": [{"ref":"LED1","contourMM":[[1,1],[5,1],[5,4],[1,4],[1,1]]}]
}
```

结果列出目标与实切轮廓的差异、两面实铜最近距离、对应坐标和钻孔相交检查。生产包中的 DRL 与 XLN 须全部列入。仅验指定切口，外框断点与未指定开孔单列，不能据此批准整板制造。

**复查机械约束**

- 无网、锁定、独立的通孔过孔按固定障碍处理。核对 V2、原生对象、双面铜环和钻孔。对象失锁、换网、发生位移或证据不全时停止。受保护的走线不能被清空。
- 直线和圆弧须构成封闭、无自交的外框。内部铣槽须能在 GKO 中核对。复杂槽在搜索时保守避开外包框，复验时按真实轮廓量距。出现 `OUTLINE_BRANCH_OR_GAP` 时，先按 `detail.design` 和 `detail.gerber` 的毫米坐标核对未闭合端点。坐标分别取自设计和加工文件，两者可能有不同原点。请修复源设计后重新导出，工具不会自动补缝或修改补强层。
- `inspect-local` 只验证本地走线在隐藏副本中能否原样保存。即使结果是 `inspected`，也不会自动选作生产文件。

**比较一块已完成的双层小板**

先准备本地 `uv`、Python 3.12、Gerbonara 1.6.3 和 Shapely 2.2.0，使用与制造复核相同的缓存环境。命令全程离线运行，无需启动编辑器。解压后在运行目录执行 `./jlc-eda benchmark-board 请求.json`。

双层制造对照支持两类输入。提供一份旧版文本归档 `.epro` 和同版嘉立创制造 ZIP，或用一个 `captureDirectory` 替代示例里的 `source` 与 `fabrication`，指向本工具已导出的目录，里面应有 `pcb-document.json`、`routing.json`、`fabrication.zip`。目标板须为单页双层，3～40 个器件、至多 240 个焊盘端点。独立焊盘与固定孔不计入器件数。矩形可由分段直线组成，工具逐条核对四边完整覆盖，保留原图元。可闭合的直线和圆弧组合外框须与 Gerber 轮廓一致。采用真实边界复核候选，未闭合、重叠或多外框会停止。组合外框的地铜、半孔及复杂内部槽未开放自动处理。多板工程可指定 `boardName`，省略时只在八板以内尝试与制造包唯一匹配。制造包要含两层 Gerber、外形、飞针表与对应钻孔文件。有过孔时还要有独立过孔表。走线和弧线逐条匹配。孔位从钻孔文件复核，非金属化孔作为固定避让。封装内置过孔跟随器件，异形焊盘按保守包络参与离线检查。区域、填充和铜字需要在原生副本复查。结果中的 `authorCopper` 表示有网焊盘的制造铜连通性，`blocked` 会说明读入后无法摆件的原因。

**查看拥堵如何解决**

双层纯走线请求的 `congestion` 默认值为 `auto`。原位或初排中未完成的布局会按原网格的 1、1.125、0.75、1.5 倍分别试布，限制在 2 至 30 mil 并去重。设为 `always` 可为已布通的布局也做对照，`off` 可单独重现原流程。铺铜组独立执行。每组独立使用一次 `states` 上限，剩一至三条未连时最多再做一组未连优先试布。结果汇总全部额外搜索消耗。

局部重布只在当前候选上进行。避让密集焊盘的出口，优先处理受夹的引脚。受阻连接最多进行三轮局部重试，每次临时移走最多三条挡路线，保留已接通的指定供电与回流。未能全数接回就回退。查看 `result.json` 中的 `congestion.attempts`，用 `base` 区分原位 B 和重排 C，用 `missing` 追查未接通的连接。每次移除和恢复记录见 `trials.json` 中的 `congestion.repairs`。`diagnostic` 是排查用的方案，只有符合独立几何核对的候选才有机会进入 `preferred`。

**检查板边端子与安装空间**

`mechanical.holes` 列出独立孔及无余环机械孔，分别读取原生通孔焊盘、孔到板边的规则。缺规则时不推定合格。相反板面器件的穿板焊盘与外形投影交叠会出现在 `mechanical.intrusions`，需进一步核实封装和装配图。板边接点保留切孔面积比例、暴露长度、上下层存留铜环覆盖与板内接入点。逐线诊断重开后，用 `mechanical.attribution` 对照工程对象、网络、坐标、钻孔、落点和每一条严格错误。仅当全部对应才能称为已归因。归因不豁免原生规则。

**比较减孔前后**

默认 `trimVias` 为 `true`。完整的拥堵试布候选会另做一次限额搜索。重试时保持位置、角度与板面，逐条尝试少换层，另比较有共同端点的同网同宽支路能否共用过孔。指定供电与回流连接不参与共孔。仅保留总铜长增加不超过 3%、各指定去回路径和换层次数不增加的提案，独立几何检查仍需通过。共用过孔的承载电流、冗余与回流质量仍需另查。若不希望尝试共享，将基准请求设为 `"trimVias": false`，原方案仍可用。查看 `viaTrim.parent`、`viaTrim.changes` 和汇总的 `congestion.trimStates`。固定摆位无铜板使用原搜索剩余预算，只尝试独立减孔，保留所有指定关键网络并要求重新通过外部求解器检查。

**另存无布线副本**

要从已有 V2 文本交换归档移除整板布线，运行 `./jlc-eda prepare-reroute 请求.json`。请求只需 `source` 和未使用的 `outputDirectory` 两个绝对路径，多板必须给出 `boardName`，可另传 `sourceSha256` 锁定原档。输出 `unrouted.epro` 与 `receipt.json`。只处理选定 PCB 的未锁走线、过孔、铺铜、铜填充以及关联的泪滴和铺铜规则。保留独立焊盘、封装内图形、其他板和铜字。锁定铜、未知记录或关联不完整时拒绝生成。该命令不启动编辑器。重布前须独立导入并复核网表、固定孔和保留图形。布线后关闭并重开，核对严格 DRC 与制造包。

**选布局和试布策略**

默认 `strategies` 为 `["local","area"]`。功能优先按接口、主器件、去耦件等分组尝试位置。大件优先先放占地大的器件，并使用更细的候选网格。各策略分别试布和调位，按 `priority` 比较。需要复算单策略时只保留其中一项。D 只列重排结果，`preferred` 同时考虑原位重布 B。外部工具对照和混合组单独记录。不同策略拥有独立搜索预算，不能把两组的最佳结果当作单次初排。

固定外壳沿用原来的位置、角度和板面，仍需检查铜边与穿板占用。未知槽区、特殊半孔等不自动豁免。异形焊盘的包络用于路由，独立检查按轮廓复算。无网复合焊盘须在同一封装、同一脚号，且由制造铜与钻孔证明原本相连。评测结果中的 `verified` 不代替生产审核。

**离线比较请求示例**

```json
{
  "source": "/path/to/example.epro",
  "fabrication": "/path/to/fabrication.zip",
  "outputDirectory": "/path/to/new-comparison",
  "locked": ["J1", "J2"],
  "primary": ["U1"],
  "groundNets": ["GND"],
  "partGapMM": 0.5,
  "edgeGapMM": 1,
  "rules": {
    "width": 10, "clearance": 6, "edge": 12,
    "viaDiameter": 24, "viaDrill": 12, "widths": {}
  }
}
```

- 所有路径使用绝对路径，输出目录必须是新目录。按实际网表填写固定器件、优先摆放的主器件和地网。原工程识别出的锁定件与独立焊盘保持原位。只改变可动器件的平面位置和角度，维持板面。请另外锁定开孔、接口、开关与指示灯等机械件。
- `rules` 使用 mil，依次为试布线宽、间距、铜到板边、过孔外径与钻孔直径。`widths` 以网络名指定试验线宽。示例值仅用于演示，需核对实际规则。板边、元件间距参数采用 mm，`keepouts` 和 `distances` 同上，禁放框只约束元件。可选 `loops` 用四个具名焊盘绑定供电与回地，例如 `[["U1.5","C1.1","C1.2","U1.15"]]`，需核对供电脚、去耦电容两端及实际芯片地脚。
- 默认每次试算的网格 `step` 为 8 mil，绕行窗口 `detour` 为 225 mil，状态上限 `states` 为 160000。D 最多再试 `rounds` 组，默认 8 组，平移步长 `moveMM` 默认 1.25 mm。D 从 C 的原始候选开始，固定每对连接端点和线宽，尝试调序及旋转或平移。只比较整组已通并通过几何检查的结果。默认 `priority` 为 `decoupling`，依次考虑指定去耦回路的换层与长度、非地网孔、总孔数和走线长度。也可用 `vias` 优先减少全部过孔，或用 `length` 优先缩短走线。无收益时保留初排。
- 打开 `comparison.html` 对照原版 A、原位重布 B、盲摆后布线 C 和反馈后 D。可单独查看只调整线序的结果。汇总写入 `result.json`，逐次探索和失败原因保存在 `trials.json`。输出含设计信息，请按私有资料保管。该模式下退出码 0 代表原版端点检查、B 和 D 有结果，C 允许失败。2 表示不完整，1 表示输入或环境受阻。
- A 用制造铜层与 NC 孔重建连通。B～D 只用 PCB 端点及统一的试验规则，去掉所有既有铜线、孔及铺铜后独立试算，保留元件孔。原版有铺铜或线宽不同时，原版总长仅供描述。没有原生包络时用焊盘外接框估计元件范围。独立脚位、浮铜和位号差异见复核栏。离线几何检查不替代原理图逐脚确认、严格 DRC、保存重开、制造包复核、3D 和电气实测。命令不会生成可写工程。

### 对照地铜、回地和同网改接

- 省略 `groundPlane` 时仍为纯走线。加入 `"groundPlane":{"net":"GND","gap":8,"neck":10,"monitor":["SCL","SDA"],"stitchLimit":8,"repairRounds":4}` 可按当前候选重新生成两面的实心地铜。网络必须在 `groundNets` 中，间隔和收缩再扩张的宽度参数使用 mil，至少为试布间距与默认线宽。它们不能保证所有铜颈均已满足工厂工艺。仅做一组地网，不恢复原电源分区、热焊盘、铺铜优先级或其他铜图形。
- 地铜扣孔后按实际接触的金属化孔跨层。每个候选最多补 `stitchLimit` 个接地孔，默认 8，设为 0 关闭。按断开的地网端点提前走线再试 `repairRounds` 次，默认 0，最多 6 次。每次都重新试布并复核。去耦回地沿实际生成的铜面查找一条可连路径，长度按平面计，不含孔桶。窄缝、搜索窗口和通孔端点可能导致无法确认。加入 `"routeReturn":true` 可要求具名回地单独走线。
- `monitor` 为空时统计全部非该地网的试布走线。缺口按每层走线中心线在对面已连参考铜上的投影计算，包含钻孔及避让。默认评分在具名回路后、过孔数前比较缺口。此值不代表电流分布、阻抗或 EMC。只统计显式线段长度，地铜面积和过孔另列。
- 可选 `"bidirectional":true` 在相同状态预算内从另一头尝试受阻线路。`"groups":[["U1","C1"]],"groupRounds":4` 允许额外比较成组平移，最多 8 次。每组各成员必须可动，所有初排约束继续生效。原 D 组保持连线端点不变，新增的平移和回地重试分别计数。
- 可选 `"reconnectNets":["SDA","SCL"]` 仅对点名的非地网，按初排 C 位置尝试最多 4 种同网接法。只在断开原边后仍连通的一侧选新端点，保护已声明的回路与距离端点，逐次复查覆盖。E 单列，不能混入 D。用户需排除不能变更拓扑的关键网。

### 原版多层工程和其他网表

- 专业版原始制造铜复核只传 `{"referenceOnly":true,"source":"/path/to/board.epro2","fabrication":"/path/to/fab.zip","outputDirectory":"/path/to/new-report"}`。针对单板、单原理图、1～12 页、顶面器件、普通通孔和含 EPRU 的归档。按工程物理层序读取 Gerber、飞针表、NC 镀孔与非镀孔，核对元件 ID、位姿、焊盘映射、直线、圆弧和过孔。实样覆盖四层。只报告原版逐层和逐网数据，无重排或自动选层。结果 `inspected` 只代表本次检查未发现未解析端点、开短路或悬空铜岛。
- EAGLE XML 可以把双层示例的两个输入路径换为 `eagleBoard` 和 `eagleSchematic`，分别指向同版 .brd 和 .sch。支持部分矩形及圆角矩形板，以原理图器件、封装、门和焊盘绑定网络。仅有源文件时，A 无制造铜验收，状态最多为 `source_comparison`。通孔、定位标识及已锁件不移动，器件装配边界与光学定位空间仍需人工复核。特殊铣槽、无法表达的铜区与禁止区会中止导入。封装内部间距问题仍按试验规则计错。
- 所有模式都只生成离线结果。在自动摆布试验中，不完整结果返回 2，输入阻断返回 1。不能据此直接投板。

### 加入 easyeda-agent 对照

为配有双层制造资料的请求添加 `"compareAgent":true`，并在本机用环境变量 `JLCEDA_PLACEMENT_ENGINE` 指向已校验的 easyeda-agent v1.26.1 可执行文件绝对路径。当前适配 macOS arm64，调用前核版本和二进制摘要。该文件不包含在本工具的压缩包内。评测仅用本机 CLI 离线的 layout simulate、solve 和 check，不连接编辑器。

1. 使用 `captureDirectory` 时读取同目录的原生 `routing.json` 规则。对旧版 `.epro` 请求，另给 `agentRuleCapture` 指向已导出的双层原生 routing.json，作为双方共用的实测规则模板。报告会区分本板规则与外部模板并记录摘要。间距、板边、孔径和孔外径必须与模板一致，指定线宽符合模板下限。不能同时使用 EAGLE 或 `groundPlane`。锁定件、间距、禁放区和距离约束由统一检查器复核。
2. B 为本地原位重布，C 为本地初排。参考组分别在 B 和 C 同一位姿上执行独立布线，输入采用相同的端点、线宽、首轮线序、网格与路由状态上限。参考联合调位另试指定的 `groups`。状态计数定义、内核启发式与计算时间可能不同。参考引擎内部使用原生线间距矩阵，本地按统一间距保守搜索，两方完整输出都按统一几何检查验收。
3. 另从原版位置和移除自由位置后的无网机械起点各跑常规、分散摆件。机械起点保留固定件、主器件优先与明确的距离约束。未全部安置或位置违规只供观察。通过的摆位会交给双方各自试布，标为混合的结果仅表示参考摆件与本地路由的组合。
4. `comparison.html` 增加第三栏，`agent.json` 保存位置、输入、规则来源、完整或未完成的求解记录及独立复核。主状态与退出码仍针对本地 A～D。另查 `result.json` 中 `agent.fixedOriginalVerified` 和 `agent.independentReplanVerified`，前者表示参考工具原位重布通过，后者表示参考工具从机械起点独立摆布通过。局部路径数不等于连通数。圆角板在参考求解器用内接多边形，完整输出回到原板框复验。尚未覆盖原生写回、严格 DRC 和新制造铜。

### 新增手册约束与适用范围

在 `accept-board check` 的 `constraints.findings` 中，每条记录带原理图位号、引脚或对应网络、证据和待核条件。具体型号与已知订货号或厂商、两侧引脚网络匹配后才检查。换工程时按拓扑重新识别。未知型号保持未覆盖，`screened` 仅表示这条规则符合给定条件。

| 型号和资料 | 检查内容 | 仍需复核 |
|---|---|---|
| [STM32F103C8T6](https://www.st.com/resource/en/datasheet/stm32f103r8.pdf) | 48 脚封装三组数字电源地的 100 nF 候选，VDD_3 和 VDDA 的参考搭配 | 同网电容的归属、有效值和实际位置 |
| [ME6211C33M5G-N](https://datasheet.lcsc.com/datasheet/pdf/d15331d096a848ac81a26b001a32d4e3.pdf) | 典型输入、输出 1 µF，CE 上拉和 NC 外接支路 | 无单位的 104、105 等标注保留待核 |
| [TPS5430DDAR](https://www.ti.com/lit/ds/symlink/tps5430.pdf) | BOOT 至 PH 的 10 nF、散热焊盘接地、通过电感和分压计算标称输出 | 分压支路不唯一时停止估算，负载和额定值另核 |
| [CH340N](https://datasheet.lcsc.com/lcsc/2304140030_WCH-Jiangsu-Qin-Heng-CH340C_C84681.pdf) | 按已知上游供电或网名区分 3.3 V 与 5 V 下的 V3 和 VCC 接法 | 无法推断或相互矛盾时保留待核，网名不能证明实际电压 |

这些规则不会直接改件。修订副本仍限上节列出的型号。网页或报表中没有约束记录的器件不能视为通过了手册检查。

### 并联电容的回路复验

dev.44 可在已有差分调长结果的双层板上复验同一芯片的多条去耦支路。复制已通过 `reroute-board inspect-local` 写入验收的 `benchmark.json`，保留原 `captureDirectory`、原生规则、`ruleSource`、优先供电端点和锁定接口，只更换输出目录，增加下列字段。两个目录分别指向源工程导入证据和已布线的重开证据。

```json
{
  "powerRefine": {
    "parallel": true,
    "captureDirectory": "/work/accepted/trial/capture",
    "sha256": "替换为该目录中 trial.eprj2 的 64 位十六进制摘要"
  }
}
```

1. 使用 `benchmark-board` 复算，要求 `congestion` 为 `always`。原始候选须可原样重建，原理图和 PCB 身份及网络匹配。自动检查同一芯片上另一个供电脚与指定回地脚之间能完整识别的 2～3 颗电容，合计最多 8 条回路。只在可单独追溯的过孔支路上尝试调整位置、方向和接地落点。保持焊接面，保留差分铜线与禁铺区，特殊轮廓、补强和半孔等场景暂不处理。
2. 读取 `quality` 和 `congestion.inspection`。对比原位与可移动方案，逐路检查供电和回地，并检查原过孔另一端到芯片的回路。目标回路去回长度和换层次数都要减少。各已跟踪分段、换层和总孔数不得退步，总线长最多增加 2%。没有有效改善时保留原版。几何完整度以被选中的候选为准，对照组没有全通时整体离线比较仍可标为 incomplete。
3. 通过后将这份请求交给 `reroute-board` 的 `inspect-local`，使用原交换工程、已关闭的空白宿主和新的输出目录。实际写入、另一次读回、严格 DRC 和独立 CAM 均需通过。若起点为 `revise-board` 的并联修订，复用 `review` 请求，`candidateDirectory` 保持原修订目录，`refinedDirectory` 设为新 `reroute-board` 输出根目录，另给空白 `outputDirectory`。程序再次重开并核对料单、网表、两侧制造文件和各回路。仍为设计候选。

### 参数风险与可选方案

本地 dev.44 在 `accept-board check` 导出 `parameter-actions.csv`，在验收结果和 `revise-board review` 返回 `guidance.rows`。每条记录包括对应位号、实际料单、原有标注、匹配的目录参数、风险、方案、缺少的依据和能追溯的去回路径。未覆盖的器件仍按原来的设计审查处理。新的建议不能覆盖原有冲突。

- 只有订货号、型号、封装和标称值同时匹配，才会标记目录值相符。三位数电容码只按[常见编码示例](https://m.samsungsem.com/resources/file/global/support/product_catalog/MLCC_2512.pdf#page=6)给出有条件的 pF 解释，不改动原标注或批准选料。
- [MP1584 补偿参考](https://www.monolithicpower.com/en/documentview/productdocument/index/version/2/document_type/Datasheet/lang/en/sku/MP1584EN-LF-Z/document_id/204)只在频率可用时展示标称估算。频率的十分之一是设计参考，无法替代负载、偏压曲线和环路裕量。没有可靠输入就不输出换件结论。
- [STM32F103C8 具体手册图 14](https://www.st.com/resource/en/datasheet/stm32f103c8.pdf#page=36)与[系列应用说明](https://www.st.com/resource/en/application_note/an2586-getting-started-with-stm32f10xxx-hardware-development-stmicroelectronics.pdf#page=8)的模拟电源旁路建议存在差别。并列展示，先对照具体器件和供电引脚。相同网络的电容逐颗测量，无法追到中心线时保留未解析。
- 对未绑定的 0805 稳压输出电容，可列出一项[4.7 µF 目录候选](https://jlcpcb.com/partdetail/99404-CL21B475KAFNNNE/C98195)。是否适用还取决于额定值、偏压有效容量、装配及供货，未写入原板或采购单。
- 当前双层原生 NC 导出包含金属化孔槽总表、过孔分表和非金属化孔槽表。按孔径和完整轴线逐孔核对分表，`software.films.nc.unique` 只合计一次总表及非金属化孔槽。不含板框铣切图形。
