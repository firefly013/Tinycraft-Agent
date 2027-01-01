# 建筑系统参考与教程

建筑系统把「设计建筑」拆成三个角色：主模型负责派单、审稿和决定是否施工；建筑子模型（架构师）在持久会话里反复写脚本、编译、看图、自检，直到交付一份蓝图；身体负责把蓝图真正建到世界里，并能按施工前的现场快照撤销。

本文档覆盖本仓库里的建筑系统契约：启用配置、主模型与子模型工具、蓝图与会话产物、审稿包内容、两种施工执行器与撤销语义、失败处理和冒烟测试。建筑脚本语言、Builder API 和 `mc-build` 命令行参数由外部项目 `mc-build` 提供，其内置教程（`mc-build tutorial`）是那份接口的活文档；本文档在需要处给出入口与章节表，不复制会随外部项目漂移的参数表。

> 状态：实现完成。`npm run smoke:build` 覆盖真实服务器的「编译 → 命令施工 → 撤销 → 真实放置」；`npm run smoke:design` 覆盖真实模型的「写脚本 → 编译 → 交卷 → 落盘蓝图」。

## 1. 术语与职责边界

- **主模型**：运行在 `bot` 会话里的模型。配置建筑后工具面共 31 个（22 个核心工具 + 9 个建筑工具），它调用下文第 4 节的 9 个建筑工具，不直接写 `script.js`。
- **建筑子模型（架构师）**：由 `DesignBuild` 或 `SendToSubagent` 在后台启动的独立模型会话，只拥有读写脚本、调用 `mc-build`、查看产物和交卷的工具。
- **蓝图（blueprint）**：一个目录包，包含可重编译的源脚本 `script.js`、编译产物 `plan.schem`、元数据 `meta.json` 以及 `mc-build` 生成的预览图和 ASCII。
- **有效可复用**：蓝图 meta 的 `reusable === true` 且蓝图目录里存在 `plan.schem`。`ListBlueprints` 的过滤与行内标记、子模型 `listBlueprints` 的标记以及组件库内容都按这一口径；meta 为 true 但缺 `plan.schem` 不算可复用。
- **可复用组件库（library）**：`bots/<name>/build/library/`，是所有有效可复用蓝图的文件镜像；每个条目扁平存放 `<blueprintId>.schem`（`plan.schem` 的字节拷贝）与 `<blueprintId>.json`（蓝图元数据拷贝）。
- **设计会话（session）**：一次持续的设计任务。它有稳定的 `sessionId`，与 `blueprintId` 一一对应；每次成功交付产生一个递增的 `revision`。
- **施工**：身体按蓝图的 `plan.schem` 把方块放进世界。有命令模式和逐块放置两条路。
- **撤销**：按施工前记录的现场快照，把这次施工改过的格子还原。
- **`mc-build`**：外部独立仓库，负责把 JavaScript/可擦除 TypeScript 脚本编译成 Sponge `.schem`，生成六视图 PNG、ASCII 与 `SELFCHECK`，并把 `.schem` 转成施工计划。本仓库只通过其 CLI 交互，不实现建筑编译逻辑。

职责边界：

| 谁         | 负责                                                   | 不负责                     |
| ---------- | ------------------------------------------------------ | -------------------------- |
| 主模型     | 写需求、审稿、打回或接受、决定开工与撤销               | 直接修改脚本或蓝图文件     |
| 建筑子模型 | 写 `script.js`、运行 `mc-build`、按检查结果迭代、交卷  | 占身体、施工、决定产品需求 |
| 身体       | 施工、逐块放置、记录现场快照、撤销                     | 修改设计或临时改蓝图       |
| `mc-build` | 脚本编译、方块状态校验、渲染、SELFCHECK、emit 施工计划 | 连接服务器、施工           |

## 2. 启用与配置

### 2.1 前置条件

