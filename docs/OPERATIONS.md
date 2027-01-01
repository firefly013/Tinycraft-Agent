# 配置、运行与观测参考

本文档覆盖本仓库的运行时配置与操作面：配置文件格式、环境变量与优先级、启动流程与运行产物、视觉/截图、结构化日志与请求日志、HTTP 管理口、`manual`/`monitor`/`supervise` 脚本、冒烟与测试命令，以及常见启动故障。

建筑系统的启用与 `mc-build` 配置见 [`BUILDING.md`](BUILDING.md)；模型工具契约见 [`TOOLS.md`](TOOLS.md)；开发流程见 [`DEVELOPMENT.md`](DEVELOPMENT.md)。

## 1. 配置文件与优先级

### 1.1 配置根目录

配置从**配置根目录**读取，默认是进程当前工作目录；环境变量 `CONFIG_ROOT` 可以把读取根目录指到别处（运行数据、日志和会话仍写到当前工作目录下的相对路径）。

配置根目录下：

```text
.env                      本地环境变量（可选，不入库）
providers/<id>.json       供应商配置（一个供应商一个文件）
bots/<name>/bot.json      这个 Bot 的配置（可缺省，缺省时全走环境变量/默认）
bots/<name>/*.md          可选的系统提示词、初始消息、人设文件
```

`.env` 的格式：每行 `KEY=VALUE`（可以加 `export ` 前缀），忽略空行和 `#` 开头的注释，去掉值外层成对的引号。加载时只填充进程环境里尚未存在的变量：**真实环境变量优先于 `.env`**。

### 1.2 供应商配置 `providers/<id>.json`

```json
{
  "id": "my-provider",
  "name": "显示名称（可选）",
  "module": "npm 包路径或相对配置根目录的模块文件",
  "factory": "导出工厂函数名",
  "defaultModel": "默认模型 id",
  "models": ["允许的模型 id（可选校验列表）"]
}
```

- `module` 以 `.` 开头或能在配置根目录解析为存在的文件时，按相对文件用 `import()` 加载；否则按 npm 包加载。
- 调用 `factory()` 得到 provider（或 `{ provider, ... }` 包装）；产出的 `provider.id` 必须非空，且与配置文件名 `<id>` 一致。
- `models` 填了且请求的模型不在列表里时，启动会打印警告但仍尝试；某些 provider 模块自身可能执行更严格的拒绝（例如只允许特定模型）。
- API key 由 provider 模块读取自己的环境变量；本仓库不统一规定 key 名。

### 1.3 Bot 配置 `bots/<name>/bot.json`

```json
{
  "provider": "my-provider",
  "model": "my-model",
  "thinking": "low",
  "systemPromptFile": "prompt.md",
  "initMessageFile": "init.md",
  "personaFile": "persona.md",
  "mc": { "host": "127.0.0.1", "port": 25565, "username": "Alice", "version": "1.21.4", "auth": "offline" },
  "combat": true,
  "toolChat": false,
  "build": {
    "mcBuildDir": "/path/to/mc-build",
    "architect": { "provider": "my-provider", "model": "architect-model" }
  }
}
```

字段语义：

| 字段                                                             | 类型    | 说明                                                                                                                                 |
| ---------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `provider`                                                       | string  | 供应商 id（对应 `providers/<id>.json`）                                                                                              |
| `model`                                                          | string  | 模型 id                                                                                                                              |
| `thinking`                                                       | string  | 思考等级；合法值 `off` / `minimal` / `low` / `medium` / `high` / `max` / `xhigh`（是否生效由模型/provider 支持情况决定）；默认 `low` |
| `systemPromptFile`                                               | string  | 相对 Bot 目录的系统提示词文件；显式配置但文件缺失会报错                                                                              |
| `initMessageFile`                                                | string  | 相对 Bot 目录的出生消息文件；显式配置但缺失会报错                                                                                    |
| `personaFile`                                                    | string  | 可选人设文件；非空内容会追加到系统提示词末尾的 `## 人设` 段                                                                          |
| `mc.host` / `mc.port` / `mc.username` / `mc.version` / `mc.auth` | —       | Minecraft 连接信息；`auth` 为 `offline` 或 `microsoft`；`version` 不写时自动探测                                                     |
| `combat`                                                         | boolean | 是否启用自动战斗/危险提醒；默认 `true`；手动 `attack` 工具不受影响                                                                   |
| `toolChat`                                                       | boolean | 是否在游戏公聊逐条打印工具调用；默认 `false`                                                                                         |
| `build.mcBuildDir`                                               | string  | `mc-build` 仓库根目录；配置后启用 9 个建筑工具                                                                                       |
| `build.architect.provider` / `build.architect.model`             | string  | 建筑子模型的供应商/模型覆盖；不写则沿用主模型                                                                                        |

`vision` 字段不是有效配置：视觉是强制依赖，始终启用（见第 4 节），旧配置里写 `"vision": true` 也不会被读取。

