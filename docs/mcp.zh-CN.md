# CopperBrief · MCP

## MCP 调用示例

自配 MCP 客户端时，从插件目录启动 `/bin/sh ./scripts/launch-mcp.sh`，按配置传递 `PATH`、`TMPDIR` 和已设置的路径覆盖项。在**同一个已初始化的 stdio 连接**上，用 `tools/list` 查看运行中的工具及输入定义。下面的 JSON 是每次 `tools/call` 的 `params`，结果读 `structuredContent`。只想在终端检查环境时，可在已构建的源码根目录运行 `node dist/cli.mjs doctor`。[启动配置](../.mcp.json)

**1. 打开检查副本。** 将路径换成现有工程文件。等到 `status="ok"` 和 `inspectionCopy=true`，再使用返回的标识。

```json
{
  "name": "jlc_eda_open_project",
  "arguments": { "path": "/absolute/path/to/rc/work.eprj2" }
}
```

**2. 读取引脚与焊盘的网络。** 把 `SESSION_FROM_OPEN` 换成上一步的 `sessionId`，`PROJECT_FROM_OPEN` 换成 `project.uuid`。从 `boards` 中按名称选中目标板，使用该板的 `pcbDocumentUuid`，并从它的 `schematicPageUuids` 中选取目标图页。`documents` 可按页名查 UUID。

```json
{
  "name": "jlc_eda_read_connectivity",
  "arguments": {
    "sessionId": "SESSION_FROM_OPEN",
    "expectedProjectUuid": "PROJECT_FROM_OPEN",
    "schematicPageUuid": "PAGE_FROM_BOARD",
    "pcbDocumentUuid": "PCB_FROM_BOARD"
  }
}
```

在 `netlist.components` 中找到 `designator="C1"`，读其 `pins` 中的 `number` 和 `net`。以下摘自 RC 示例在 EDA Pro 4.1.105 上的只读回读结果。

```text
netlist.counts       {"components":8,"pins":13,"namedNets":3}
C1                   1 → OUT    2 → GND
comparison.status    matched
```

`matched` 表示原理图引脚与 PCB 焊盘的网络分配一致。物理走线和严格 DRC 由绑定工作副本上的 `jlc_eda_check_pcb` 检查。

**3. 关闭这个读取会话。** 读取完成或中途出错时，用打开副本时返回的同一个 `sessionId` 清理。持续多步调用时请保留 MCP 连接，单次命令行调用退出时会回收其读取会话。

```json
{
  "name": "jlc_eda_close_session",
  "arguments": { "sessionId": "SESSION_FROM_OPEN" }
}
```

<details>
<summary><strong>另一条直接调用示例 · 导出已保存的成品</strong></summary>

将 `sourcePath` 指向已完成的 `.eprj2` 文件，`outputDirectory` 使用新的空目录。这个调用会写入本地交付文件。

```json
{
  "name": "jlc_eda_export_manufacturing",
  "arguments": {
    "sourcePath": "/absolute/path/to/rc-100nf/work.eprj2",
    "outputDirectory": "/absolute/path/to/rc-fab",
    "requestId": "rc-fab-01",
    "phase": "generate"
  }
}
```

结果中的 `reportPath` 和 `manifestPath` 分别指向制造检查报告和文件清单。`deliveryGenerated` 表示文件是否已生成并通过文件检查，`manufacturingReady` 单独报告制造资格。已有完整捕获需要复核时，沿用同一组参数和 `requestId`，改用 `phase="verify"`。

</details>

## 工具目录