1. 克隆并安装 [`mc-build`](https://github.com/firefly013/mc-build)（至少包含其 `src/cli.mjs`）；配对的 `mc-build` 必须支持 `--manifest`（构建与预览把结构化结果写入临时清单，本仓库用它读取本次产出的图片与材料）与 `build --import-root`（把跨文件导入的牢笼根设为给定目录，供蓝图脚本解析 `../../library/` 组件）。本分支配套的 `mc-build` 还提供方块完整状态补全（计划保留蓝图原始状态，并附补全默认属性后的完整状态），以及自检/清单错误的新退出语义；`emit` 只要成功生成计划 JSON 就退出码 0，计划是否可执行由计划内 `ok` 表达（命令模式要求 `ok === true`）。
2. 本仓库依赖已安装（`npm install`），并且有一个可连接的 Minecraft Java 服务器。
3. 目标 Minecraft 版本已知：来自 `bot.json` 的 `mc.version` 或环境变量 `MC_VERSION`；连接服务器并完成握手后，也会用服务器报告的版本更新它。版本未知时，子模型的 `build` / `preview`、`finish` 和 `BuildAt` 会拒绝工作；逐块撤销会直接返回还原失败并保留现场快照（见 8.5）。

### 2.2 配置方式

建筑工具只在配置了 `mc-build` 目录时出现；未配置时这 9 个工具整组不交给模型。

`bots/<name>/bot.json` 示例：

```json
{
  "provider": "<provider-id>",
  "model": "<model-id>",
  "mc": { "host": "127.0.0.1", "port": 25565, "username": "Alice", "auth": "offline" },
  "build": {
    "mcBuildDir": "/path/to/mc-build",
    "architect": { "provider": "<architect-provider-id>", "model": "<architect-model-id>" }
  }
}
```

- `build.mcBuildDir` 或环境变量 `MC_BUILD_DIR`：`mc-build` 仓库根目录。环境变量优先。
- `build.architect.provider` / `build.architect.model`：可单独为子模型指定供应商和模型；不写则沿用主模型的 `provider` / `model`。思考等级沿用主模型的 `thinking`（默认 `low`）。
- 视觉（模型图片输入）是强制依赖：所有建筑主模型与子模型都直接接收图片。
  - 主模型在 `ReviewBuild` 里总是直接收到编译产出的六视图 PNG 与 `preview` 详细预览产出的 PNG；每张图前附一段 `图片：<标签>` 文本块（标签为视角名或预览输出文件名）。
  - 子模型调用 `runMcBuild` 的 `build` / `preview` 时，产出的 PNG 自动附在工具结果里（每张前同样附 `图片：<标签>` 文本块），直接看图判断。- 启用建筑时，主模型的系统提示词末尾会追加一条约束：`不要自己改脚本或蓝图；只有子模型修改。`

### 2.3 运行目录

启用后在 `bots/<name>/build/` 下创建三个根目录：

```text
bots/<name>/build/
├── blueprints/<blueprintId>/   蓝图目录（脚本、.schem、meta、预览与 ASCII）
├── sessions/<sessionId>/       设计会话目录（meta.json、conversation.db）
└── library/                    可复用组件库（扁平受管文件）
    ├── <blueprintId>.schem     对应蓝图 plan.schem 的字节拷贝
    └── <blueprintId>.json      对应蓝图元数据 BlueprintMeta 的拷贝（自描述）
```

组件库的不变量与同步：

- 库内容 = 所有有效可复用（meta `reusable === true` 且存在 `plan.schem`）蓝图的镜像；meta 为 true 但缺 `plan.schem` 不算可复用，组件库同步会撤回其条目。未知扩展名的文件不动（库只管理 `<blueprintId>.schem` 与 `<blueprintId>.json`，以及本机制残留的临时文件）。
- 建筑调度器构造时全量同步：有效可复用蓝图迁入库；蓝图目录不存在、meta 明确不可复用或缺少 `plan.schem` 的过期条目从库中撤回。全量同步不抛异常，逐项隔离失败：库根无法创建/不是目录或读取目录失败时记入错误结果并结束本次同步；单条目发布/撤回/清理失败记入错误结果并继续其它条目；调度器构造不因同步失败中断，错误通过可选回调 `onLibraryError` 逐条上报（`main` 写入 `library` 模块的结构化日志）。
- 蓝图目录存在但 meta 不可读时，本次同步跳过该 id 的组件库条目清理并报错，保留库内已有条目、不误删库镜像；meta 不可读包括 `meta.json` 缺失、非法 JSON，或合法 JSON 但字段缺失/类型不符、id 与目录名不符（形状损坏）；单条同步同样拒绝撤回并报错。修复 meta 后，下次同步按恢复后的 meta 发布或撤回。只有蓝图目录不存在、meta 明确不可复用或缺少 `plan.schem` 才撤回条目。
- 发布时先把两个文件写到临时文件（`.schem.tmp` / `.json.tmp`）再依次 rename 成目标名；单个 rename 是原子的，但两个文件不整体原子：第二个 rename 失败时会清理已替换的 schem 与旧的 meta 普通文件，使条目整体缺失，不保留新旧不匹配的一对；目录类障碍物不归本机制删除，障碍移除后下一次同步可重试发布。全量同步会清理本机制残留的 `.schem.tmp` / `.json.tmp`。
- 子模型每次成功交付更新 meta 后同步该蓝图；主模型调用 `MarkReusable` 后同步该蓝图。
- 显式声明可复用（主模型 `MarkReusable`）时缺少 `plan.schem` 会拒绝，meta 不变；全量或交付同步遇到缺少 `plan.schem` 只撤回库条目、不记错误；交付时同步组件库失败会回滚蓝图 meta（含 `updatedAt`）并把会话标为 `failed`，`MarkReusable` 同步失败同样回滚 meta 并回报失败（见 4.7、5.2、5.3）。面向模型与日志的错误文本会把宿主绝对路径替换成语义位置（`build/library`、`build/blueprints`、`蓝图 <id>`、`[路径]`）；被单引号或双引号包裹且含空格的宿主绝对路径也整体替换为 `[路径]`，不泄漏绝对路径。

## 3. 完整工作流

```text
主模型
  │ DesignBuild(brief, tags?)
  ▼
创建 blueprint + session（state=running, revision=0）
  │ 后台启动子模型：
  │   writeScript / readScript / runMcBuild(build…preview…check…assets) / listBlueprints
  │   finish(summary, tags, reusable)：内部重新编译，必须拿到 SELFCHECK 且通过
  ▼
设计完成事件 design.done（state=awaiting_review, revision=1）
  │
  ├─ ReviewBuild(sessionId[, preview]) ── 重新编译并返回完整审稿包
  │      ├─ 不满意 → SendToSubagent(sessionId, instructions)
  │      │            同一 conversation.db 重开，追加意见，后台修改 → revision+1
  │      └─ 满意   → AcceptBuild(sessionId)（只允许 awaiting_review）
  │
  ├─ ListBlueprints(query?, tag?, reusable?) ── 搜历史成品与可复用组件
  ├─ MarkReusable(blueprint[, reusable]) ── 声明/取消可复用并同步组件库
  └─ BuildAt(blueprint, x, y, z[, mode, clearAir]) ── 占身体锁施工
        └─ UndoBuild(blueprint) ── 按施工前快照还原
```

补充语义：

- 图片自动注入：子模型 `runMcBuild` 的 `build` / `preview` 产出的 PNG 自动附在工具结果里；主模型 `ReviewBuild` 的审稿包总是附带六视图与详细预览的 PNG。两者每张图前都附一段 `图片：<标签>` 文本块（标签为视角名或预览输出文件名）；审稿报告只写「已附图片（按顺序）」标签行，不出现图片文件路径，清单中有图片读不到时另起一行「缺失图片：<标签>」。
- 设计任务不占身体锁，`Stop` 不会取消子模型会话；多个设计会话可以并发，各自有独立的 `conversation.db`。
- 主模型可以做设计决策，但不能修改 `script.js`：要改内容只能通过 `SendToSubagent` 打回同一会话。
- 每次成功交付才会把会话 `revision` 加一，并更新蓝图 `meta.json` 中的尺寸、方块数、材料、tags、`reusable` 和目标版本，随后按最终可复用状态同步组件库；`reusable` 默认来源于子模型 `finish` 的声明，主模型也可以用 `MarkReusable` 在交付后设置或取消。主模型 `MarkReusable(true)` 会写入 `reusableByMain: true` 锁定优先级：后续子模型交付即使 `finish` 声明 `reusable: false` 也保持可复用，会话 `lastDelivery`、交付事件与组件库同步都按最终值；主模型 `MarkReusable(false)` 取消可复用并移除该字段，此后交付重新按 `finish` 的声明决定。组件库同步失败时回滚本次交付的蓝图 meta（含 `updatedAt`）并把会话标为 `failed`。失败或取消不增加持久化的 `revision`，但失败事件仍携带本次尝试的 `revision` 编号。
- 子模型运行期间，`ReviewBuild` 会被拒绝；`SendToSubagent` 在运行中或已取消的会话上也会被拒绝；`AcceptBuild` 只接受 `awaiting_review`；`MarkReusable` 在对应设计会话运行中也会被拒绝。
- 主模型调用 `DesignBuild` 和 `SendToSubagent` 时工具立刻返回 `accepted` 并结束本轮；完成、失败、取消分别以 `design.done`、`design.failed`、`design.cancelled` 三级事件唤醒主模型。`ReviewBuild`、`ListBlueprints`、`MarkReusable`、`AcceptBuild`、`CancelDesign` 是本地工具，结果立刻返回。

## 4. 主模型工具参考

所有工具都还有一个共有的必填参数 `descriptions`（字符串）：用一句话说明这次调用是为了干什么，不能为空。下表只列各工具自己的参数。

### 4.1 `DesignBuild`（本地工具，立刻返回）

派一个子模型设计建筑。

| 参数    | 类型   | 必填 | 说明                                         |
| ------- | ------ | ---- | -------------------------------------------- |
| `brief` | string | 是   | 要建什么：尺寸、风格、材料、用途             |
| `tags`  | string | 否   | 逗号分隔的标签，去空、去重；方便以后检索复用 |

返回值：`accepted：会话 <sessionId>（蓝图 <blueprintId>）已开始。`，本轮结束。

### 4.2 `ReviewBuild`（本地工具，立刻返回审稿包）

重新编译指定会话的蓝图脚本并返回完整审稿包，不修改脚本。

| 参数        | 类型     | 必填 | 说明                                                                                                                                                      |
| ----------- | -------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sessionId` | string   | 是   | 设计会话 ID                                                                                                                                               |
| `preview`   | string[] | 否   | 追加的 `mc-build preview` 参数数组，例如 `["preview","plan.schem","-o","detail.png","--persp"]`；只接受 `preview` 子命令，不接受 `--json` 与 `--manifest` |

行为与错误：

- 会话不存在：返回 `没有这个会话：<id>`；会话仍在运行：返回 `会话 <id> 正在运行，暂不能审稿`。
- 先以构建工作区（`bots/<name>/build`，由蓝图根 `bots/<name>/build/blueprints` 的父目录解析为绝对路径）为导入根重新编译 `script.js` 与 `plan.schem`；编译失败直接返回失败回执（含退出码与输出），不执行后续检查。
- 编译成功后运行 `mc-build check plan.schem --json`；`check` 失败不阻断审稿，会把退出码与输出原样写进报告。
- `preview` 只接受 `preview` 子命令，并拒绝 `--json` 与 `--manifest`（结构化输出会把绝对路径带回报告，`--manifest` 由系统内部占用）；`-o`/`--out` 必须是 `.png` 路径，必须落在当前**蓝图目录**内，不能是目录，不能是蓝图核心文件（`script.js` / `plan.schem` / `meta.json` / `undo.jsonl` / `undo.mode`），也不能与本次编译自检产出的图片或 ASCII 文件路径冲突（例如不能覆盖 `plan.main.png`、`plan.ascii.txt` 等）；含路径分隔符或以 `.schem` / `.png` 结尾的输入参数也必须在蓝图目录内——审稿的预览输入与写输出都限制在蓝图目录，而子模型 `runMcBuild` 的写选项同样只能在当前蓝图目录，读路径类位置参数则可到构建工作区 `bots/<name>/build` 以读取 `../../library/` 组件。违反任一条直接返回审稿失败：路径与子命令类错误在启动预览前拒绝，与本次编译自检产出的路径冲突在编译后判定。详细预览的 stdout/stderr 原样进入报告；该次预览产出的全部 PNG（单图或 `--orbit` 多帧）一并附在审稿包里。
- 审稿包总是直接附带图片：编译产出的六视图 PNG（默认 `main / south / east / north / west / top`，按顺序）加上 `preview` 产出的 PNG，以 base64 图片块附加，每张图前附一段 `图片：<标签>` 文本块。标签为视角名或预览输出文件的 basename（如 `detail.png`）；报告文本不出现图片文件路径清单（标签可以是视角名或预览输出文件名），只写一行 `已附图片（按顺序）：<标签列表>`（标签用 `、` 连接；无图时为 `（无）`）；清单中有图片读不到时另起一行 `缺失图片：<标签>`（不写路径）。
- 审稿包内容见第 7 节；返回结果不结束本轮，主模型可以直接阅读报告与图片。

### 4.3 `SendToSubagent`（本地工具，立刻返回）

把具体修改意见打回同一子模型会话，等下一次交付。

| 参数           | 类型   | 必填 | 说明                               |
| -------------- | ------ | ---- | ---------------------------------- |
| `sessionId`    | string | 是   | 设计会话 ID                        |
| `instructions` | string | 是   | 明确、可执行的修改意见；不能为空白 |

返回值：`accepted：已打回会话 <id>，目标 revision <当前+1>。`，本轮结束。错误情形直接返回 `打回没开始：<原因>`：会话不存在、会话正在运行、会话已接受、会话已取消、意见为空。`failed` 会话（包括进程重启恢复的失败）可以再次打回并开启下一 revision；`accepted` 与 `cancelled` 是终态，不能再打回。

### 4.4 `AcceptBuild`（本地工具）

接受当前 `awaiting_review` 的 revision。

| 参数        | 类型   | 必填 | 说明        |
| ----------- | ------ | ---- | ----------- |
| `sessionId` | string | 是   | 设计会话 ID |

返回 `已接受 <id>` 或 `<id> 当前状态不能接受`；会话不存在时返回错误说明。接受后再施工。

### 4.5 `CancelDesign`（本地工具）

取消一个正在跑的子模型会话，不影响身体动作。

| 参数        | 类型   | 必填 | 说明        |
| ----------- | ------ | ---- | ----------- |
| `sessionId` | string | 是   | 设计会话 ID |

返回 `已取消会话 <id>` 或 `没有在跑的会话：<id>`。取消会中止正在运行的子模型，状态落为 `cancelled` 并发出 `design.cancelled`。

### 4.6 `ListBlueprints`（本地工具）

直接搜索蓝图元数据：包含历史已完成的蓝图、未编译蓝图与可复用组件；按 `blueprintId` 关联设计会话摘要，不再需要先找子模型会话。找不到对应蓝图 meta（`meta.json` 缺失、非法 JSON，或合法 JSON 但字段缺失/类型不符、id 与目录名不符，以下称 meta 不可读）的设计会话仍保留为孤立会话行，排在蓝图条目之后；修复 meta 后恢复为正常蓝图条目。拿到 `blueprintId` 后可以直接用 `BuildAt(blueprintId, x, y, z)` 施工（`BuildAt` 支持任意有 `plan.schem` 的蓝图）。

| 参数       | 类型    | 必填 | 说明                                                                                                                                                                            |
| ---------- | ------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query`    | string  | 否   | 不区分大小写的子串过滤：蓝图条目匹配 `blueprintId`、`brief`、`tags` 与关联会话的 `sessionId`；孤立会话行匹配 `sessionId`、`blueprintId` 与会话 `brief`；空串视为不筛            |
| `tag`      | string  | 否   | 精确标签过滤：与蓝图 `tags` 中某一项完全相等；指定 `tag` 时不显示孤立会话行                                                                                                     |
| `reusable` | boolean | 否   | `true` 只看有效可复用（`reusable === true` 且已有 `plan.schem`，即组件库内容）；`false` 只看不可复用（含 meta 为 true 但缺 `plan.schem`，以及视为未入库的孤立会话行）；不给不筛 |

各条件之间是与关系；蓝图条目按蓝图创建时间倒序，孤立会话行排在蓝图条目之后。每行一条：

```text
蓝图条目：
<sessionId 或 -> <blueprintId> <尺寸或未编译> · <方块数> 格[ · <tags>][ · 可复用] [revision <N> <state>] | brief：<完整 brief>

孤立会话（蓝图 meta 不可读）：
<sessionId> <blueprintId> 未编译 revision <N> <state>[ | brief：<完整 brief>]
```

- 蓝图条目：`<sessionId>` 是与该蓝图关联的设计会话 ID；没有关联会话时写 `-`，并省略 `revision <N> <state>` 段。`<尺寸>` 形如 `7x8x7`；蓝图尺寸全为 0 时显示 `未编译`。标签按蓝图里的顺序用逗号连接（如 `· house,wood`）。`可复用` 标记只在有效可复用时出现（meta `reusable === true` 且存在 `plan.schem`）；meta 为 true 但缺 `plan.schem` 的蓝图不算可复用，不命中 `reusable:true`，命中 `reusable:false`。`brief` 原样完整输出，不截断。
- 孤立会话行：蓝图 meta 不可读时仍显示关联会话，修复 meta 后恢复为正常蓝图条目；按传入会话顺序以 `blueprintId` 去重（同一蓝图只保留第一条会话），排在蓝图条目之后；有会话 `brief` 时附 ` | brief：<完整 brief>`。孤立会话行不参与蓝图元数据过滤：未指定 `tag` 且 `reusable` 不为 `true` 时显示；指定 `tag` 不显示；`reusable:true` 不显示；`reusable:false` 把它视为未入库的不可复用条目而显示。蓝图 meta 仍存在（包括被过滤条件筛掉）的会话不会以孤立会话形式出现。
- 空结果返回 `（没有匹配的蓝图）`。

### 4.7 `MarkReusable`（本地工具）

声明或取消蓝图可复用，并同步可复用组件库。不占身体，结果立刻返回。

| 参数        | 类型    | 必填 | 默认   | 说明                                                      |
| ----------- | ------- | ---- | ------ | --------------------------------------------------------- |
| `blueprint` | string  | 是   | —      | 蓝图 id（蓝图根目录下的直接子目录名）                     |
| `reusable`  | boolean | 否   | `true` | `true` 声明可复用并发布到组件库；`false` 取消并移出组件库 |

返回与错误：

- 成功：`已声明可复用并加入组件库：<id>` / `已取消可复用并移出组件库：<id>`。
- 主模型声明优先级：`MarkReusable(true)` 写入 `reusable: true` 与 `reusableByMain: true`，后续子模型交付（`finish` 的 `reusable` 值）不能把它改回 `false`——保持可复用，会话 `lastDelivery`、交付事件与组件库同步都按最终值；`MarkReusable(false)` 写入 `reusable: false` 并移除 `reusableByMain`，此后子模型交付恢复按 `finish` 的声明决定。
- 蓝图 id 越界：`蓝图 id 越界：<id>`；蓝图不存在：`没有这个蓝图：<id>`。
- 该蓝图关联的设计会话正在运行：`蓝图 <id> 的设计会话正在运行，等交付后再改可复用标记`。
- 声明 `reusable: true` 但蓝图还没有 `plan.schem`：`蓝图 <id> 还没有 plan.schem，不能声明可复用`（meta 不变）。
- 同步组件库失败：`修改可复用失败：<原因>`；蓝图 meta 回滚到修改前（含 `updatedAt`），并尝试按回滚后的 meta 重新同步组件库条目（这次同步失败不掩盖原错误，下次全量同步会按恢复后的 meta 修正）。错误文本经路径清理，不含宿主绝对路径。

### 4.8 `BuildAt`（占身体的动作工具）

把指定蓝图建到世界坐标原点，原点对应蓝图最小角。可用于 `ListBlueprints` 返回的任意有 `plan.schem` 的蓝图（不限于最近交付的蓝图）。

| 参数          | 类型    | 必填 | 默认   | 说明                                                                           |
| ------------- | ------- | ---- | ------ | ------------------------------------------------------------------------------ |
| `blueprint`   | string  | 是   | —      | 蓝图 id；必须位于蓝图根目录内                                                  |
| `x`、`y`、`z` | int     | 是   | —      | 原点世界坐标                                                                   |
| `mode`        | string  | 否   | 自动   | `command` 或 `place`；其他值按未指定处理                                       |
| `clearAir`    | boolean | 否   | `true` | 仅 `command` 模式有效：空气格也写入（清场）；显式传 `false` 时只写蓝图非空气格 |

行为规则详见第 8 节。作为动作工具，它直接返回 `Accepted` 并结束本轮；完成或失败以一条 Tool 事件回来。

### 4.9 `UndoBuild`（占身体的动作工具）

按最近一次施工前的现场快照还原该蓝图所在区域。

| 参数        | 类型   | 必填 | 说明            |
| ----------- | ------ | ---- | --------------- |
| `blueprint` | string | 是   | 要还原的蓝图 id |

没有快照时返回 `没有可还原的现场：<id>`。撤销不登记续做：被抢占后不自动从一半继续（还原跑一半比不跑更糟）。作为动作工具，调用后返回 `Accepted`，结果由 Tool 事件送回。

## 5. 蓝图与会话产物

### 5.1 蓝图目录

蓝图 id 由 `brief` 的小写 ASCII 字母数字加连字符 slug 加 4 位随机十六进制组成（例如 `cabin-3f9a`）；`brief` 不含 ASCII 字母数字时 slug 退回 `build`。目录结构：

```text
bots/<name>/build/blueprints/<blueprintId>/
├── script.js       子模型写的源脚本（可重编译）
├── plan.schem      编译产物（施工输入）
├── meta.json       身份与元数据
├── plan.*.png      mc-build 生成的六视图预览（main / south / east / north / west / top）
├── plan.ascii.txt  侧影 ASCII（默认产物文件名）
├── plan.ascii-plan.txt 平面 ASCII
├── undo.jsonl      最近一次施工前的现场快照（JSONL，每格一行）
└── undo.mode       最近一次施工的模式（command / place）
```

`meta.json` 字段：

```json
{
  "id": "cabin-3f9a",
  "brief": "一座 7x8x7 的小屋",
  "tags": ["house", "wood"],
  "reusable": true,
  "size": { "x": 7, "y": 8, "z": 7 },
  "blocks": 154,
  "materials": { "oak_planks": 80, "stone_bricks": 24 },
  "mc": "1.21.4",
  "createdAt": "2026-01-01T00:00:00.000Z",
  "updatedAt": "2026-01-01T00:05:00.000Z"
}
```

- `materials` 是交付时取自编译自检结构化结果的「方块名 → 数量」（去掉命名空间和方块状态属性）。
- `reusableByMain` 是可选的优先级字段（`reusableByMain?: boolean`）：仅主模型 `MarkReusable(true)` 写入 `true`；主模型取消复用时移除该字段。
- 交付成功后由调度器整体更新 `tags`、`reusable`、`size`、`blocks`、`materials`、`mc`；`reusable` 默认由子模型 `finish` 交付时的声明决定，主模型可用 `MarkReusable` 设置或取消。存在 `reusableByMain: true` 时，后续子模型交付固定写入 `reusable: true` 并保留该字段（即使 `finish` 声明 `reusable: false`，会话 `lastDelivery`、交付事件与组件库同步也按最终值）；否则交付按 `finish` 声明写入且不残留该字段。有效可复用 = meta `reusable === true` 且存在 `plan.schem`，meta 为 true 但缺 `plan.schem` 时不算可复用。交付时组件库同步失败会回滚蓝图 meta（含 `updatedAt`）并把会话标为 `failed`。
- `meta.json` 按完整形状校验：文件缺失、非法 JSON，或合法 JSON 但字段缺失/类型不符、id 与目录名不符都按 meta 不可读处理；此时组件库同步保留已有条目并记错误，`ListBlueprints` 把关联会话显示为孤立行，修复 meta 后恢复。
- 组件复用：子模型可把可复用组件库作为相对当前蓝图目录的 `../../library/` 访问——先用 `runMcBuild(["assets", "../../library"])` 扫描 `<id>.schem`，再在脚本里 `builder.pasteSchem('../../library/<id>.schem', x, y, z)` 组合进新脚本；`listBlueprints` 中标“可复用”的蓝图 id 即库内文件名（仅有效可复用会标记）。主模型可用 `ListBlueprints(query, tag, reusable)` 搜索历史成品与可复用组件，并用 `MarkReusable` 维护可复用标记。

### 5.2 可复用组件库

`bots/<name>/build/library/` 与 blueprints、sessions 同级，扁平存放每个可复用组件的两个受管文件：

```text
bots/<name>/build/library/
├── <blueprintId>.schem   蓝图 plan.schem 的字节拷贝
└── <blueprintId>.json    蓝图元数据 BlueprintMeta 的拷贝（自描述）
```

- 不变量：库内容 = 所有有效可复用（meta `reusable === true` 且存在 `plan.schem`）蓝图的镜像；meta 为 true 但缺 `plan.schem` 不算可复用，同步会撤回其条目；未知扩展名的文件不动（全量同步只清理不受管的 `<id>.schem` / `<id>.json` 与本机制残留的 `.schem.tmp` / `.json.tmp`）。
- 同步触发：建筑调度器构造时全量同步（有效可复用蓝图迁入库、清理已取消/蓝图目录不存在/缺少 `plan.schem` 的过期条目）；子模型每次成功交付更新 meta 后同步该蓝图；主模型 `MarkReusable` 后同步该蓝图。
- 全量同步不抛异常、逐项隔离失败：库根无法创建/不是目录或读取蓝图目录/组件库目录失败时记入错误结果并结束本次同步；单条目发布/撤回/清理失败记入错误结果并继续其它条目；建筑调度器构造不因同步失败中断，错误逐条通过可选回调 `onLibraryError` 上报（`main` 写入 `library` 模块的结构化日志）。
- 蓝图目录存在但 meta 不可读（`meta.json` 缺失、非法 JSON，或合法 JSON 但字段缺失/类型不符、id 与目录名不符）时，跳过该 id 的组件库条目清理并报错，保留库内已有条目、不误删库镜像；修复 meta 后下次同步按恢复后的 meta 处理。只有蓝图目录不存在、meta 明确不可复用或缺少 `plan.schem` 才撤回条目。
- 发布：先写 `.<id>.<随机>.schem.tmp` / `.json.tmp` 再依次 rename 成目标名；单个 rename 是原子的，但两个文件不整体原子——第二个 rename 失败时会清理已替换的 schem 与旧的 meta 普通文件，让条目整体缺失（不保留新旧不匹配的一对；目录类障碍物不删除），障碍移除后可重试发布。全量同步会清理本机制残留的 `.schem.tmp` / `.json.tmp`。
- 失败与回滚：显式声明可复用（`MarkReusable`）缺少 `plan.schem` 时拒绝，meta 不变；全量或交付同步遇到缺少 `plan.schem` 只撤回库条目、不记错误；`MarkReusable` 或交付时同步组件库失败，都会回滚蓝图 meta（含 `updatedAt`；`MarkReusable` 还会按回滚后的 meta 尝试重新同步组件库，交付则把会话标为 `failed`）并回报失败。错误文本/事件/`lastError` 经路径清理（宿主绝对路径替换为 `build/library`、`build/blueprints`、`蓝图 <id>`、`[路径]`；被单引号或双引号包裹且含空格的宿主绝对路径也整体替换为 `[路径]`），不泄漏绝对路径。

### 5.3 设计会话

会话 id 形如 `session-<8 位十六进制>`。`bots/<name>/build/sessions/<sessionId>/` 下有：

- `meta.json`：`sessionId`、`blueprintId`、`brief`、`state`、`revision`、`createdAt`、`updatedAt`、可选的 `lastDelivery` 与 `lastError`。
- `conversation.db`：子模型的持久对话与工具状态。每次运行结束后关闭 Harness 与 SQLite；打回时重新打开同一数据库，所以子模型记得自己之前写过什么、改过什么。

状态流转：

```text
（新建）running ──交付成功──▶ awaiting_review ──AcceptBuild──▶ accepted（终态）
   │                              │
   │                         SendToSubagent
   │                              ▼
   │                           running（revision+1）
   ├─失败──▶ failed ──SendToSubagent──▶ running（revision+1）
   └─取消──▶ cancelled（终态）
```

- 进程重启后，启动时所有没有活动句柄的 `running` 会话会被恢复为 `failed`，`lastError` 记为 `进程重启，任务中断`；之后可以重新 `SendToSubagent` 继续。
- `SendToSubagent` 拒绝正在运行、已接受或已取消的会话；`failed` 会话可以再次打回，开启下一 revision。
- 同一会话同一时刻只允许一个活动运行任务。
- `lastDelivery` 保存最近一次成功交付的摘要、标签、可复用标记、尺寸、方块数、材料与 revision；其中可复用标记记录最终值（主模型 `MarkReusable(true)` 锁定期间即使 `finish` 声明 `reusable: false` 也记为 `true`）；失败时保留上一版，便于继续审稿。
- 交付时组件库同步失败会回滚蓝图 meta（含 `updatedAt`），会话转为 `failed`，`lastError` 与失败事件带路径清理后的原因；修复障碍后可按正常流程重新 `SendToSubagent`。

## 6. 建筑子模型（架构师）参考

### 6.1 工作区与工具

子模型的进程工作目录是当前蓝图目录 `bots/<name>/build/blueprints/<blueprintId>/`。写选项（`-o` / `--out` / `--shots`）只能落在当前蓝图目录内；读路径类位置参数允许落在构建工作区 `bots/<name>/build/` 内（以便读取 `../../library/` 组件）。可复用组件库位于相对当前蓝图目录的 `../../library/`；`build` 的跨文件导入牢笼根（`--import-root`）是构建工作区 `bots/<name>/build`，因此脚本可以直接引用 `../../library/<id>.schem`。它拿到的工具：

| 工具                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 参数                                                             | 行为                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `writeScript`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `content: string`（必填）                                        | 整份覆盖写 `script.js`，返回写入字符数                                                                                                                                                                                                                                                                                         |
| `readScript`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 无                                                               | 读回 `script.js`；没有时返回 `（还没有 script.js）`                                                                                                                                                                                                                                                                            |
| `runMcBuild`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `args: string[]`（必填，非空）                                   | 调用 `mc-build`；只允许 `tutorial` / `build` / `preview` / `check` / `assets` 五个子命令；`build` / `preview` 自动使用目标 MC 版本，产出的 PNG 自动附在结果里（每张前附 `图片：<标签>` 文本块）；`build` 自动注入 `--import-root <构建工作区>`；除目标版本与内部 `--manifest` / `--import-root` 外，调用方参数保留原样（见下） |
| `listBlueprints`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `query?: string`                                                 | 列出已有蓝图（id、尺寸、格数、可复用标记、tags）；`query` 匹配 id/brief/tags，不筛掉不可复用蓝图；仅有效可复用（meta `reusable === true` 且已有 `plan.schem`）的蓝图显示“可复用”标记，其 id 即 `../../library/<id>.schem`，可直接 `pasteSchem` 复用                                                                            |
| `finish`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `summary: string`、`tags: string`、`reusable: boolean`（均必填） | 交卷：重新编译 `script.js` → `plan.schem` 并校验 SELFCHECK；通过才结束运行                                                                                                                                                                                                                                                     |
| `runMcBuild` 的路径守卫：写选项 `-o` / `--out` / `--shots` 的值必须解析到**当前蓝图目录** `bots/<name>/build/blueprints/<blueprintId>/` 之内，越界返回 `输出路径越界：<值>`；若解析后正是当前蓝图目录根下的系统管理文件（`meta.json` / `meta.json.tmp` / `undo.jsonl` / `undo.mode`），返回 `不能写入蓝图系统文件：<值>`（子目录里的同名文件不属于系统文件，可写）；等号写法（`-o=` / `--out=` / `--shots=`）返回 `写路径选项不支持等号写法：<参数>（请用空格分隔参数）`；缺值或下一项以 `-` 开头返回 `<选项> 缺路径`。其他不以 `-` 开头、含路径分隔符或带 `.js/.ts/.schem/.schematic/.png/.json/.txt` 扩展名的位置参数（读取路径，如 `assets ../../library`、`preview ../../library/<id>.schem`）必须落在构建工作区 `bots/<name>/build` 之内，越界返回 `路径越界：<参数>`（例如 `../../../outside` 被拒绝）。所有拒绝都在启动子进程前返回；`--manifest` 与 `--import-root` 由系统保留，调用方传入一律拒绝（见下）。 |

`runMcBuild` 的目标版本规则只作用于 `build` / `preview`；`tutorial` / `check` / `assets` 不受影响、不注入版本：

- 目标 MC 版本未知：直接返回 `还不知道目标 MC 版本，不能编译或预览`，不启动子进程。
- 调用方传 `--data-version` 或 `--data-version=<值>`：直接拒绝，不启动子进程（`目标 MC 版本由系统指定为 <目标版本>，不要传 --data-version（系统会自动使用该版本）。`）。
- 调用方传 `--mc` 但缺值（包括 `--mc=`），或传入值与目标版本不一致：直接拒绝，不启动子进程（`--mc 由系统指定为 <目标版本>，不能缺值；不传 --mc 即可自动使用目标版本。` / `--mc 由系统指定为 <目标版本>，传入的 <值> 与目标版本不一致；请去掉 --mc 或改为 <目标版本>。`）。
- 显式传 `--mc=<目标版本>` 会规范化为 `--mc <目标版本>`；未传 `--mc` 时在子命令后自动注入 `--mc <目标版本>`。

子模型没有单独的读图工具：调用 `runMcBuild` 的 `build` / `preview` 时，`mc-build` 产出的 PNG 自动附在工具结果里，每张图前附一段 `图片：<标签>` 文本块（标签为编译六视图的视角名 `main`、`south` 等，或预览输出文件的 basename，如 `detail.png`），直接看图判断。除上述目标版本处理外，调用方给的参数保留原样；系统内部会自动插入/追加 `--manifest <临时文件>`，由 `mc-build` 把本次结构化结果写入清单，本仓库据此读取本次产出的图片与材料。`--manifest` 是系统保留选项，模型传入会被拒绝（`--manifest 由系统内部使用，不能传入`）。

`--import-root` 规则：`build` 会由系统自动注入 `--import-root <构建工作区>`（`bots/<name>/build`），把 `use` / `pasteSchem` / `drawImage` / `importMesh` 等跨文件导入的牢笼根设为工作区，供脚本解析 `../../library/` 组件（mc-build 默认用运行目录，且要求主脚本目录位于导入根之内）；`preview` / `tutorial` / `check` / `assets` 不注入。`--import-root` 同样是系统保留选项，调用方在任何子命令传入都会被拒绝（`--import-root 由系统内部使用，不能传入`）。

若本次清单列出的图片读不到，工具回执末尾追加 `[提示] 以下图片读不到：<标签列表>`（标签为视角名或文件名 basename，不输出落盘路径）。

`finish` 的交卷检查：

1. 目标 MC 版本未知时拒绝：`还不知道目标 MC 版本，不能交卷`。
2. 调用编译（等价于 `mc-build build script.js -o plan.schem --mc <版本> --import-root <构建工作区> --json`）；编译失败返回 `交卷失败：编译没过（退出码 N）` 与详情。
3. 必须拿到编译返回的 SELFCHECK 结果且 `ok === true`；没有拿到 SELFCHECK（例如自检结果异常或缺失）返回 `交卷失败：没有拿到 SELFCHECK 结果，先修脚本或重试编译。`；`ok !== true` 返回 `交卷失败：SELFCHECK 还有 N 个 error，先改脚本。`。
4. 通过后记录 `summary`、`tags`（按逗号拆分去空）、`reusable`，结束本轮；交付材料直接取自本次编译自检结果（不再额外调用 `emit` 统计），由调度器生成交付。

### 6.2 子模型的工作循环

子模型的系统提示词会按当前目标版本动态写明目标 MC 版本：已知时写 `目标 Minecraft 版本：<版本>（build/preview/finish 会自动使用该版本，不需要自己传 --mc/--data-version）。`；未知时写 `目标 Minecraft 版本：未知（服务器握手确定版本前，编译/预览/交卷会被拒绝）。` 其余要求：

0. 不确定命令参数、Builder API 或错误含义时，先查教程：`tutorial --list` / `tutorial <章节>`，不要猜。
1. 先写脚本并 `build`；编译产出的 PNG 自动附在工具结果里，直接看图判断；用 `--views` 只挑需要看的立面，不要每次都渲染全部。
2. 读 SELFCHECK 的坐标簇（悬空、不连通、楼梯无支撑）；用 `preview --crop` 放大问题区域，用 `--persp` 看空间感，用 `--ruler` 看大场地，用 `--ascii` 拿文本侧影；`preview` 产出的 PNG 同样自动附在工具结果里，直接看图判断。
3. 可复用组件库在 `../../library/`（相对当前蓝图目录），扁平存放可复用构件的 `<id>.schem` 与 `<id>.json`。复杂构件先用 `runMcBuild(["assets", "../../library"])` 扫描，再用 `builder.pasteSchem('../../library/<id>.schem', x, y, z)` 贴进当前脚本复用；`listBlueprints` 里标“可复用”（仅有效可复用）的蓝图 id 就是库内文件名。已有可复用构件直接用，不要重写。
4. 小建筑尽量在 3~6 次 `build` 内收尾；大建筑可以多，但每次 `build` 要解决一个具体问题，不要无限打磨。

正常循环：写脚本 → `build`（自动看图）→ 读 SELFCHECK 坐标簇 → `preview` 裁剪/透视（自动看图）→ 改 → `finish`。

### 6.3 `mc-build` 命令行入口

`mc-build` 的完整 CLI 与 Builder API 通过它自己的内置教程查询（活文档，不复制到本仓库）：

```bash
node src/cli.mjs tutorial --list
node src/cli.mjs tutorial overview
node src/cli.mjs tutorial quickstart
node src/cli.mjs tutorial coordinates
node src/cli.mjs tutorial builder-api
node src/cli.mjs tutorial build
node src/cli.mjs tutorial preview
node src/cli.mjs tutorial check
node src/cli.mjs tutorial assets
node src/cli.mjs tutorial emit
node src/cli.mjs tutorial selfcheck
node src/cli.mjs tutorial reuse
node src/cli.mjs tutorial errors
```

子模型可驱动的子命令与用途：

| 子命令     | 用途                                                  | 常用要点                                                                                                                                                                                                                                                                   |
| ---------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tutorial` | 查询内置完整教程                                      | `tutorial --list`、`tutorial <章节>`                                                                                                                                                                                                                                       |
| `build`    | 编译脚本、校验 palette、生成六视图/ASCII 与 SELFCHECK | 目标 MC 版本由本仓库自动注入（`preview` 与 `finish` 同样）；本仓库自动注入 `--import-root <构建工作区>`（`finish` 与 `ReviewBuild` 重编译同样；脚本可导入 `../../library/` 组件）；脚本默认 5 秒执行时限，可用 `--timeout` 放宽；`--views` 挑选视角；`--json` 给结构化结果 |
| `preview`  | 从 `.schem` 渲染指定视角或取景                        | 目标 MC 版本由本仓库自动注入；支持 `--view`、`--crop`、`--persp`、`--ruler`、`--ascii`、`--highlight-group`、`--highlight-unconnected`、`--orbit`、`--eye/--target` 等；PNG 默认正交，透视只用于等轴/自定义角度                                                            |
| `check`    | 校验 `.schem` 结构与 palette 合法性                   | 不替代 SELFCHECK；输出尺寸、origin、palette 大小、非法状态明细                                                                                                                                                                                                             |
| `assets`   | 扫描目录中的构件库与成品 `.schem`                     | 为复用找可用构件与资产；可复用组件库用 `runMcBuild(["assets", "../../library"])` 扫描                                                                                                                                                                                      |
| `emit`     | `.schem` → 命令 + 方块清单施工计划                    | 不由子模型直接调用：仅施工计划（`BuildAt`）在本仓库内部调用；交付材料统计来自 `build` 的自检结构化结果                                                                                                                                                                     |

`mc-build` 的脚本沙箱只暴露 `builder` 与 `use()` 两个全局；禁用 `Math.random()`、`Date.now()`、`performance.now()`（需要随机用 `builder.randomAt()`）以保证同脚本重跑逐格一致；未知方块名、非法状态、空产出、超时都会显式失败，不静默兜底。`build` 默认生成 `main / south / east / north / west / top` 六视图 PNG、`*.ascii.txt`、`*.ascii-plan.txt` 和 SELFCHECK 报告；图片顶部的事实栏直接给出网格尺寸、非空气格数、材料种数、悬空格数、楼梯数、不连通格数。

## 7. 审稿包

`ReviewBuild(sessionId[, preview])` 重新编译当前 `script.js`，返回一份完整文本报告，并总是直接附带 PNG。文本结构：

```text
建筑审稿：<sessionId> revision <N> / <blueprintId>
原始需求：<brief>
标签：<tags 或 （无）>
可复用：是/否
尺寸：<x>x<y>x<z> 或 未知
非空气方块：<数量>
palette：<状态数 或 未知>
材料：
{ 本次自检返回的材料清单；自检未返回时回退为蓝图 meta 的上一次交付材料 }

SELFCHECK OK/FAIL/未返回
错误：[...]
警告：[...]                      // 合并编译期警告与自检警告

CHECK：
<check --json 输出或失败详情>

ASCII 侧影：
<本次自检结果给出的 ASCII 侧影内容；缺失时（没有对应文件）>

ASCII 平面图：
<本次自检结果给出的平面图内容；缺失时（没有对应文件）>

[详细预览（退出码 N）：...]   // 仅传了 preview 时出现

已附图片（按顺序）：<标签列表>   // 标签用、连接；无图时为（无）
缺失图片：<标签列表>             // 仅清单中有图片读不到时出现
```

- 数据来源：`材料` 优先显示本次重新编译后 `mc-build` 自检返回的材料清单，自检未返回时才回退为蓝图 `meta` 上一次交付的材料；`警告` 合并编译期警告与自检警告（不再被空的自检警告遮蔽）；ASCII 侧影与平面图只读本次自检结果给出的路径，缺失（含自检未返回）显示 `（没有对应文件）`，不回退读取蓝图目录里可能残留的旧 ASCII 文件。
- 图片来自本次编译自检结果与详细预览产出：存在的 PNG 以 base64 图片块直接附加，不返回任何图片路径；每张图前附一段 `图片：<标签>` 文本块。标签按顺序为视角名（`main`、`south`、`east`、`north`、`west`、`top`）或预览输出文件的 basename（如 `detail.png`）；`preview` 产出的全部 PNG（含 `--orbit` 多帧）都会附上。报告文本写 `已附图片（按顺序）：<标签列表>`（标签用 `、` 连接；一张图都没有时写 `已附图片（按顺序）：（无）`），不出现图片文件路径清单；清单中有图片读不到时另起一行 `缺失图片：<标签>`（不写路径），读不到的图片不附加。- `check` 失败不会让审稿失败；报告里保留退出码和输出，供主模型判断。
- 审稿不修改 `script.js`，但会**重新编译并覆盖**蓝图目录里的 `plan.schem`、自检 PNG/ASCII，传入 `preview` 时也会写入预览 PNG；要改脚本或设计只能 `SendToSubagent`。重新编译以构建工作区（`bots/<name>/build`，由蓝图根父目录解析为绝对路径）作为导入根，与子模型 `build` / `finish` 一致，蓝图脚本可解析 `../../library/` 组件。

## 8. 施工执行器与撤销

### 8.1 模式选择

`BuildAt` 从蓝图目录的 `plan.schem` 调 `mc-build emit` 生成两种执行器共用的施工计划（命令列表、方块清单、forceload 范围与统计）。

模式选择规则（当前实现）：

1. 有续做检查点时以检查点里的模式为准（`command` 或 `place`），保证降级后不会回到命令模式。
2. 否则，显式 `mode: "command"` 或 `mode: "place"` 就用指定模式；未指定或其他字符串都按自动模式处理，自动模式先走 `command`。
3. 显式 `mode: "place"` 直接从逐块放置开始且不使用 `clearAir`；`command` 模式下如果世界校验失败且**没有显式指定模式**，自动降级为逐块放置，并把撤销模式改写为 `place`；显式 `mode: "command"` 失败时**不降级**，直接返回失败报告。
4. `clearAir` 默认为 `true`，只在命令模式生效：空气格也写入（清场）；显式传 `false` 时只写蓝图非空气格。降级到逐块模式时重新 `emit` 一份不带 `clearAir` 的计划（逐块模式从不写空气）。命令模式清场时，所有空气变体（`air`、`cave_air`、`void_air` 等）统一写为 `minecraft:air`，命令、方块清单、分组与状态统计口径一致；非清场仍跳过空气。

### 8.2 命令模式

前提：服务器允许该 bot 执行命令（例如 op 权限）。流程：

1. `mc-build emit` 只要成功生成计划 JSON 就退出码 0，计划是否可执行由计划内 `ok` 字段表达（存在超长命令时 `ok` 为 `false`，`tooLong` 列出这些命令；计划缺少 `ok` 或 `ok !== true` 也算不可执行）；读文件或参数错误才会非 0 退出。命令模式在发命令（含 forceload）前要求 `plan.ok === true`，不满足就一条命令都不发：若 `stats.tooLong > 0`，文案为 `施工计划不可执行：有 N 条命令超过 M 字符，服务器会拒绝。`（N、M 取自计划统计 `stats.tooLong`、`stats.maxCommandChars`；原版服务器硬上限为 256 字符）；否则报 `施工计划不可执行：施工计划未标记 ok=true（检查 mc-build 版本是否配套）`。
2. 施工计划里的状态字段分两组：`blocks[].state` 与 `commands[].state` 都是蓝图声明的原始状态串（可只声明部分属性），`commands[].text` 也按原始状态文本生成；`emit` 按原始状态文本分组，`stats.states` 统计原始状态去重数。状态串不得含空白：mc-build 校验层拒绝状态属性列表内或括号周围的空白（例如 `oak_stairs?facing = east`、`facing=east, shape=straight` 编译即报错）；`emit` 对来自外部未校验 `.schem` 的状态会去掉属性列表内空白后规范化输出（命令文本、`blocks[].state`、`blocks[].fullState` 与分组均无空白），所以计划里的状态串保证可执行，这是“原始状态串”的唯一规范化例外。`blocks[].fullState` 是补全全部属性与默认值的完整规范状态（属性顺序按目标版本方块数据；未知方块、未知或非法属性、非 `minecraft:` 命名空间或无法获取目标版本方块数据时，`fullState === state`）。下游判断“是否已满足”、逐块放完的状态校验、命令后的世界校验以及撤销时的原状态判断，都按蓝图声明的原始状态做属性子集比较：只比较蓝图写明的属性，不把游戏自动计算的属性（楼梯 `shape`、`waterlogged`、栅栏/红石连接、树叶 `distance` 等）当成硬目标；世界存在这类非默认自动属性时不得误判为未满足，也不得挖掉重放。蓝图显式写出的属性（例如 `shape=straight`）仍必须一致。
3. 先对施工区域分块执行 `/forceload add`，等区块加载（约 300ms）后再拍施工前现场快照。快照判断“这一格会不会被命令改到”时用 `blocks[].fullState ?? blocks[].state` 与当前世界比较：当前世界只要与完整默认状态有任何属性差异（包括 `outer_left` 这类非默认自动属性）就记录当前原状态，完全一致才不记；这样命令把游戏自动属性重置为默认值后仍能正确撤销。
4. 命令按每批 10 条发送，条间隔 50ms；每批发完等约 200ms，再按世界状态校验这一批每条命令覆盖的每个格子（与 `commands[].state` 原始声明状态做属性子集比较，不读服务器聊天回执）。命令是 `replace` 语义，重跑安全。
5. 校验通过后写检查点 `{ mode: "command", index: 已校验批次数 }`；某批出现不符立即停止，报告批次、不符格数与首个不符格（坐标、预期、实际）。校验未通过不写检查点。
6. 无论成功失败，`finally` 都发 `/forceload remove` 撤掉对应区块加载；清理失败不改变施工结果。
7. 全部批次通过后返回：`施工完成：<尺寸> · <格数> 格 · <命令数> 条命令，全部 <批数> 批校验通过（<格数> 格，命令模式）`。

已知注意点：重力方块（沙、砾石）放置后可能下落，命令模式按原位状态校验会判不符；应按规划器处理支撑顺序或在确认后换用逐块模式。

### 8.3 逐块放置模式

不需要 op，以玩家身份一块块放置。流程：

1. 规划器根据蓝图方块清单和当前世界状态生成有序步骤：从下往上（按 `y`、再 `z`、再 `x`）；按蓝图原始声明状态做属性子集比较，已经满足目标的格子跳过（不把游戏自动计算的属性当硬目标，不会误判已满足或挖掉重放）；未加载区块跳过；目标位置有别的方块且可挖时标记先挖；液体、基岩等不可挖的跳过；没有任何实心邻格可依附的跳过；解析不出放置物品的跳过；含方块实体数据的方块（`emit` 返回的 `blocks[].entity` 非空，如带文字的告示牌）在判断世界现状前直接跳过，原因写 `该方块含方块实体数据，逐块模式无法保留`，既不误判已满足，也不放空壳；命令模式不受影响。
2. 方块状态到放置物品的解析有唯一入口，规划与撤销共用，依据目标版本的方块与物品数据，不猜物品：
   - 挂墙变体（如 `*_wall_sign`、`*_wall_hanging_sign`、`*_wall_torch`、`wall_torch`、`*_wall_banner`、墙上的头颅、珊瑚墙扇等）映射到对应基础物品，这是有意保留的跨方块映射。
   - 有同名物品时通常用同名物品（如 `stone`、`oak_stairs`）；空心且带生长阶段的作物方块若恰好只掉一件与同名物品不同的物品，则按掉落物映射（如 `wheat`→`wheat_seeds`）；没有同名物品时按单件掉落映射（如 `redstone_wire`→`redstone`、`beetroots`→`beetroot_seeds`、`carrots`→`carrot`、`tripwire`→`string`）；`melon_stem` / `pumpkin_stem` 在支持的版本映射为对应种子；数据缺口才用显式映射补齐（如 `sweet_berry_bush`→`sweet_berries`）。`cave_vines`→`glow_berries` 等无法复现原方块状态的映射已删除，`bamboo_sapling` 等不满足这些规则的也不再映射。
   - `attached_*` 附着方块（如附着瓜茎）由生长自动形成，不能由种子直接放置，返回明确跳过原因。
   - 显式非默认可复现性属性均拒绝并给原因（默认值从目标版本方块数据推导，不写死）：
     - `age` 非默认（如 `wheat[age=7]`、`carrots[age=1]`、`cocoa[age=2]` 等）：种子/作物物品无法复现成熟度；未写 `age` 或等于默认 `age` 时允许。
     - 多数量/成对结构属性：显式指定 `candles`、`pickles`、`eggs`、`flower_amount`、`bites` 且值不等于该方块默认值，或 `half=upper`（门/高植物上半）、`part=head`（床头）→ 单次放置无法复现（需要多件物品或分块/成对放置）；裸名、显式默认值、`half=lower`、`part=foot` 允许；楼梯/活板门的 `half=bottom/top` 不受该规则影响。
   - 多件掉落（如 `potted_*` 需要花盆加植物）与无法用单件物品直接放置的方块（水、岩浆、火、传送门等）给出明确跳过原因。
   - 候选物品若存在同名方块、但其方块 id 与目标方块不同（如 `water_cauldron` / `lava_cauldron` / `powder_snow_cauldron`→`cauldron`、`*_candle_cake`→`*_candle`、`kelp_plant`→`kelp`、`big_dripleaf_stem`→`big_dripleaf` 等），返回原因：该物品放下只会得到另一个方块。
3. 开始前按解析出的物品汇总所需材料并按背包数量检查；不足时不开工，返回：
   ```text
   材料不足，未开工：
   <物品> 需要 <N>，只有 <M>
   ```
4. 每一步按固定顺序：先走到交互位置（先尝试能放置到目标面的 `place` 站位，失败回退到目标 `near` 3 格内；不设隐藏寻路超时；取消/Stop、掉血、寻路不可用不降级回退）→ 必要时挖掉现有方块（挖前按已就位位置检查液体风险，会引液体到身上就拒绝该块）→ 装备对应物品 → 放置 → 回读世界状态确认；每步结束后写检查点 `{ mode: "place", index: 已处理步骤数 }`。
5. 单块失败记为跳过并收集明细；连续失败 10 块整体停止并返回 `施工中断：连续失败 10 块` 与已放置/跳过数量；否则返回 `施工完成：计划 N 步，放置 P，跳过 S（逐块放置）` 及跳过明细。掉血（HealthDrop）或寻路不可用（NavigationUnavailable）中止整个计划（不跳过当前块继续、不推进检查点）；取消/Stop 抛出 `aborted`。
6. 规划阶段跳过的格子（方块实体数据、不支持的物品、区块未加载、没有可依附的实心面、现有方块不可挖等）会汇总进最终回执，格式为在原有 `施工完成：计划 N 步...` 之后追加（中断回执同样追加）：
   ```text
   规划跳过（S 格；蓝图共 T 格，其中已满足 M 格、计划 N 步）：
   (x,y,z) <原因>
   ...
   ```
   明细全量列出、不截断；没有规划跳过时不追加。含方块实体数据的格子跳过原因仍为 `该方块含方块实体数据，逐块模式无法保留`。
7. 逐块放置前会记录被改动格子的原状态，用于撤销；被抢占时先停掉寻路。
8. 放置目标允许在液体或上方有液体（放置会取代液体）；液体目标守卫只拦截最终身体目的地（`near`/`block`），不拦截 `place` 站位目标。

### 8.4 续做与检查点

- `BuildAt` 登记了续做钩子。被更高优先级反射抢占后，Runner 保存检查点；反射结束后按检查点里的模式和已完成进度继续，不重放已经校验通过的命令批或已经处理的步骤。
- 逐块模式检查点同时记录 `index`、`total`（当次规划步骤总数）。续做时会重新规划，已经满足目标的格子会被规划器从步骤里排除；续做起点按 `index - (total - 新步骤数)` 对齐到缩短后的步骤列表，不会因为步骤变短而跳过尚未处理的块。
- 续做时重新 `emit` 施工计划，但不会清空已有撤销快照：之前记录的现场仍然保留，已记录的格子不重复记录；命令模式在续做时只补拍尚未满足且未记录的差异。降级到逐块模式时立即写入 `place` 模式检查点（`index: 0`），续做不会回到命令模式。
- 被抢占和续做的概况会由 Runner 追加在最终回执末尾（`（中途被打断 N 次，共 ...ms，已从断点续做）`）。

### 8.5 撤销（UndoBuild）

- 每次新的 `BuildAt`（非续做）会重置该蓝图目录的撤销快照与模式标记。命令模式在发命令前按“施工前世界现状”对所有会被改动的格子拍快照（是否改动按 `blocks[].fullState ?? blocks[].state` 与当前世界比较，见 8.2）；逐块模式在每块被改动前记录旧状态；同一格只记一次。
- `UndoBuild` 读取最近一次快照，按记录的模式还原：
  - `command` 模式：用 `/setblock <x> <y> <z> <原状态> replace` 逐格恢复，不需要背包材料；先 forceload 相关区域，结束后撤掉；完成后清空快照与模式文件。
  - `place` 模式：逆序还原，先检查目标 MC 版本：未知时直接返回 `还原失败：还不知道目标 MC 版本，无法按逐块方式还原`，不挖任何方块、不删除撤销快照与模式文件。每格同样先 reach → 需要时 dig → equip → place（挖前按动作时刻判液体风险）；原状态是空气就挖掉当前方块并确认已变为空气；原状态不是空气时，先用与逐块规划相同的物品解析入口解析原状态对应物品（解析失败在挖掘前计入跳过，不破坏原方块），再挖掉当前方块、装备该物品并放回原状态（已满足原状态的格子幂等跳过），放完按原始声明状态做属性子集校验；放完状态不符或空气确认失败都计入跳过且不计入已还原。单格失败同样跳过并计数。掉血（HealthDrop）或寻路不可用（NavigationUnavailable）中止整个还原并保留未完成快照（回执“还原中断：…；剩余快照保留”，去掉故障后可续做）；取消/Stop 抛出 `aborted`。
- 仅当没有跳过且未中断时才清空撤销快照与模式文件：全部成功时回执为 `还原完成：restored 格，跳过 0`，命令模式为 `还原完成：N 格（命令）`；有跳过时保留快照与模式文件（可重试，已还原格幂等处理），回执为 `还原完成：restored 格，跳过 skipped（现场快照已保留，可重试）`。清空后再次 `UndoBuild` 返回 `没有可还原的现场：<id>`。- `UndoBuild` 不登记续做钩子；蓝图 id 越界、蓝图目录不存在等错误会在执行前拒绝。

## 9. 并发、失败与排查

- **多个设计会话**可以并行；每个会话有自己的 SQLite，互不影响。
- **同会话并发**：运行中再次 `SendToSubagent` 被拒绝；运行中 `ReviewBuild` 被拒绝；`AcceptBuild` 只允许待审状态。
- **`Stop`** 只作用于身体动作：会中断当前 `BuildAt`/`UndoBuild` 占用的身体并让它收手（两者没有登记额外清理钩子；`BuildAt` 命令模式在收尾时撤掉 forceload），不影响后台设计会话。
- **重启恢复**：进程重启后，遗留的 `running` 设计会话变为 `failed`（`lastError=进程重启，任务中断`），可用 `SendToSubagent` 续做；蓝图目录里的 `script.js`、`plan.schem` 与 `.schem` 不丢。
- **设计失败但脚本还在**：子模型没有通过自检或异常退出时，事件文本会说明失败原因，蓝图目录保留脚本，可在同一会话重新打回修改。
- **启动时组件库同步失败**：检查库根是否无法创建或不是目录、蓝图 meta 是否可读；启动不中断，错误逐条写入 `library` 模块结构化日志，修复后下次启动全量同步修正。
- **交付后落库失败**：组件库目录不可用或发布失败时，交付回滚蓝图 meta（含 `updatedAt`）并把会话标为 `failed`，`lastError` 与失败事件写入清理过宿主路径的原因；移除障碍后可 `SendToSubagent` 重新交付。
- **子模型 `runMcBuild` 被拒**：检查子命令是否在白名单（`tutorial` / `build` / `preview` / `check` / `assets`）、写选项 `-o`/`--out`/`--shots` 是否在当前蓝图目录内、是否用了等号写法或缺值、读取路径位置参数是否落在构建工作区内、是否传入系统保留的 `--manifest`/`--import-root`、是否传了 `--data-version` 或与目标不一致的 `--mc`；被拒调用不启动子进程。
- **审稿失败**：检查会话 id 是否存在、会话是否还在运行、目标 MC 版本是否已知、`script.js` 是否能编译、`preview` 是否用了 `preview` 以外的子命令或 `--json`/`--manifest`、预览输入/输出路径是否越出蓝图目录、`-o`/`--out` 输出路径是否是 `.png`、是否越界/为目录/试图覆盖蓝图核心文件（`script.js`/`plan.schem`/`meta.json`/`undo.jsonl`/`undo.mode`）或与本次编译自检产出的图片/ASCII 路径冲突。
- **施工失败**：检查目标 MC 版本、蓝图 `plan.schem` 是否存在、施工计划是否可执行（超长命令或未标记 `ok=true` 会报 `施工计划不可执行`）、`mc-build emit` 是否成功生成计划 JSON、材料是否足够、命令权限、区块是否加载、`mc-build` 路径是否配置正确。
- **施工/还原掉血或寻路不可用**：会中止并保留现场（撤销快照保留），排查后可续做。- **施工降级**：默认模式先尝试命令，若世界没有按计划改变（通常是无 op 权限）会自动降级逐块；如果希望确认权限问题不被掩盖，使用显式 `mode: "command"`。
- **撤销不生效**：确认最近一次 `BuildAt` 是哪个蓝图、是否已经被新一次施工重置快照、还原是否使用同一蓝图 id；`UndoBuild` 只会按最近一次施工的模式与快照还原。逐块撤销有跳过时会保留快照与模式文件，修复后可重试。

## 10. 测试与冒烟

| 命令                   | 覆盖内容                                                                                                                    | 前置条件                                                                                     |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `npm run check`        | TypeScript 检查 + 全部单测：会话存储、调度状态机、审稿包、规划器、命令/逐块执行器、撤销                                     | 无外部依赖                                                                                   |
| `npm run smoke:design` | 真实模型 + 真实 `mc-build`：`DesignBuild` → 子模型写脚本/编译/交卷 → 落盘蓝图；支持 `SMOKE_SESSION_ID` 恢复同一会话继续设计 | `SMOKE_PROVIDER` 或 `MODEL_PROVIDER`、`MC_BUILD_DIR`（默认 `../mc-build`）；不连服务器       |
| `npm run smoke:build`  | 真实服务器 + 真实 `mc-build`：编译 → 命令施工 → 校验 → 撤销 → 可选真实逐块放置                                              | 服务器在跑，bot 用户名为 op（默认 `ProtoCraft`），`MC_BUILD_DIR`；`SMOKE_PLACE=1` 才跑逐块段 |

`smoke:design` 常用环境变量：`SMOKE_PROVIDER`、`SMOKE_MODEL`、`SMOKE_BRIEF`、`SMOKE_SESSION_ID`、`SMOKE_TIMEOUT_MS`（默认 600000）、`MC_VERSION`（默认 `1.21.4`）、`BOT`、`MC_BUILD_DIR`。

`smoke:build` 常用环境变量：`MC_HOST`、`MC_PORT`（默认 25600）、`MC_USERNAME`（默认 `ProtoCraft`）、`MC_VERSION`（默认 `1.21.4`）、`MC_BUILD_DIR`、`BOT`、`SMOKE_ORIGIN=x,y,z`、`SMOKE_MODE=command|place`、`SMOKE_PLACE=1`。

单元测试分层：

- 会话存储：meta、原子写、重启恢复；
- 调度：revision、打回、接受、取消、并发、主模型可复用优先级与交付落库失败回滚；
- 组件库与蓝图检索：有效可复用语义、发布/撤回/全量同步失败隔离与临时文件清理、主模型声明优先级、`MarkReusable` 回滚、`ListBlueprints` 过滤与孤立会话行格式；
- 子模型会话：路径守卫（写选项限蓝图目录、读取限工作区）、目标版本、工具回执与图片注入；
- 审稿：假 `mc-build` + 真文件，验证报告、ASCII、图片与失败路径；
- 执行器：假 bot 验证命令/逐块、检查点、降级、撤销；
- 端到端：上面的两个冒烟脚本。