### 1.4 覆盖优先级

不同配置项的优先级并不完全相同，以实际启动代码为准：

| 配置项                                                    | 优先级（高 → 低）                                                                      |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 进程环境变量 vs `.env`                                    | 进程环境变量 → `.env` → 无                                                             |
| Bot 目录名                                                | `BOT` → `MC_USERNAME` → `BaselineBot`                                                  |
| 供应商                                                    | `bot.json` 的 `provider` → `MODEL_PROVIDER` → 无（必填）                               |
| 模型                                                      | `bot.json` 的 `model` → `MODEL_ID` → 供应商的 `defaultModel`                           |
| MC 连接                                                   | `bot.json` 的 `mc.*` → `MC_HOST`/`MC_PORT`/`MC_USERNAME`/`MC_VERSION`/`MC_AUTH` → 默认 |
| 思考等级                                                  | `THINKING` → `bot.json` 的 `thinking` → `low`（非法值启动报错退出）                    |
| 自动战斗                                                  | `bot.json` 的 `combat` → `COMBAT !== "0"`（默认开）                                    |
| 工具调用播报                                              | `bot.json` 的 `toolChat` → `TOOL_CHAT === "1"`（默认关）                               |
| 系统提示词                                                | `SYSTEM_PROMPT` → `systemPromptFile` → 内置 `SYSTEM_PROMPT`；人设内容追加在末尾        |
| 出生消息                                                  | `INIT_MESSAGE` → `initMessageFile` → 内置 `INIT_MESSAGE`                               |
| `mc-build` 目录                                           | `MC_BUILD_DIR` → `bot.json` 的 `build.mcBuildDir`                                      |
| 建筑子模型                                                | `bot.json` 的 `build.architect.*` → 主模型的供应商/模型                                |
| 其余环境变量（`TOOLS`、`SNAPSHOT`、压缩、预算、管理口等） | 仅环境变量                                                                             |

注意：`provider`/`model`/`mc.*`/`combat`/`toolChat` 是 **`bot.json` 优先于环境变量**；只有提示词、思考等级、建筑目录、上下文与运行开关由环境变量覆盖或仅环境变量控制。

## 2. 环境变量完整参考

除特别注明外，变量都从进程环境读取（`.env` 已提前灌入）。

### 2.1 运行身份与 Minecraft

| 变量          | 默认                                   | 说明                                                            |
| ------------- | -------------------------------------- | --------------------------------------------------------------- |
| `BOT`         | 取 `MC_USERNAME`，再默认 `BaselineBot` | 选择 `bots/<name>/` 目录；运行数据都写在这里                    |
| `CONFIG_ROOT` | 当前工作目录                           | 配置、供应商、`bot.json` 与提示词文件的读取根目录               |
| `MC_HOST`     | `127.0.0.1`                            | 服务器地址（`bot.json` 没写时生效）                             |
| `MC_PORT`     | 无（必填）                             | 服务器端口；`bot.json` 和该变量都没有时启动报错退出             |
| `MC_USERNAME` | `BOT`                                  | 游戏内用户名；也是没设 `BOT` 时的 Bot 目录名候选                |
| `MC_VERSION`  | 自动探测                               | 例如 `1.21.4`；建筑编译需要版本，未显式给时握手后会用服务器版本 |
| `MC_AUTH`     | `offline`                              | `microsoft` 时用正版认证，其余按 `offline`                      |

### 2.2 模型与提示词

| 变量             | 默认                  | 说明                                                                                     |
| ---------------- | --------------------- | ---------------------------------------------------------------------------------------- |
| `MODEL_PROVIDER` | 无                    | `bot.json` 没写 `provider` 时使用                                                        |
| `MODEL_ID`       | 供应商 `defaultModel` | `bot.json` 没写 `model` 时使用                                                           |
| `THINKING`       | `low`                 | `off`/`minimal`/`low`/`medium`/`high`/`max`/`xhigh`；覆盖 `bot.json`；非法值启动报错退出 |
| `SYSTEM_PROMPT`  | 内置                  | 直接作为系统提示词，优先级高于 `systemPromptFile`                                        |
| `INIT_MESSAGE`   | 内置                  | 直接作为出生后第一条消息，优先级高于 `initMessageFile`                                   |

### 2.3 行为开关

| 变量        | 默认 | 说明                                                                                                                                |
| ----------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `COMBAT`    | 开   | 设 `0` 关闭自动战斗/危险提醒（`bot.json` 的 `combat` 优先）                                                                         |
| `TOOL_CHAT` | 关   | 设 `1` 在游戏公聊逐条打印 `[tool] 名字 {...}`（参数为空对象时省略 `{...}`；`bot.json` 的 `toolChat` 优先）；单条消息按 256 字符分块 |

### 2.4 观测、管理与预算

