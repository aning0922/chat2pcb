# Development status / 开发进展

2026-12-16 · Local candidate / 本地候选 `0.12.0-p4.0-dev.52` · 双层无铜板的联合试布与反馈调位已通过 P3。P4 的 A41、A42、A44 通过本机验收。三端 RC 的文件结果和独立模型验收分开记录。四层和六层自动求解待验证。下方案例保留原始版本与验收范围。Earlier board results belong to their recorded builds. [Alpha.3 archive](https://github.com/aning0922/codex-jlc-eda/releases/tag/v0.11.0-alpha.3)

dev.49 增加 [CH32V003F4P6 采集显示板](../examples/design-board/riscv.json)。[向导](../examples/design-board/start.html) 对 AVR 自动选型，RISC-V 手动选择，电压、时钟、下载脚和外设组合按平台校验。双层新板从空白生成，重开核对 64 脚和 44 条实铜支路。去耦和复位都在顶面接通。板上仍有 34 个过孔，时钟、数据与复位的参考地需复核。输出的 `referenceReview` 绑定选用工程。

同板对照中，一块稳压板的储能到去耦往返从 130.11 mm 降至 101.19 mm。另一块显示板从 19 个过孔减至 13 个。两块的总走线均增加。按实铜回地、去耦、下载口及全板预算择优，保留原版。当前仅完成设计文件上的软件复验，固件、实物和生产另验。

The dev.49 RISC-V example reserves SWIO and reset. The reopened board has 64 verified pins and 44 measured branches. Two separate AVR comparisons reduced the supply loop or the via count at the cost of longer total routing. See the returned reference review for measured ground gaps.

dev.48 的 [中文向导](../examples/design-board/start.html) 可组合传感、显示、按键、串口和指示灯，按 Flash、SRAM 和引脚选择五个 ATtiny 型号。独立副本按实际地铜和钻孔测量调位，重开核对后择优。外设板输出 `quality.html` 和逐网 `quality.json`。实板副本已见两种结果，SPI 口回地改善后选用调位版，I²C 板供电回路变短但参考地缺口变大，保留原版。原理图、布局、实铜与软件验收不等于固件、装配、信号质量或板厂放行。

The dev.48 form combines sensor, display, contact, UART and low-current indicator modules. Reopened copper and drill geometry guide a separate placement trial. The selected version must improve both aggregate and target costs while respecting protected paths. Mechanical clearances use two-dimensional footprint bounds. Firmware and physical fit remain open.

dev.47 的 [中文向导](../examples/design-board/start.html) 新增三种低压外设板。支持 ATtiny202、402、404 和板载 3.3 V 稳压。按真实引脚生成原理图与无铜 PCB，按完整试布和预计地铜通路比较主控方向。I²C 传感器与双总线示例已从空白模板完成保存、关闭、重开和制造图复核。SPI 示例提供离线试算入口。各板仅覆盖软件设计，板外模块和线束需另备。

The dev.47 bus profile checks controller pins, supply budgets, I²C pull-ups and SPI clock limits. Trials include return-path estimates. Final reports distinguish these estimates from reopened fabrication geometry. Firmware and physical assemblies remain untested.

dev.46 将 [中文向导](../examples/design-board/start.html) 扩展到 ATtiny402 低压测温辅助板。主控最小系统和通信、测温、指示灯支路共 17 件、43 脚。入口按工况筛选阻容，试排与回流对比采用现场焊盘和实际回读。首板使用 5 V 外部稳压电源，实物、固件和整机工况未验收。

The dev.46 controller profile is limited to a regulated 5 V input, a same-level UART, UPDI, a dry contact, a two-wire NTC and a current-limited external status LED. No firmware or hardware performance claims.

dev.45 提供从需求新建低通、分压、外接 NTC 双层信号板的 [中文向导](../examples/design-board/start.html) 和 `design-board` 命令。物料匹配、试布、原生重开和制造文件核对分别留证。信号模型、封装集合和系统平台均有范围。项目原有阶段的设计与实物待办保持独立。

The local dev.45 CLI synthesizes three low-voltage signal circuit families. Template checks, catalogue queries, pin identity, routing, fill and fabrication checks use separate receipts. Hardware and production readiness remain unverified.

dev.44 增加并联供电支路复验、参数依据和可选方案，逐孔核对原生过孔分表。双层简单板的局部搜索只保留原有引脚、规则和布线都可追溯的方案。试验版本仍限本地 CLI。

In dev.44 local branch refinement preserves protected nets and verifies reopened paths. New advisory records expose uncertainty and the native NC inventory checks the via subset.

dev.43 新增本地 CLI 的 [原生地铜与回流检查](../QUICKSTART.md#power-review)。双层简单板可在隐藏副本铺铜、重开并按制造图比较，按缺口试改路由。另可生成指定降压电阻和 USB 稳压电容的修订候选。对照手册增加四款器件的条件筛查。设计冲突和实物工艺各自保留。

In dev.43 the local CLI can verify new ground pours in disposable copies, compare reroutes using measured gaps and prepare scoped circuit variants. Four more ICs have conditional checks. Hardware validation is separate.

dev.42 增加[电路约束与回流检查](../QUICKSTART.md#power-review)。供电候选须与上一份同板实铜逐段比对。约束表首批支持 MP1584EN、SL2.1A 和历史指示灯候选 KT-0805G。检查已支持的芯片与拓扑，设计工况另行绑定，未自动换料。双层地铜的对侧投影依据实际 Gerber 和钻孔，填铜建议不修改板子。

In dev.42, pin-based profiles provide bounded electrical screening. Supply and return checks retain the original endpoints. Ground coverage is a geometric measurement on verified copper. Fill previews carry no manufacturing approval.

dev.41 增加 [分项复验](../QUICKSTART.md#accept-board)。在单页双层试布工程中，核对原生网表、严格 DRC、装配料单及重新导出的铜层、阻焊、外形和钻孔。实物记录与参数决定分别绑定到验收版本、文件和具体问题。当前范围限本地 CLI，未授权任何制造动作。

In dev.41 the local CLI verifies native captures and CAM geometry from single-page, two-layer routing trials. It separates automatic findings, design decisions and physical evidence. Neither a clean checklist nor an external record authorizes manufacturing.

dev.40 增加脱离身份阻容的逐脚复导、紧凑摆放、指定阻容换面，以及布通后带供电和回流约束的减孔。柔性板仅核对同源局部封装、唯一匹配的微小板框断点和矩形 PI 补强。有明确单脚不连接标记时才可补空网焊盘。装配、接触长度、参数与弯折仍需确认。

In dev.40, placement and routing trials can target congested two-layer boards, with independent supply and return checks after via reduction. The flex workflow covers a bounded set of local footprint, rectangular stiffener and outline cases. Electrical, mechanical and manufacturing approval remain separate.

dev.39 将双侧网表核对、插座装配补充、密集板按未连端点调位、同网重接、差分长度差复核和指定非圆开口测量放入本地 CLI。见[兼容条件](../QUICKSTART.md#compat-board)和[实测试布边界](../QUICKSTART.md#benchmark-board)。修改器件与插座配置保留料单和装配复核。

The dev.39 local CLI checks paired netlists, evaluates placement changes using unresolved connections, tunes differential track lengths and verifies named polygonal cutouts against copper and drills. A clean routing receipt leaves assembly and sourcing decisions open.

dev.38 增加双层原生间距矩阵、已声明差分对的同层线间最小距离、锁定无网过孔保护、闭合轮廓与内部铣槽核对。引脚间距仍逐项判定。带网络类的工程须交叉核对线宽。修正制造图中旋转矩形的边界，未闭合的板框会给出设计与制造文件的断点证据。见[运行方法和限制](../QUICKSTART.md#benchmark-board)。

The dev.38 two-layer benchmark reads native spacing by feature pair and explicit differential-net membership, preserves verified locked unnetted vias, checks internal cutouts and reports open outline endpoints. Strict DRC, netlist and saved geometry remain separate checks. A local trace inspection does not authorize fabrication.

dev.36 可按零件编号和实际板面检查机壳总高超限，并在复验时再次核对。双层板评测支持完整分段矩形、与制造图形相符的直线和圆弧组合外框、V2 规则模板名称和可核对到非铜图形的空关联。未指定实例封装时，只读同一工程的器件封装并逐脚复核。极短圆弧导出为单段直线时，仅在弧高不超过 0.001 mm、宽度和端点相符且匹配唯一时接受。范围扩至 40 个器件只适用于离线对照与其隐藏副本验证。复杂内部槽、锁定铜和实物装配仍需独立处理。

The dev.36 benchmark validates split rectangular outlines, linked V2 footprints and short arc exports. The 40-body allowance applies to the detached comparison only.

dev.35 的 [设计确认流程](../QUICKSTART.md#confirm-board)适用于双层 V2 走线副本。普通工程直接返回检查结果，需要确认时冻结工程、风险和方案。用户可以选择一份方案，也可以暂缓或拒绝。只有范围匹配时才在新副本继续，结果保留严格 DRC、网表、实铜及钻孔记录。制造与实物配合仍需独立验证。

The dev.35 review binds decisions to the current inputs and one candidate. It separates rehearsals from design decisions, verifies the saved copy and leaves physical and production checks open.

dev.34 新增 [edge-board](../QUICKSTART.md#edge-board) 和 [fit-board](../QUICKSTART.md#fit-board)。同一块已重开的双层板，原生板边错误为 34 项，单一半孔区域规则对照为 32 项，17 处局部规则下为 0 项。另一个机械试验筛出 13 个互不相同的排针位移，实测 3 个方案分别为 1、3、3 个过孔，均有 18/18 个连接。三份均需机械复核。只有已确认保存并关闭的试验才可从磁盘续查。

The dev.34 diagnostics keep a per-contact record of the two local clearance changes, preserve the original checks, and separately measure pin-to-body projections on both faces. These are conditional design experiments. No board was released for production.

dev.33 增加 [compat-board](../QUICKSTART.md#compat-board)。两份工程经修复、重新导入、重新试布和关盘复验，分别实现 45/45 与 34/34 连接，严格 DRC 为零。另一份改孔假设电气通过但装配未决。17 处板边端子继续保留全部 34 条严格错误。所有兼容结果仅作诊断，禁止将推断的装配意图当作已核实的制造条件。

In dev.33, two explicit repair proposals passed the reopened electrical and geometry checks. The mounting-hole scenario still needs mechanical review. All strict plated-edge violations remain visible.

dev.32 增加 `compare-routes`，对同一板、同一摆位下两种引擎的重开证据进行离线复算。要求原始输入、物理规则、位置、旋转、板面、焊盘和回路端点一致。可指定回路或过孔上限。所有候选都不符合时不给推荐，原生严格错误不被豁免。

The dev.32 comparison revalidates disk captures from both engines and rejects mixed placements, rules or source identities.

dev.31 加入全通后的减孔试算、同网同宽分支共孔、原生板边错误逐项归因、孔边与对面焊盘投影核对，以及可选的位号对齐实验。固定布局的独立求解器路径只在剩余预算内检查减孔，不合并过孔。位号一致不代表网表通过，半孔接通也不代表工艺通过。

The dev.31 candidate audits hole geometry and identity mismatches. Post-route via reduction keeps controls and requires an independent copper check. Shared transitions are limited to the detached benchmark.

dev.30 为原生布线保留独立的常规试布对照。局部重布推荐的布局出现可重试的间距、连通或槽区问题且尚无通过结果时，重新计算常规搜索的优选摆位，仅复试通过独立检查且未尝试过的摆位。所有实跑仍计入原轮数限制，网表、审计和回路缺证不触发回退。

The dev.30 native router can fall back to an unseen, geometry-checked control placement after a retryable failure. It never overrides source integrity or netlist failures.

dev.29 为逐线复核保留原对照并单独适配唯一固定线宽。若有多种通过几何检查的候选，优先选择未发现平行吸附风险的走线。实际写入后仍逐段比对，检测到铜移位时拦截。

The dev.29 inspection separates benchmark widths from fixed native widths and guards against parallel trace snapping.

dev.28 将局部重布用于无铜板固定摆位验证。复用原状态预算，仍要求独立求解器检查、完整焊盘路径和铜几何通过。双层评测针对无余环的有网圆孔，将分支移到孔外并保留单支接入。检测到孔可能吞掉接点时，对该网络单独减掉孔和过孔后复算铜岛。失联或接点不明会排除该方案。

The dev.28 candidate applies bounded local rerouting to fixed poses and verifies drilled contact continuity in two-layer benchmarks.

dev.27 对双层纯走线评测的未完成方案增加密脚扇出、局部拆线与恢复、末尾失败连接优先再试。原位置与自动重排的连通性分开报告。默认重布仍由原生路由完成。独立的 `inspect-local` 将本地生成的线孔写入空白隐藏副本作诊断，回读后检查严格 DRC、制造铜与网表，不进入自动择优。半孔检查保留全部原生错误。

The dev.27 candidate adds congestion-aware pin escape and reversible rip-up to the offline benchmark. An explicit diagnostic can inspect local copper on a fresh hidden project. It keeps strict edge checks and cannot produce a selected project.

dev.26 为有证据的板边镀孔增加板内接入优先的独立试布。板边接点、全板连通与原生制造检查保持独立。此项不改变无板边孔的试布。

The dev.26 benchmark adds a separate edge-contact routing diagnostic. Verified inward land access never waives board-edge DRC.

dev.25 的双层重布会按原生检查和实际回路选择不同候选。孔槽距离按实测几何独立检查，板边孔只从板内落点试布，不跳过严格 DRC。网表不符、未知区域及无法核实的制造例外需另行处理。

The dev.25 native reroute command keeps a separate history per layout, checks slot clearances and verifies edge contact evidence. Only physically reopened candidates can win.

dev.24 串联已布线双层板的副本重布、隐藏重开与制造复核。斜角和圆弧组成的焊盘按原始路径复核。自动初排比较功能优先与大件优先，原位重布可单独胜出。双层评测沿用已固定的外伸接口时仍须检查焊盘、穿板孔与圆角。P4 的三端自主验收仍另行记录。

The dev.24 candidate compares two local placement strategies and retained poses, with separate offline and native routing results. Full reroutes use new hidden copies and require independent disk, netlist, strict DRC and fabrication checks.

dev.23 新增双层交换工程的重布副本命令。评测入口按制造文件核对圆弧、独立焊盘、非金属化孔与封装过孔。读板、离线候选和原生验收分开记录。

The dev.23 CLI prepares isolated rerouting copies and pairs two-layer projects or native captures with fabrication files. The source and editor remain untouched.

The dev.22 benchmark compares the original board, the local solver and a pinned offline easyeda-agent. Placement-only results, partial paths, independently verified routes and mixed runs are reported separately.

dev.22 增加三方离线复验。原位重布、移除自由位置后的摆布、从原布局继续调整、混合组分开记录。完整路径按共同规则复核。三方评测不会自动接受其他工具的候选，也未改变 P4 与 P5 的验收状态。

The dev.21 benchmark can rebuild detached two-layer ground fills, retry disconnected returns and test rigid group moves. Same-net alternatives are scored separately. Pro multi-sheet archives with matching manufacturing films support read-only reference inspection. EAGLE XML pairs have a separate source-only mode.

本地 dev.21 新增按地铜断点重试、成组平移、反向搜索与独立同网改接对照。专业版四层实样按实际层序逐网复核原始制造铜，尚未自动重布。EAGLE 双层仅作兼容性试验。所有新增能力均在离线评测命令中，原生写入另验。

The local dev.20 CLI adds a read-only comparison of a paired source and fabrication archive against detached two-layer routing trials. It does not call the editor. No additional P4 or P5 gate was closed.

本地 dev.20 增加离线评测命令，支持旧版文本工程和本工具的导出记录。原位重布、重新摆布和按试布结果调整都只使用独立的几何模型。在宽线比过孔外径更大时，联合试布会在换层前检查目标层的出线空间。新增案例不计入 P5 陌生板盲测。A43 仍待独立换料与 Claude Code 登录。

Local A41 and A42 checks used separate LED, RC and I²C project copies. The three boards reopened with zero native DRC errors and zero outstanding connections. Independent Gerber and plated drill checks matched 9, 30 and 96 tracks respectively, including seven vias on the I²C board. Their original exports had four silkscreen overlaps and one board with artwork past the edge. Fresh label-only copies passed the opening and edge checks. Fixed artwork close to openings and assembly still need process review. All three local client workflows produced separate RC boards and component revisions. Native EDA, BOM and copper checks passed, as did recovery tests. Claude Code and dsh were driven by local protocol fixtures. Independent model execution is still unverified.

本轮三块双层板通过电气文件核验。初版 I²C 和 LED 共 4 处丝印压开窗，RC 有板外丝印。自动重排后，三份副本的压窗和越界清零。非位号丝印近距、装配和实物验收另计。三个本地客户端已各自从空白模板建立一份 RC 并通过重开和制造复算。Codex 经 app-server 调用，Claude Code 与 dsh 用本地协议测试驱动调用同一套 MCP 工具。三份实际 RC 改版均只更换了 C1，BOM 确认为 100 nF。原 30 段铜与 4 个钻孔保持，重开 DRC、待连、制造开短路均为 0。每端均通过器件管理器选料并在原生窗口核对同步。三次等待切换均只读，均只导入一次。独立在线模型端到端验收待完成。

The RC qualification used EDA 4.1.71 for A6–A9 and 4.1.105 on macOS for the A10 closeout and A11 background lifecycle. Project files and native evidence are retained locally.

A31 extends a saved board through twelve sheets. It can use previously deferred pins from an earlier sheet and place new SMD parts or components with round plated leads on either side. Native readback checks the cross-sheet assignments, refill geometry and earlier conductor groups on the saved copy.

## Version map / 版本对应

| Version | Meaning / 含义 |
|---|---|
| `0.11.0-alpha.3` | Published developer preview; 105 offline tests at release. Does not include A6–A10 changes. / 已发布预览，不包含后续成果。 |
| `0.11.0-alpha.4` | Historical local A6 candidate, never published. Its release notes describe that snapshot only. / 历史本地候选，仅代表 A6 时点。 |
| `0.11.0-dev.a7` / `dev.a8` | Independent schematic/sync and placement/routing qualification builds. / 原理图同步与布局布线开发验证。 |
| `0.11.0-dev.a9-r1` | Most recent completed RC replacement workflow, within the scope below. / 最近完成限定验收的 RC 换料流程。 |
| `0.11.0-dev.a11` | Background working copies and board-scoped inspection. / 隐藏工作副本、跨宿主恢复和按板读取。 |
| A12–A23 | Staged H563 schematic and PCB synchronization, including power rails, decoupling, boot/reset, SWD and USB-C. / 分阶段同步 H563 的供电、去耦、启动复位及接口。 |
| A24–A31-r4 | Two- and four-layer placement, multi-sheet continuation, two-sided component placement, local routing and copper-pour verification. / 双层与四层布局、多页增量、双面放件、局部布线与覆铜核验。[A31-r4 validation / 实测记录](validation.md) |

A12 adds explicit deferred pins and native wire junctions for a partially drawn schematic. / A12 可记录阶段内留空的真实引脚，并按实际引脚位置绘制有分支的导线。

A13 verifies the native default unnamed net retained by EDA 4.1.105 on first import with open pads. / A13 可核实含待接引脚的首次 PCB 同步，空网记录须对应实际留空的焊盘。

A30 verifies pad-to-plane fanouts and batched paths on a reopened four-layer board. Each supplied via is checked against its named pour after refilling. / A30 支持从四层成品副本继续批量局部布线，并按实际填充复核电源过孔的孔环连接。

Tool count remains **35**. Input schemas and descriptions have evolved for model source, import, initial sync, layout, preview refresh and notes editing; the protocol fixture tracks the current contract, not the original Alpha.3 schema.

工具数量保持 35，但部分 schema 与说明已扩展。不要将“工具数相同”解释为接口逐字段未变，也不要将开发构建成果归入旧 Alpha.3 运行包。

## Completed milestones / 已完成的限定验收

| Stage | Evidence and result / 证据与结果 |
|---|---|
| **A6 — EDA 4.1.71 compatibility** | Validated direct symbol/footprint source reading and a bounded existing-board label edit, complete preservation and fresh disk readback. / 真实模型读取及既有板局部编辑保存。 |
| **A7 — Schematic and initial sync** | Real RC circuit: 8 parts, 13 pins, 3 nets. Local exchange-file import and controlled initial synchronization into a proven-empty PCB; saved and closed as `synchronized_unrouted`. / RC 原理图、导入、空板首次同步及未布线阶段闭合。 |
| **A8 — Placement and routing** | Native placement candidate evaluated, circuit-constrained positions adopted, all 3 nets routed; 21 LINE, 0 VIA, strict DRC 0, full copper connectivity and complete fresh disk comparison. / 约束布局、官方路由与完整保存。 |
| **A9-R1 — Real compatible replacement** | C1 10 nF → 100 nF; normal PCB ECO and exact preservation of non-target records, all 21 traces, layout, rules and connectivity; save, fresh disk readback, close and same-request closed reuse verified. / 真实换料、非目标保持、保存关闭及完成复用。 |

A9-R1 review recomputed approximately **60.23535 mm** total trace length and all three connected nets from final captured records. It reran **161/161** offline tests plus private captured-record positive/negative cases. The final manufacturing capture contained **41 files**; reanalysis of a fresh copy returned `filesValid=true`, `manufacturingReady=false` with assembly-orientation and 3D review outstanding. DRC receipts and independent connectivity calculations were checked separately; the review did not rerun native DRC.

A8 的路由预算实际传入 120000 ms，进程预算为 123000 ms；本例引擎实际约 582 ms，因此只证明预算未被截到 60 秒，不证明超过 60 秒的真实引擎作业已运行。双层板定义不代表本例两面都有路由线。

## A10 and A11 on macOS 4.1.105

A10 retained two corrected texts and all three specified positions in the drawing frame after reopening. The comparison covered the full PCB archive. A11 edited a new RC copy, recovered the same headless session through a second Codex app-server process, saved, reopened independently and closed both owned sessions. The native picker remains available on explicitly visible copies.

A10 两处文案和三条位置已完成磁盘回读。A11 在隔离的 Codex 宿主安装候选运行包，使用公开 MCP 入口对接真实 EDA。工程副本默认隐藏，复核选料时应在新副本创建请求中选用可见模式。

## Remaining qualification / 仍需验证

1. Verify background operation and reconnect handling again on additional editor versions. The 4.1.105 notes-editing closeout is recorded above.
2. The A31-r4 host check covered a read-only reopen of the saved board. A future runtime release still needs installation and workflow checks on its own packaged build.
3. Verify assembly orientation, 3D/mechanical fit and physical performance before any production conclusion. Native DRC 0 and generated files alone are insufficient.
4. Qualify other platforms, editor versions, complex footprints and `.eprj3` separately.

后续编辑器版本应重新验证窗口焦点、连接恢复和实际宿主加载版本。制造、机械、装配及实物资格独立判断。本次 GitHub 同步没有发布新的预编译版本。