以下是 **全部 37 个 MCP 工具**。工程读取使用当前服务返回的会话与工程身份。绑定工作副本的工具还会用到 `workDirectory` 和同一块板的图页、原理图及 PCB 身份。`circuit` 是根据实际器件、引脚和连接整理的结构化输入。需要 `requestId` 时，同一动作和它的复核沿用原 ID。完整必填字段与枚举可从运行中的 `tools/list` 取得。[JSON Schema](https://github.com/aning0922/copperbrief/blob/v0.12.0-alpha.1/tests/fixtures/public-tools.json)

### 环境与工程检查 (9)

- `jlc_eda_read_board_snapshot` 传入单板单页工程的绝对路径，自动核对引脚、板框、层、规则和铜线，返回快照路径及资料缺口并关闭检查副本。
- `jlc_eda_preview_placement` 从快照和毫米制机械约束生成同尺度对照，比较本地初排和可选离线引擎的候选。未向工程写入。
- `jlc_eda_doctor` — 传 `{}` 查看插件版本、工具数和编辑器连接。先看 `pluginVersion`、`publicToolCount`、`editorConnected`。
- `jlc_eda_sessions` — 传 `{}` 列出官方 CLI 会话。用 `path`、`headless` 和 `openedByThisService` 辨认目标窗口。
- `jlc_eda_open_project` — 传工程文件的绝对 `path`。打开隔离检查副本，返回 `sessionId`、`project.uuid`、`boards` 和 `documents`。
- `jlc_eda_inspect_project` — 传选定的 `sessionId` 查询板和图页目录。已有预期工程身份时加 `expectedProjectUuid`，核对会话仍指向目标工程。
- `jlc_eda_read_document` — 传 `documentUuid` 和 `kind`（`schematic` 或 `pcb`）。`includePins=true` 读取脚号，`includeGeometry=true` 读取几何。输出标记 `truncated` 时检查 `limit`。
- `jlc_eda_read_connectivity` — 传 `schematicPageUuid` 读逻辑网表。再传同板的 `pcbDocumentUuid`，即可检查 `comparison.status` 和引脚到焊盘的归属差异。
- `jlc_eda_close_session` — 传检查副本返回的 `sessionId`，回收本服务的读取窗口。查看 `sessionNoLongerAlive` 确认默认关闭操作完成。

### 器件与库模型 (3)

- `jlc_eda_search_devices` — 用关键词 `query`（至少 3 个字符）或 `properties` 属性条件搜索，可用 `limit`、`page` 分页。从 `devices` 取候选的 `uuid` 和 `libraryUuid`。
- `jlc_eda_read_device` — 把候选的 `uuid` 作为 `deviceUuid`，并传 `libraryUuid`。读取参数、料号及关联的符号和封装身份。
- `jlc_eda_read_library_model` — 传模型的 `modelUuid`、`libraryUuid` 和 `kind`（`symbol` 或 `footprint`）。`view="geometry"` 查引脚或焊盘形状，`view="source"` 查原生模型来源。

### 工作副本与原理图 (8)

- `jlc_eda_create_work_project` — 给 `blankTemplatePath`、新 `outputDirectory` 和 `requestId`，从已核实的空模板建立可写副本。另可选择 `projectImport` 导入官方交换文件，得到独立导入结果。
- `jlc_eda_derive_work_project` — 传 `sourcePath`、`circuit`、新目录和请求 ID，从已有原理图派生工作副本。接续已同步未布线的 PCB 时，设 `sourcePcbState="synchronized_unrouted"` 并提供匹配的 `sourceCheckpointPath`。
- `jlc_eda_resume_work_project` — 已有保存的布局检查点时，传 `sourceWorkDirectory`、新 `outputDirectory`、`requestId` 和原 `circuit`。返回新副本的会话、文档身份和保留的动作记录。
- `jlc_eda_draw_schematic` — 传工作副本、`circuit` 和绘图 `requestId`。先用 `phase="place"` 放件并读取脚位，再用同一 ID 的 `complete` 连线。`tidy` 可整理已记录的标注。
- `jlc_eda_verify_schematic` — 传预期的 `circuit` 与图页身份，多页核对可传 `schematicPageUuids`。从 `comparison` 查器件、引脚网络和显式 NC 的差异。
- `jlc_eda_preview_schematic` — 传目标图页和 `workDirectory`，可设 `format="png"` 或 `"svg"`。返回生成预览的本地 `path`。
- `jlc_eda_save_work_project` — 向已绑定的副本提交保存请求。保存原理图与 PCB 时一并提供 `schematicUuid` 和 `pcbDocumentUuid`，随后用对应的重开工具核对持久化。
- `jlc_eda_reopen_work_project` — 用原 `workDirectory`、图页身份和 `circuit` 从磁盘复查单页原理图。查看 `persistenceVerified`。

### PCB 同步、布局与布线 (9)

- `jlc_eda_sync_pcb` — 传同板文档身份、`workDirectory`、`circuit` 与 `requestId`。默认先 `apply`，在指定 PCB 窗口复核导入，再以同一请求 `verify`。
- `jlc_eda_verify_pcb` — 传 `circuit` 及其原理图和 PCB 身份。按器件唯一标识、真实封装和焊盘网络核对同步结果。
- `jlc_eda_preview_pcb` — 传已绑定的 PCB 身份与 `workDirectory`，导出当前原生板图。返回 `path` 和 `mimeType`。
- `jlc_eda_reopen_pcb` — 传原工作副本参数和 `circuit`，从新的磁盘读取上下文重核原理图、PCB 与已有位置。看 `persistenceVerified`。
- `jlc_eda_read_pcb_routing` — 传正式工作副本的 `workDirectory` 和同板文档身份，读取板框、实际线段、过孔及规则。用于查现有铜线。
- `jlc_eda_layout_pcb` — 把板框、安装孔和器件位置放进 `layout`，按 `plan → apply → verify` 核对布局。`strategy` 可选 `manual`（手工约束）、`auto_candidate`（官方候选）或 `adjust`（候选调整）。
- `jlc_eda_configure_pcb_rules` — 传 `rules`，以毫米给出间距、线宽和过孔约束。`apply` 后以 `verify` 读回当前任务板的规则。
- `jlc_eda_route_pcb` — 单条关键线用 `phase="critical"` 和 `critical`。多条指定连接用 `phase="batch"` 和 `batch`，实心覆铜用 `plane`。分别以 `verify` 或 `verify_plane` 核对实际新增铜。

本地开发版可用 `node dist/cli.mjs prepare-transfer 请求文件.json` 复核摆件候选。它只输出参数，原生写入仍走上面的工具。请求包含绝对路径 `sourcePath`、`snapshotPath`、`reportPath`、`constraintsPath` 和用户选定的 `candidateFingerprint`。第一次返回布局。先在独立副本上用 `layout_pcb` 落位并核对结果，再向请求添加 `placed` 对象，传入完整核对回执的绝对路径 `readbackPath`、工作副本 `projectUuid` 和 PCB 的 `documentUuid`。配置好 `JLCEDA_PLACEMENT_ENGINE` 后重新运行即可按实际焊盘重算规则与走线批次。规则必须原样保留，使用前重核目标与回执。

仅在双层且只有板框的副本上使用 `batch.splitSameNet=true` 和 `batch.viasFirst=true`。工具先把同网交点拆开并去掉重复铜，再先建过孔、后建走线。核对结果未知时，用原请求 ID 读回，禁止盲目重发。保存后必须复查严格 DRC、实际焊盘与 Gerber 和 NC。丝印、装配、机械和实物性能另验。

- `jlc_eda_check_pcb` — 传已绑定的 PCB 和 `circuit`，运行严格 DRC 并计算实际铜连接。分别看 `copper.remainingConnections`、`drc` 和 `boardReady`。

### 已有设计修改与布线文件 (5)

- `jlc_eda_schematic_eco` — 传 `sourcePath`、对应的 `sourceCheckpointPath`、新目录和请求 ID。从 `derive` 开始。`mode` 可选 `passives`（阻容）、`add_page`（增页）、`notes`、`single_point` 或 `unrouted_decoupling`，各模式按自己的阶段执行。
- `jlc_eda_incremental_pcb` — 在完成的 PCB 上修改有来源的局部走线、过孔、位号或钢网。传来源和新目录，`derive` 后以 `changes` 执行 `plan → apply → verify → finish`。
- `jlc_eda_repair_pcb` — 有已核实的部分布线检查点时，提供 `net`、`from`、`to`、`paths` 和 `purpose`，按需加 `vias`。先 `plan` 检查障碍和规则，再 `apply`、`verify`。
- `jlc_eda_export_pcb_dsn` — 传已绑定的工作 PCB 和 `requestId`，导出供外部布线器使用的 DSN。保留文件路径、SHA-256 和该请求 ID。
- `jlc_eda_import_pcb_ses` — 将同一 DSN 对应的 `exportRequestId`、`sesPath` 和 `sesSha256` 传回，`preservationPolicy` 设为 `strict_collinear_coverage`。按 `plan → apply → verify` 导入并复核。

### 收尾与制造交付 (3)

- `jlc_eda_finish_work_project` — 传工作副本、同一 `circuit` 及收尾 `requestId`。核对保存、独立磁盘读取和自有窗口关闭，检查 `persistenceVerified` 及返回的工作文件路径。
- `jlc_eda_stop_work_project` — 在受支持的路由超时、界面回滚或部分文件路由状态下，传原 `routeRequestId`、收尾请求和对应 `mode` 以保存现场。`operationSucceeded` 与 `designReady` 单独报告。
- `jlc_eda_export_manufacturing` — 传已保存成品的 `sourcePath`、新 `outputDirectory` 和 `requestId`。`generate` 产出 Gerber、BOM、贴片坐标和报告，`verify` 复核已捕获的文件，`refresh_previews` 更新预览。

### 规模与适用范围

多页合并校验每板最多 **12 页、500 个器件、256 个命名网络**。指定局部布线每批最多 **32 条连接**。增页时，新增贴片件及采用圆形镀通孔的器件可放到底面。独立阻容修改每阶段支持 1–2 个方向和几何兼容的常规两脚电阻或无极性 MLCC。[多页与布线用法](../skills/jlc-eda-project/references/usage.md) · [阻容修改](../skills/jlc-eda-project/references/passives.md)

<details>
<summary><strong>原生窗口、后台副本与中断恢复</strong></summary>

工作副本默认在后台打开。需要原生选料器或导入复核时，新建副本可指定 `renderMode: "visible"`。

- `needs_ui` 指明需要操作的窗口。完成原生步骤后，用同一请求核验。
- `pending` 或 `unknown` 表示写入结果待确认。保留副本、回执和 journal，先只读诊断。
- `ok` 对应当步操作，`closed` 表示工作副本已完成保存、独立回读及关闭。整板是否布通要看铜连接和严格 DRC 结果。

</details>

### 自动整理位号

正常导出后，在同一请求中以 `review_dfm` 检查制造文件。返回的 `silkPlan` 使用实际板框、阻焊、当前丝印、元件范围及原生文字尺寸，对全部有冲突的位号一起求解位置。默认把 0.15 mm 作为筛查净距。若要保留指定位号，使用同请求的 `plan_silk`，例如传 `"silk":{"locked":["J1"],"gap":0.2,"radius":4}`。只计算位置，项目、库和制造包保持不变。

支持 1～30 件的顶面双层小板，要求每个器件有一个可见、正交的顶层位号。有限搜索找不到可行解、锁定项有冲突、网表或档案过期时停止。若有 `changes`，由助手在新副本依次执行增量计划、应用、核验与关闭，最后重新导出和检查。全部可见位号保留字号、朝向及内容。固定封装图形的净距提醒不能用隐藏位号消除。

旧包若缺少位号层号，工具返回 `SILK_LABEL_LAYER_MISSING`，不会按器件所在面猜测。助手应核实原工程摘要，用新目录、新请求重新导出再复核。原始制造包不变。