| 变量           | 默认 | 说明                                                                                                                         |
| -------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------- |
| `TRACE`        | 关   | 设 `1` 把控制面每次转移打到终端                                                                                              |
| `ADMIN_PORT`   | 关   | 设成正整数端口开启本机 HTTP 管理口，只绑 `127.0.0.1`（见第 6 节）                                                            |
| `ADMIN_TOKEN`  | 无   | 管理口令牌；设置后所有请求必须带 `x-admin-token` 头                                                                          |
| `TOKEN_BUDGET` | `0`  | 单会话 token 上限；`0`、空、`unlimited`、`none` 表示不限（只统计不硬停）；只接受纯十进制非负安全整数明文，非法值启动报错退出 |

Token 预算细节：

- `TOKEN_BUDGET` 只接受纯十进制非负安全整数（不接受小数、科学计数法含 `1e-400`、负数、超出安全整数）；`0`/空/`unlimited`/`none` 为不限，其他非法值由启动配置解析输出单行错误并以 exit 1 退出，绝不回退成“不限”。
- 每次 provider 终态响应累计 `totalTokens`（没有则 `input + output`；本次为 0 时不打印也不调用更新），实时写 `state/token-budget.json`，并在控制台打印 `[budget] <used> / <limit 或「不限」> tokens`（有上限时追加 `（<百分比>%）`）。
- `state/token-budget.json` 的解析规则（主进程与 self supervisor 共用 `parseBudgetState`）：`used` 必填且为非负安全整数（原始 JSON 必须是纯十进制）；`limit` 可缺省（视为 0 = 不限），存在时必须是合法非负安全整数；`updatedAt`/`exhausted` 存在时校验类型。文件损坏、不可读或字段非法时显式失败（启动输出错误并 exit 1；self supervisor 按 fail-closed 停止运行并写 `bugs.jsonl`），不把未知当 0 重新累计。
- 达到上限时写 `state/token-budget-exhausted` 并退出；启动时发现已耗尽也会直接退出。累计用量跨重启保留。
- 预算状态也出现在管理口 `/status` 的 `budget` 字段。

### 2.5 小模型与上下文控制

| 变量                         | 默认              | 说明                                                                                                                                                                                                          |
| ---------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TOOLS`                      | 全部工具          | 逗号分隔的工具名子集；只把列出的工具交给模型（不存在的名字忽略；未配置建筑时建筑工具仍被过滤）                                                                                                                |
| `SNAPSHOT`                   | 全量              | 目前只识别 `small`：精简快照，只含 `body`、`position`、`backpack`、`blocks`、`entities`、`goal`、`meta`；其他值按全量处理                                                                                     |
| `SNAPSHOT_SECTIONS`          | 全量              | 逗号分隔的段落名，可精确指定快照段落；合法段落：`body`、`held`、`backpack`、`position`、`environment`、`entities`、`blocks`、`fluids`、`screenshot`、`goal`、`meta`。同时设置 `SNAPSHOT` 时以 `SNAPSHOT` 为准 |
| `TOOL_CHOICE`                | `auto`            | 设 `required` 时在请求体里强制 `tool_choice=required`（只在有工具时注入；压缩/摘要等无工具请求不带）；provider 不支持时可能返回 400                                                                           |
| `COMPACT`                    | 开                | `on`/空开启，`off` 关闭上下文压缩；其他值启动报错退出                                                                                                                                                         |
| `COMPACT_RESERVE_TOKENS`     | `floor(窗口/8)`   | 覆盖压缩预留 token；只接受纯十进制非负安全整数，非法值启动报错退出                                                                                                                                            |
| `COMPACT_KEEP_RECENT_TOKENS` | `floor(3×窗口/4)` | 覆盖保留最近上下文的 token 预算；规则同上                                                                                                                                                                     |
| `COMPACT_BACKGROUND_TOKENS`  | `floor(窗口/8)`   | 覆盖后台压缩 token 预算；规则同上                                                                                                                                                                             |

压缩阈值默认由当前模型 `contextWindow` 推导：reserve=`floor(W/8)`、keepRecent=`floor(3W/4)`、background=`floor(W/8)`；显式 `COMPACT_*_TOKENS` 逐项覆盖。窗口缺失/非法/过小（推导结果不为正或 keepRecent 不低于阻塞线）时显式报错；非法 `COMPACT`/`COMPACT_*_TOKENS` 经统一启动配置解析输出单行错误并以 exit 1 退出，不静默回退默认。

压缩摘要由项目侧钩子生成：把历史消息（完整保留工具结果与思考文本，不做字符裁剪）交给当前模型摘要；历史图片块始终以完整 base64 原样附进摘要请求，图片块损坏（非空 mimeType/base64 缺失）时拒绝压缩并报错；摘要输出上限直接使用模型 `maxTokens`，`maxTokens<=0` 或非法时拒绝压缩并报错。摘要失败（出错、返回工具调用、空文本、撞输出上限等）只记录 `compact.error`，保持上下文原样，不翻请求日志页；只有摘要成功产出并真正发生压缩时才翻页并记 `compact.info`。摘要产生的用量也计入用量账本。图片进模型前的缩放配置在供应商定义（`ali-token-plan-provider` / `siliconflow-provider`）里显式声明为全尺寸（`inputLimits.images.resize` 的 `maxWidth`/`maxHeight`/`maxBytes` 均为 `Number.MAX_SAFE_INTEGER`），即客户端不缩小或重编码本仓库的图片；这是客户端配置，不代表上游端点没有尺寸/字节限制。

### 2.6 建筑与辅助脚本

| 变量                                        | 说明                                                                                   |
| ------------------------------------------- | -------------------------------------------------------------------------------------- |
| `MC_BUILD_DIR`                              | `mc-build` 仓库根目录；优先级高于 `bot.json` 的 `build.mcBuildDir`；配置后启用建筑工具 |
| `RCON_HOST` / `RCON_PORT` / `RCON_PASSWORD` | 冒烟脚本的 RCON 连接，默认 `127.0.0.1` / `25575` / `tinycraft`                         |
| `SMOKE_*`                                   | 各冒烟脚本的参数，见第 8 节                                                            |

## 3. 启动流程与运行产物

启动顺序（`src/main.ts`）：

1. 读 `.env`（不覆盖已有环境变量）、`bots/<name>/bot.json`、`providers/<id>.json`，打开 provider 与模型。
2. 解析 MC 连接、思考等级、工具子集、快照配置、压缩设置、提示词与出生消息。
3. 初始化 Token 预算（若已耗尽则直接退出）。
4. 打开 `bots/<name>/session.db`（会话历史持久化）。
5. 若配置了建筑目录，初始化建筑调度器（构造时全量同步可复用组件库，失败不中断启动，逐条写入 `library` 模块日志）、蓝图/会话目录与子模型装配；未配置则隐藏 9 个建筑工具。
6. 视觉依赖检查：缺少 `prismarine-viewer`、`three`、`node-canvas-webgl` 或实体贴图资产时启动直接失败退出。
7. 构造身体（连接服务器、装反射/视觉/建筑原语）并启动装配线（Runner、工具注册、日志与请求 hooks）。
8. 若 `ADMIN_PORT` 有效，启动本机 HTTP 管理口（在等出生之前启动，连不上 MC 时仍可查看）。
9. 等待出生：没有固定超时兜底；当前连接出生或重连成功后才继续，连接明确出错（含 bot error）时输出原因并 exit 1，不带着未就绪身体启动模型。握手后若服务器报告了版本，更新建筑目标版本。
10. 发送启动消息：新会话发送初始目标（`INIT_MESSAGE`/文件）；已有历史时只发 `继续当前目标。`
11. 运行中把模型每轮文字直接发到游戏公聊（按行/256 字符分块）。

运行产物：

```text
bots/<name>/
├── bot.json                  Bot 配置（可选）
├── session.db                会话历史（SQLite，跨重启保留）
├── logs/
│   ├── agent-YYYYMMDD.log    结构化 JSONL 日志（按本地日期每天切文件）
│   └── request-001.log …     每一代上下文的最后请求快照
├── screenshots/
│   └── screenshot_<时间戳>.jpg
├── baritone/                 vendored baritone-mf 的世界缓存/设置数据（插件 dataDir）
└── build/                    仅在配置了 mc-build 时存在（见 BUILDING.md）
    ├── blueprints/
    ├── sessions/
    └── library/              可复用组件库（<blueprintId>.schem / <blueprintId>.json 镜像）

state/
├── token-budget.json         Token 用量与上限
└── token-budget-exhausted    预算耗尽停机标记
```

收到 `SIGINT` / `SIGTERM` 时打印当前控制面描述与最近轨迹，关闭管理口、身体、会话和存储后退出。

## 4. 视觉与截图

- 视觉没有关闭开关，依赖与资产是强制项：`prismarine-viewer`、`three`（固定在 `0.158.0`，因为 `node-canvas-webgl`/`gl` 只提供 WebGL1）、`node-canvas-webgl`、`canvas`、`gl`，以及仓库自带的 `assets/prismarine-viewer/textures/1.16.4` 实体贴图。启动时会检查前三个依赖和实体贴图哨兵文件，缺失则退出。
- 相机在角色**出生后**异步初始化：状态从 `loading` 变为 `on`（日志 `[vision] 相机就绪：<目录>`）或 `failed`（发三级 `system.error` 事件说明原因）。`/status` 的 `vision` 字段显示同一状态。
- 世界版本必须是 `prismarine-viewer` 原生支持的版本（当前渲染器最高支持到其版本表内的版本，通常是 1.21.4）；否则相机初始化失败、视觉降级为纯文本并发出事件说明，不会给模型画错的图。
- 每轮请求前先拍一张 JPEG（800×512，第一人称视角）再采世界快照，快照里的文件名、朝向和颜色统计都来自**同一帧**；图片作为 `image` 块附在请求末尾的用户消息里。拍不到（相机未就绪超过 10 秒、渲染失败）就只发文本。供应商定义（`ali-token-plan-provider` / `siliconflow-provider`）显式把客户端图片 resize 上限设为安全整数全尺寸（不缩小/重编码，详见 2.5 节）。
- 每帧在结构化记录（`LiveState.screenshot` 与帧记录）里固定包含朝向 `view: { yaw, pitch }` 和颜色统计 `color: { mean, p95, colouredFraction, grayscale }` 两个字段；读不到时值为 `null`（或内部坐标为 `null`），快照文本渲染不显示对应文字。`grayscale=true` 表示这一帧丢失颜色（认方块仍可用，但不要靠颜色判断材质）。
- 截图文件位于 `bots/<name>/screenshots/`。

## 5. 日志与请求追踪

### 5.1 结构化日志 `bots/<name>/logs/agent-YYYYMMDD.log`

- 按本地日期每天切到 `agent-YYYYMMDD.log`（管理器按当前时间求值文件路径，跨午夜后新日志写入新一天文件）。一行一个 JSON，公共字段 `ts`（ISO 时间）、`level`（`debug`/`info`/`warn`/`error`）、`mod`，其余字段原样保留（无法 JSON 序列化的值会替换为字符串 `'[unserializable]'`）；同步写盘，崩溃时最后几行也在；写失败不会拖垮 agent（首次失败在控制台提示，之后不刷屏）。`warn`/`error` 同时镜像到 stdout/stderr。
- 主要模块与内容：
  - `boot`：启动配置（bot/host/port/username/provider/model/thinking/vision/combat；自我进化模式带 `selfMode`）、视觉状态（`loading` → `on`/`failed` 的变化各一行）、关闭（含停机信号 `reason`）；
  - `provider`：每次模型请求终态（`provider`、`model`、`stopReason`、token 用量、`error`、`content` 类型列表，以及**请求前**采样的当轮世界快照字段 `snapshot`；采样失败时 `snapshot: null` 并带 `snapshotError`）；
  - `compact`：上下文压缩（原因、条数、保留位置、摘要失败错误）；
  - `event`：所有进入装配线的事件（`type`、`phase`、`key`、`kind`、`eventLevel`、`silent`、`text`、`payload`、`eventTs`）；事件等级 2–5 写在 `eventLevel`，不占用公共 `level`；
  - `trace`：控制面每次转移（`debug` 级；`TRACE=1` 同时打到终端）；
  - `guard`：守卫观测拒绝/跳过记录（`guard` 标识 + `detail`），当前来源包括 `dig-refusal`、`dig-liquid`、`footing`、`reach`、`goto-liquid`、`non-food`；baritone-mf 插件自身的日志目前走插件默认 console 输出，未接入本目录的结构化日志；
  - `reflex`：反射被准入拒绝/让位的观测（`event: 'blocked'`、反射名、原因）；
  - `library`：启动时建筑调度器全量同步可复用组件库的逐条错误（`message`，宿主路径已替换为 `build/library` / `build/blueprints` / `蓝图 <id>` / `[路径]`）；
  - `retreat`：安全撤退每轮/候选/受控行走的结构化记录；
  - `budget`：Token 用量更新；`memory`：每 60 秒一行 `rss`/`heap`。

### 5.2 请求快照 `bots/<name>/logs/request-<页>.log`

- 记录模型**这次实际收到的消息列表**，每次请求覆盖写当前页；头部是 `# request at <时间>`、`# round <本轮计数>`、`# page <页号>`、`# tools <工具名列表>`。
- 只有摘要成功产出并真正发生上下文压缩时才翻到下一页（`request-002.log` 对应压缩后的新一代上下文）；摘要失败/拒绝保持当前页原样。系统提示词的 section 也会展开打印（缺失段标 `(removed)`）。
- 进程重启后页号从 1 重新开始。

## 6. HTTP 管理口

`ADMIN_PORT=<端口>` 开启；只监听 `127.0.0.1`，没有 TLS 和用户体系。设置 `ADMIN_TOKEN` 后所有请求都要带 `x-admin-token: <token>`，否则返回 `401 {"error":"unauthorized"}`。请求体上限 64 KiB，超过返回 `413` 并带 `connection: close` 断开连接。响应都是 JSON。

| 方法与路径         | 作用                | 返回                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------ | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /status`      | 查看状态            | `{ username, uptimeSec, describe, action, vision, screenshot, budget, trace }`。`action` 是结构化的 `{ name, by: "model"                                                                                                                                                                                                                                                                                                                                                                              | "reflex", startedAt }`或`null`（空闲）；`vision`为`loading`/`on`/`failed`；`screenshot`为最近截图`{ file, takenAt }`或`null`；`budget` 为预算快照；`trace` 是最近的轨迹行 |
| `GET /logs?tail=N` | 读取 agent 日志末尾 | `{ file, fileKey, lines, startLine }`：每请求按 `AdminOptions.logFile` 求值当前日志文件（跨天切换后立即指向新文件）；`lines` 是物理连续行（空行按物理行保留）；不传 `tail` 返回全部行，传了则取最后 `max(1, floor(N))` 行并拒绝非有限数字（400）；`startLine` 是窗口首行的 0 基物理绝对行号；`fileKey` 是路径 + inode + mtime + size（文件不存在时为路径与 `missing` 用竖线连接），供外部控制器增量续读与识别重写/换日；文件不存在返回空数组、`startLine: 0` 与 missing key，其他读/stat 失败返回 500 |
| `POST /message`    | 注入一条用户消息    | 请求体 `{"text":"..."}`，文本去除首尾空白后不能为空；等价于有人在游戏里跟它说话（触发一次运行）；返回 `{ ok: true }`；坏 JSON/空文本返回 400                                                                                                                                                                                                                                                                                                                                                          |
| `POST /stop`       | 有序停机            | 调用 Runner 的 `Stop`，等待动作收尾与清理钩子；返回 `{ ok: true, result: "<Stop 回执>" }`                                                                                                                                                                                                                                                                                                                                                                                                             |

其他路径返回 404。管理口只适合本机开发/调试，不要暴露到公网；注入文本和游戏聊天一样属于不可信输入。

## 7. 运维脚本

### 7.1 `scripts/manual.ts`：不接模型的纯身体调试

```bash
node scripts/manual.ts --port 51234 [--host 127.0.0.1] [--user ManualBot] [--version 1.21.11]
```

参数也可用 `MC_PORT` / `MC_HOST` / `MC_USERNAME` / `MC_VERSION` 环境变量。交互命令：

| 命令                   | 作用                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------- |
| `snapshot`             | 打印当前世界快照文本                                                                  |
| `tools`                | 列出可直调的身体工具（排除 `Finish`/`Stop`/`UpdateGoal`/`findBlock` 与 9 个建筑工具） |
| `scan`                 | 让身体扫一次并等异步狩猎预检完成（会打印反射接管事件；回执「扫描完成」）              |
| `say <文字>`           | 在游戏公聊说一句                                                                      |
| `reflex <名字>`        | 手动跑一次反射执行体（如 `combat`、`eat`）                                            |
| `<工具名> <JSON 参数>` | 经 `checkArgs` 校验后直接调用身体原语，例如 `mineBlock {"x":10,"y":64,"z":3}`         |
| `quit`                 | 断开连接并退出                                                                        |

输入命令串行执行，避免两个动作同时抢身体。用于先验证寻路、挖掘、放置、拾取等身体行为，不烧 token，不读取 `bot.json` 的 provider。

### 7.2 `scripts/monitor.ts`：外部观察与卡死兜底

```bash
ADMIN_PORT=39002 BOT=alice node scripts/monitor.ts --port 39002 [--interval 2000] [--stuck 600] [--logdir bots/alice/logs]
```

- 轮询 `http://127.0.0.1:<port>/status` 与 `/logs`（常规增量用 `tail=200`），打印状态（控制面描述、当前动作/反射与持续秒数、预算、运行时间）与完整日志行（不跳过 debug/request、不抽字段，空行也按物理行保留）；同时写入 `<logdir>/monitor.log`（写失败首次提示，轮询继续）。
- 日志增量按物理行号 + `fileKey`：窗口越过未读行时重拉完整 `/logs` 后续读；`fileKey` 变化（换日/重写）、窗口为空或截断时全量重拉并从 0 重放。
- 默认 `--port=39002`、`--interval=2000`（最小 500ms）、`--stuck=600`（最小 60 秒）、`--logdir=bots/${BOT ?? 'agent'}/logs`；参数严格解析：未知/重复/位置参数、未知短选项、缺值与非法数字（含 NaN/Infinity/非整数）都直接报错退出，不静默失效。
- 动作持续忙超过 `--stuck` 秒且距上次自动 Stop 超过 60 秒时 `POST /stop`（只有 POST 成功才把本次计为一次自动 Stop）；预算使用超过 90% 时打印一次警告。
- 需要 agent 自己以同一端口开启 `ADMIN_PORT`；若设置了 `ADMIN_TOKEN`，monitor 会自动在请求里带 `x-admin-token` 头（使用同一环境变量）。

### 7.3 `scripts/supervise.ts`：外部控制器

```bash
ADMIN_PORT=39002 BOT=alice node scripts/supervise.ts --port 39002 [--stuck 600] [--restart-limit 8] [--logdir bots/alice/logs]
```

- 以当前工作目录启动 `node src/main.ts` 子进程，环境变量原样传递；**需要自己在环境里同时设置 `ADMIN_PORT=<与 --port 相同>`**，否则子进程不开管理口。
- 每 10 秒轮询一次：子进程已退出时，距上次启动超过 15 秒后重启（重启计数是**累计**的：超过 `--restart-limit` 默认 8 次后控制器记录原因、强杀并退出）；子进程还在但 `/status` 连续 90 秒无响应时强杀当前子进程并重启（同样受累计重启上限约束，超过后控制器退出）。`/status` 探测带与 90 秒上限联动的 Abort 预算，不会无限挂住。
- 空闲检测：`/status.budget.used` 超过 90 秒没有变化且当前不忙时，向 `/message` 注入一条「继续」消息（两次注入至少间隔 120 秒）。
- 卡死检测：动作持续忙超过 `--stuck` 秒且距上次 Stop 超过 60 秒时 `POST /stop`。
- 预算兜底：当预算上限 >0 且用量超过 99% 时强杀子进程，控制器记录原因并退出，不再重启。
- 子进程 stdout/stderr 分别追加到 `<logdir>/agent-console.log` 与 `agent-console.err.log`，控制器日志写 `<logdir>/supervisor.log`（写失败首次提示，不影响主流程）；默认 `--port=39002`、`--stuck=600`、`--restart-limit=8`、`--logdir=bots/${BOT ?? 'agent'}/logs`；参数同样严格解析，未知/重复/位置参数与非法数字直接报错退出。
- 若设置了 `ADMIN_TOKEN`，supervisor 的 `/status` 与 `/message`、`/stop` 请求会自动带 `x-admin-token` 头（与子进程共用同一环境变量）。

### 7.4 `scripts/self/supervisor.ts`：自我进化看门人与预算 fail-closed

- 默认每 1 秒检查 `state/restart-request`、预算状态与预算停机标记；收到重启请求先确认 worktree 工作区干净（未提交改动拒绝并写 `bugs.jsonl`），再走状态机（每次 Restart 成功清零崩溃计数，连续崩溃达到 `--max-crashes` 默认 3 停机；旧子进程的 exit/定时器按代次与阶段忽略，任一时刻最多一个子进程）。
- 预算判定与主进程共用 `parseBudgetState`：停机标记存在 → 按耗尽停机（退出码 0）；预算文件不存在 → 未耗尽；预算文件损坏/不可读/字段非法或 `exhausted:true` 与 used/limit 推导不一致 → 视为预算状态不可判定，fail-closed 停止运行（退出码 1），记录错误并写 `bugs.jsonl`，不启动子进程、不触发回滚。
- 参数严格解析（未知/重复/位置参数、非法数字直接报错退出）；首次 SIGTERM/SIGINT 有序停机等子进程退出（无固定超时），再次收到信号才强杀并退出。完整环境与状态文件见 [`DEVELOPMENT.md`](DEVELOPMENT.md)。

## 8. 测试与冒烟

| 命令                                      | 内容                                                                                                            | 环境/前置                                                                                                                                                                                                                                                                 |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm test`                                | `node --test` 跑 `tests/` 全部单测（不跑 vendor）                                                               | 无                                                                                                                                                                                                                                                                        |
| `npm run typecheck`                       | `tsc --noEmit`                                                                                                  | 无                                                                                                                                                                                                                                                                        |
| `npm run check`                           | 上面两项依次执行；提交前基线必须全绿                                                                            | 无                                                                                                                                                                                                                                                                        |
| `npm run test:baritone`                   | vendor/baritone-mf 的 vitest 测试                                                                               | 先在 vendor 目录 `npm ci`（需要 npm 缓存/网络）                                                                                                                                                                                                                           |
| `npm run build:baritone`                  | 重新构建 vendor/baritone-mf 的 `dist/` 与 worker                                                                | 同上；修改 vendor 源码后运行                                                                                                                                                                                                                                              |
| `npm run format` / `npm run format:check` | Prettier 格式化/检查                                                                                            | 无                                                                                                                                                                                                                                                                        |
| `npm run smoke`                           | 假身体 + 假反射（直接驱动 Runner，不涉及模型）：accepted → 抢占 → 检查点续做 → 完成                             | 无                                                                                                                                                                                                                                                                        |
| `npm run smoke:design`                    | 真实模型 + 真实 `mc-build`：设计 → 编译 → 交卷 → 蓝图落盘                                                       | `SMOKE_PROVIDER` 或 `MODEL_PROVIDER`、`MC_BUILD_DIR`（默认 `../mc-build`）；不连服务器；常用 `SMOKE_MODEL`/`SMOKE_BRIEF`/`SMOKE_SESSION_ID`/`SMOKE_TIMEOUT_MS`                                                                                                            |
| `npm run smoke:build`                     | 真实服务器 + `mc-build`：编译 → 命令施工 → 撤销（可选真实逐块放置）                                             | 服务器开放端口、bot 为 op（默认用户名 `ProtoCraft`）、`MC_BUILD_DIR`；`MC_PORT` 默认 25600、`MC_USERNAME` 默认 `ProtoCraft`、`SMOKE_ORIGIN`、`SMOKE_MODE`、`SMOKE_PLACE=1`                                                                                                |
| `npm run smoke:portal`                    | 真机建门并进入下界                                                                                              | 服务器开 RCON 且开放端口；`MC_HOST`/`MC_PORT`/`MC_USERNAME`、`SMOKE_X/Y/Z`、`SMOKE_MODE=obsidian 或 cast`；输入区由脚本用 RCON 铺平并给材料                                                                                                                               |
| `npm run smoke:mlg`                       | 真机逐项测试落地垫                                                                                              | 服务器开 RCON；`MC_HOST`/`MC_PORT`/`MC_USERNAME`、`SMOKE_X/Y/Z`                                                                                                                                                                                                           |
| `npm run smoke:goto`                      | 真机导航验收：竖井直达、未加载长距离、干路/过水、落水高度、液体守卫、掉血、取消、重连与 worker 失败 fail-closed | 1.21.4 服务器开 RCON 且开放端口；`MC_HOST`/`MC_PORT`/`MC_USERNAME`；不接模型；`--only=场景名,...` 可筛选、`--skip-bad-worker` 跳过失败场景；会在测试区 X≈4000–5600 / Z≈4000–5600 布置并覆盖结构，临时改 difficulty/自然回血/昼夜规则并在结束时恢复                        |
| `SMOKE_FRESH=1 npm run smoke:nether`      | 真机完整下界链路：建门 → 要塞 → 烈焰棒/粉 → 交易 → 末影之眼 → 回主世界                                          | 固定种子、关闭作弊、玩家非 op、`keepInventory=false`、`allow-nether=true`、难度 easy/normal；服务器开 RCON；`MC_HOST`/`MC_PORT`/`SMOKE_USERNAME`/`BOT`、`SMOKE_TIMEOUT_MS`（默认 2 小时）、`SMOKE_POLL_MS`（默认 10 秒）；`SMOKE_FRESH=1` 会先删除该 bot 的 `session.db*` |

`smoke:portal` / `smoke:mlg` / `smoke:goto` / `smoke:nether` 通过 `scripts/rcon.ts` 发命令：`RCON_HOST` 默认跟 `MC_HOST` 或 `127.0.0.1`，`RCON_PORT` 默认 `25575`，`RCON_PASSWORD` 默认 `tinycraft`，单条命令默认超时 15 秒（`smoke:nether` 查询背包/维度时显式覆盖为 10 秒）；无需在游戏里给 bot op 权限（铺平台/给物品用 RCON，施工权限按 `BuildAt` 模式决定）。

## 9. 常见启动故障

| 现象                                                                    | 原因与处理                                                                                                                                 |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `缺少供应商：Bot ... 没写 provider...`                                  | 在 `bot.json` 写 `provider` 或设 `MODEL_PROVIDER`                                                                                          |
| `供应商配置 <id> 不存在`                                                | 检查 `providers/<id>.json` 是否在配置根目录下                                                                                              |
| `供应商模块 ... 没有导出工厂 ...` / `provider id 是 ...`                | 检查 `factory` 名称与模块产出的 `provider.id` 是否和文件名一致                                                                             |
| `缺少 MC_PORT`                                                          | 在 `bot.json` 的 `mc.port` 或环境变量里给端口                                                                                              |
| `无效的 thinking 等级：...`                                             | 改成合法值（`off`/`minimal`/`low`/`medium`/`high`/`max`/`xhigh`）                                                                          |
| `视觉是强制依赖，缺少：...`                                             | `npm install` 补齐原生依赖；不要试图关闭视觉                                                                                               |
| `视觉是强制依赖，实体贴图资产不可用`                                    | 确认仓库 `assets/prismarine-viewer/textures/1.16.4` 存在                                                                                   |
| 日志 `[vision] camera init failed` / `[vision] failed` / `system.error` | 检查世界版本是否为渲染器支持版本（例如 1.21.4），以及 GL/canvas 环境                                                                       |
| 管理口请求 401                                                          | 请求带 `x-admin-token`；monitor/supervise 会读取同一 `ADMIN_TOKEN` 环境变量自动携带                                                        |
| `[budget] Token 预算耗尽` 并退出                                        | 增大/清空 `TOKEN_BUDGET`，或删除 `state/token-budget-exhausted`、`state/token-budget.json` 重新开始统计                                    |
| `无效的 TOKEN_BUDGET...` / Token 预算状态文件非法并 exit 1              | `TOKEN_BUDGET` 只接受非负安全整数明文或 `0`/空/`unlimited`/`none`；修复或删除损坏的 `state/token-budget.json` 后重启                       |
| 建筑工具没出现                                                          | 检查 `MC_BUILD_DIR` 或 `bot.json` 的 `build.mcBuildDir` 是否配置并指向包含 `src/cli.mjs` 的 `mc-build` 仓库                                |
| 设计会话无法继续                                                        | 查看事件 `design.failed` 文本与 `bots/<name>/build/sessions/<sessionId>/meta.json` 的 `lastError`；进程重启会把遗留 `running` 会话标为失败 |
