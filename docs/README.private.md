# Mindcraft Baseline

> 历史文档：这是移植前旧仓库（Mindcraft Baseline）的 README，测试数量、目录与功能都已过时。
> 当前说明见仓库根目录的 `README.md`。

一个薄到一天能读完的 Minecraft Agent。设计基线见 [BASELINE.md](BASELINE.md)。

## 三条分层规则

- **执行者**（反射 / 长动作）可以有策略：打得过才打、挖不到就换目标。
- **仲裁者**（控制面）只回答"谁在动身体"，不裁决"该不该"。
- **工具**只校验输入，不裁决意图。

## 目录

```
src/core/    事件 + 控制面 + 反射层 + 轨迹（不认识领域）
src/shared/  工具声明、输入校验、LiveState 结构与渲染
src/agent/   pi-durable 装配、装配线（Runner）、一个 bot 的接线、自我修复运行时、日志
src/body/    14 个工具声明、mineflayer 身体与原语、全局自动拾取、每轮快照采样
src/body/vision/  截图管线（prismarine-viewer + GL）
src/prompts.ts  所有提示词与工具说明（改行为只改这里）
scripts/self/   自我修复：supervisor、采纳
providers/     供应商配置（一个供应商一个 JSON）
examples/      Bot 配置模板
tests/       187 个测试（node --test 直接跑 TS）
```

## 运行

需要 Node ≥ 22.18（直接跑 TypeScript，不需要构建）、一个对局域网开放的 Minecraft 世界。

```bash
# Windows PowerShell
$env:DEEPSEEK_API_KEY = "sk-..."
$env:MC_PORT = "51234"
npm start
```

| 环境变量                      | 默认                          | 说明                                                                                                         |
| ----------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `MC_HOST`                     | `127.0.0.1`                   | 服务器地址                                                                                                   |
| `MC_PORT`                     | **必填**                      | 局域网世界的端口（也可写在 `bots/<name>/bot.json`）                                                          |
| `MC_USERNAME`                 | `BaselineBot`                 | 游戏内名字；也是默认的 Bot 目录名                                                                            |
| `BOT`                         | 同 `MC_USERNAME`              | 选哪个 Bot 目录（`bots/<name>/`）                                                                            |
| `MC_AUTH`                     | `offline`                     | `offline` 或 `microsoft`                                                                                     |
| `MC_VERSION`                  | 自动                          | 例如 `1.21.11`；**开视觉时必须是渲染器原生支持的版本（当前 1.21.4）**，否则视觉自动关闭、只出文本            |
| `MODEL_PROVIDER` / `MODEL_ID` | `deepseek` / `deepseek-flash` | `bot.json` 没写时用                                                                                          |
| `THINKING`                    | `off`                         | 思考模式，**环境变量优先**：`off` / `low` / `high` / `max`（deepseek-flash 实际可用这四档；`medium` 不支持） |
| `DEEPSEEK_API_KEY`            | —                             | DeepSeek 的 key                                                                                              |
| `SYSTEM_PROMPT`               | `src/prompts.ts`              | 系统提示词（优先级最高）                                                                                     |
| `INIT_MESSAGE`                | `src/prompts.ts`              | 出生后发给模型的第一句话（优先级最高）                                                                       |
| `TRACE`                       | 关                            | 设 `1` 时把控制面每次转移打到控制台（退出时还会打印最近 40 行）                                              |
| `COMBAT`                      | 开                            | 设 `0` 关闭自动战斗（KillAura 与危险提醒）；手动 `attack` 工具仍可用                                         |
| `TOOL_CHAT`                   | 关                            | 设 `1` 在游戏聊天框里逐条打印模型的工具调用（`[tool] 名字 {...}`）                                           |
| `ADMIN_PORT`                  | 关                            | 设成端口号（如 `8787`）开启本机 HTTP 管理口，只绑 127.0.0.1                                                  |
| `ADMIN_TOKEN`                 | —                             | 管理口令牌；设了就要求请求头 `x-admin-token`                                                                 |
| `TOKEN_BUDGET`                | `0`                           | 单次会话的 token 上限；默认 `0`（或 `unlimited`/`none`）表示不限（只统计，不硬停）                           |

会话落在 `bots/<名字>/session.db`，重启接着用。

## 配置：供应商文件 + Bot 目录

```
providers/<id>.json      一个供应商一个文件
bots/<name>/             一个 Bot 一个目录
├── bot.json             引用哪个供应商/模型、提示词/人设文件、MC 连接
├── persona.md           可选：人设（预留 ST 角色卡）
├── session.db / logs/ / screenshots/
```

`providers/deepseek.json` 自带（官方 endpoint `https://api.deepseek.com`），长这样：

```json
{
  "id": "deepseek",
  "module": "@earendil-works/pi-ai/providers/deepseek",
  "factory": "deepseekProvider",
  "defaultModel": "deepseek-flash",
  "models": ["deepseek-flash", "deepseek-v4-pro"]
}
```

换供应商 = 加一个 `providers/<id>.json`（module/factory 指向 pi-ai 的 provider 模块），Bot 里写 `"provider": "<id>"`；`models` 是可选校验列表。API key 仍由对应 provider 读自己的环境变量（如 `DEEPSEEK_API_KEY`）。
`module` 除了 npm 包，也可以写**仓库里的相对路径**（按配置根目录解析），用来接自建/本地 OpenAI 兼容接口：

```json
{
  "id": "siliconflow",
  "module": "src/agent/siliconflow-provider.ts",
  "factory": "siliconflowProvider",
  "defaultModel": "Qwen/Qwen3.5-4B",
  "models": ["Qwen/Qwen3.5-4B"]
}
```

`providers/siliconflow.json` 就是这个例子：硅基流动的 OpenAI 兼容接口，**只允许免费模型 `Qwen/Qwen3.5-4B`**（模型白名单写死在 provider 里，配错付费模型会拒绝启动）。key 放 `.env` 的 `SILICONFLOW_API_KEY`。

## 小模型模式（4B 级）

小模型上下文小、不会自己规划，所以这几处都可以从环境变量收：

| 变量                                                    | 作用                                                                                                                                   |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `TOOLS`                                                 | 只把列出的工具交给模型，例如 `goTo,mineBlock,collectBlock,craft,inventory,placeBlock,furnace,Stop`                                     |
| `SNAPSHOT`                                              | `small` = 精简快照（去掉装备耐久/天气/截图段）；也可以用 `SNAPSHOT_SECTIONS=body,position,...` 精确指定                                |
| `TOOL_CHOICE`                                           | `auto`；设 `required` 时在请求体里强制 `tool_choice=required`（有工具时才注入），小模型不再"只回文字不调工具"；provider 不支持时会 400 |
| `COMPACT_RESERVE_TOKENS` / `COMPACT_KEEP_RECENT_TOKENS` | pi-durable 上下文压缩阈值（默认 4096 / 8000）；`COMPACT=off` 关闭                                                                      |
| `SILICONFLOW_CONTEXT` / `SILICONFLOW_MAX_TOKENS`        | 模型元数据里的上下文窗口/输出上限（压缩按这个算）                                                                                      |

配套两个脚本：

- `node scripts/monitor.ts --port 39002`：轮询 admin 口，实时打印状态与日志，动作卡死自动 `POST /stop`；
- `node scripts/supervise.ts --port 39002`：外部控制器，起 agent 子进程，崩了重启、admin 口失联重启、卡死 Stop、预算耗尽停机。

`bots/<name>/bot.json`：

```json
{
  "provider": "deepseek",
  "model": "deepseek-flash",
  "systemPromptFile": "prompt.md",
  "initMessageFile": "init.md",
  "personaFile": "persona.md",
  "mc": { "host": "127.0.0.1", "port": 51234, "username": "Alice" },
  "vision": true,
  "combat": true,
  "toolChat": true
}
```

- 用哪个 Bot：`BOT=alice npm start`（不设就用 `MC_USERNAME`，再默认 `BaselineBot`）。
- `"combat": false` 关掉自动战斗（KillAura/危险提醒）；手动 `attack` 工具不受影响。
- 优先级：环境变量（`SYSTEM_PROMPT` / `INIT_MESSAGE` / `MODEL_*` / `MC_*` / `COMBAT` / `THINKING` / `TOOL_CHAT`）> `bot.json` > 内置默认。
- `personaFile` 有内容会追加到系统提示词末尾（`## 人设`）。现在不需要；以后接 ST 角色卡就用这个字段。
- 模板：`examples/bots/alice/bot.json`，复制到 `bots/<name>/` 改成自己的。
- 自我修复跑在 worktree 里：配置/人设从主仓库读（自动设 CONFIG_ROOT），会话/日志/截图仍写 worktree。

### 只验身体（不接模型、不烧 token）

```bash
npm run manual -- --port 51234
```

连上后：

```
stats                          拍一张快照
tools                          列出工具名
mineBlock {"x":10,"y":64,"z":3} 直接调工具
scan                           扫一次（会打印反射接管事件）
reflex combat                  手动跑一次反射
say 你们好                      在公聊说话
quit
```

用来先确认寻路、挖矿、放方块、拾取这些身体行为是通的——真机问题先在这一层排除，别和模型问题混在一起。

## 自我进化（可选）

机器人可以改自己的代码：不只是修 bug，任何它觉得不合理的地方都可以改；但必须遵循 **Less is More**——能删不加、最小改动、一次一件事、测试绿了再提交。它跑在一个独立 worktree 里，那个 worktree 就是它全部的世界；改完写重启请求，supervisor 重启应用，坏了自己回滚。

```bash
node scripts/self/supervisor.ts   # 首次会创建 ../tinycraft-labs-self 这个 worktree，然后启动
node scripts/self/adopt.ts        # 打出它的 diff/日志，确认后 fast-forward 合入当前分支
```

- 自我进化模式下工具面 = **14 个游戏工具 + 5 个自我进化工具**（`read` / `write` / `edit` / `shell` / `Restart`；Windows 上用 `powershell`）。
- 它按"任何不合理都可以改，但 Less is More"的流程做事：能删就不加，不新增依赖/工具/抽象层，一次只改一件事；行为变化必须有回归测试；改完跑 check/smoke，净增行数应为负或接近零。**宿主不设补丁门禁**——改动最终由人 review 筛选。
- 改完必须提交，然后调用 `Restart` 工具：**工作区有未提交改动时 Restart 会拒绝**（supervisor 侧也会再查一次）。提交干净才重启。**任何时刻崩了都回滚一个提交**（坏版本打 tag 留着），退到能跑的版本；连续 3 次崩溃停机。
- **Token 预算**：`TOKEN_BUDGET` 默认 `0`（不限，只统计）；设正数才是硬预算。每次 provider 终态响应累计 `totalTokens`，实时写 `state/token-budget.json`、打印 `[budget]`，并在 `/status.budget` 可见；达到上限主进程写停机标记退出，supervisor 看门狗也会在同一文件上停机。预算跨 `Restart` 保留，不会重启清零。
- 回滚后**它会知道自己被回滚了**：supervisor 落一条通知，下次启动作为第一条消息喂给模型（从哪个提交退到哪个、上一版没生效，并说明**不一定是代码问题**——可能是机器资源不足等，让它自己查日志）。
- 所有提示词都在 [src/prompts.ts](src/prompts.ts)，改行为/语气只改那一个文件。

它的记录都在 worktree 的 `state/`（gitignore）：`bugs.jsonl`、`supervisor.log`、`incidents`。

> 风险要说清：给了 shell 就等于给了它改自己代码的能力。没有机制门禁，"自我进化、Less is More"只能靠提示词和最终 review 保证——所以它的产出仍然要人工筛选后再合。

## 感知：快照 + 截图

每轮请求末尾都会附上：

1. **世界快照**（文本，全部来自上游那套 LiveState）：身体（血量/饱食/饱和度/经验/姿势/是否着地/药水效果）、主手/副手/护甲与**耐久**、背包（含槽位与合并统计）、位置/朝向/群系/移动速度、时间/天气/光照/第几天、附近实体（编号/距离/血量/标签）、附近关键方块、**当前动作**（来自控制面）、打开中的界面、目标。
2. **一张现拍截图**：作为 `image` part 附在同一条 user 消息里；拍不到就只发文字。图存在 `bots/<名字>/screenshots/`。截图包含实体模型（僵尸/玩家/动物等），依赖仓库自带并在启动时自动安装的 `assets/prismarine-viewer/textures/1.16.4`。

截图带两样诊断：这一帧的朝向、颜色统计（是否丢色）。快照里的截图段会写文件名、拍摄时间与这两样。**渲染器版本与世界版本不一致时不出图**（宁可没有图，也不给模型一张画错的图）。

视觉依赖（`prismarine-viewer` / `three` / `node-canvas-webgl` / `canvas` / `gl`）是原生模块，且是**强制依赖**：缺依赖或实体贴图资产时启动直接失败，不再提供关闭开关。相机在出生（spawn）后才初始化，启动日志看到 `[vision] 相机就绪` 才真正出图。

## 外部监控（可选）

`ADMIN_PORT=8787 npm start` 会开一个只绑 `127.0.0.1` 的 HTTP 口。没有端口就完全不开。

```bash
# 看状态：控制面 describe、当前动作、最近 30 行轨迹、最近截图文件
curl http://127.0.0.1:8787/status

# 看日志末尾（默认 50 行，最多 500）
curl "http://127.0.0.1:8787/logs?tail=100"

# 从外部发一句话（等价于有人跟它说话）
curl -X POST http://127.0.0.1:8787/message -H "content-type: application/json" -d '{"text":"回来挖矿"}'

# 打断当前动作（等价于 Stop 工具）
curl -X POST http://127.0.0.1:8787/stop
```

设了 `ADMIN_TOKEN` 就每个请求都加 `-H "x-admin-token: <token>"`。

> 安全边界：这是本机开发口，只绑 127.0.0.1、没有 TLS、没有用户体系；注入的文本和游戏聊天一样属于"不可信输入"，模型侧提示词已把它当玩家发言处理。别把端口暴露到公网。

## 日志落在 `bots/<名字>/logs/`：

| 文件                 | 内容                                                                                                                                                     |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent-YYYYMMDD.log` | 结构化日志：一行一个 JSON（`ts` / `level` / `mod` + 字段）。同步写盘（崩溃时最后几行也在）、字段完整保留、写失败不影响 agent；warn/error 同时打 stdout。 |
| `request-001.log`    | 模型**这次实际收到的消息列**。每次请求覆盖当前页；`beforeCompact` 时翻页（`request-002.log` 就是压缩后的下一代上下文）。                                 |

记录内容：provider 终态（`stopReason` / `errorMessage` / usage）、上下文压缩（原因 / 条数 / 保留位置）、控制面轨迹（`debug` 级）、每 60 秒一行内存（`rss` / `heap`）。`TRACE=1` 仍会把轨迹打到控制台。

## 验收（对照 BASELINE §11）

离线已验证：

- [x] 14 个游戏工具各跑通一次（假身体单测）
- [x] 模型调工具 → 控制面 → 身体 → 结果回模型 → 第二轮回答（faux 模型端到端）
- [x] 长动作被反射打断 → **从上报的检查点续做** → 完成时只叫醒模型一次
- [x] 取消真的生效：`dig` 会 `stopDigging`、`collectBlock` 会 `cancelTask`、寻路会 `pathfinder.stop`
- [x] 超时也停手：到点 abort 底层操作，不是只放弃等待；超时定时器不会吊住进程
- [x] 断线时在飞动作被中止（工具回执"连接断开，动作中止"），锁不会永久卡住
- [x] 快照在 chunk palette 预检下不崩；背包显示槽位（`name×count@slot`）
- [x] `craft` 的 count 是产出个数（按配方产量换算次数）；`mineBlock` 校验距离与可挖性
- [x] 单套最大自由度 Movements 在出生后初始化：可挖穿、垫柱、跳远、分段寻路；`maxDropDown=3` 保证不摔伤
- [x] 右键容器后自动关窗；`inventory` 操作前也先关窗
- [x] 反射优先级真抢占：高优先级反射 abort 低优先级执行体；被抢的反射不会脱离追踪
- [x] 对模型无感：身体被占着时模型动作排队而非返回 busy；`reflex.engage` 静默不进上下文；KillAura 单次最多 30 秒
- [x] 战力与 KillAura：`combatPower` 单值战力；快照里每个敌对实体带 power、汇总 entitiesPower 与 selfPower；渲染改为紧凑「标签：值」格式（去散文连接词，标签完整可读；关键方块逐格保留坐标）、ttk/ttd 判打跑；怪物/食物动物统一扫描（60+ 生物表 + 注册表 Hostile 兜底），见啥打啥、按目标战力从高到低；杀完捡肉；打不过只发 L3 提醒、不强制逃跑；被打断能停、被抢占后按检查点/原参数续做
- [x] 战斗反射：ttk/ttd 纯函数评估、扫描只在真该动手时才发 L5、3 秒节流
- [x] 进食反射：低血且背包有食物时才发 L5，执行体先换手再吃；优先级低于战斗
- [x] 断线：发一条 L4 事件，按延迟自动重连（对外还是同一个 body），重连后发 L3 叫醒模型
- [x] 客户端 `error` 不杀进程，转成 L4 事件
- [x] 目标持久化：`UpdateGoal` 写进 pi-durable 文档，重启后（SQLite 实测）还在，并出现在快照里
- [x] 原语质量：`craft` 会找/放工作台，`attack` 会先换伤害最高的剑；`collectBlock` 不放大数量
- [x] L5 只写记录不唤醒；反射持身体期间 L3/L4 排队，结束后再交付（普通玩家聊天统一 L3）
- [x] Stop 作废在途回执；过期结果丢弃；manual 策略不续做
- [x] LiveState 与上游同构：身体/装备耐久/背包/位置/环境/实体/方块/当前动作/界面/目标；截图作为 image part 每轮附上
- [x] 14 个工具各跑通一次 / 门禁：工具面 14 个 / 文案 ≤1800 字符 / 控制面顶层字段 ≤3 / core 无领域词（不设行数门禁）
- [x] 自我进化：4 个编码工具 + Restart（平台决定 shell）、worktree 隔离、supervisor 重启/崩溃回滚、采纳合并
- [x] 提示词集中在 `src/prompts.ts`：系统提示、初始消息、自我修复提示、14 个工具说明都从那里取（有测试钉住）
- [x] 日志：结构化 JSONL（级别/模块/全量字段）、请求快照按上下文页翻页、provider 与压缩 hooks、内存采样

只有真机才能验（需要一台开放了 LAN 端口的世界）：

- [ ] 连进世界并出生
- [ ] 一句 chat 触发一轮推理，最后 `Say` 汇报
- [ ] `collectBlock` 真的挖到矿并捡起掉落
- [ ] 战斗反射真的把怪打死 / 打不过时跑掉
- [ ] 血少时真的自己吃东西
- [ ] 死亡后重生、断线重连
- [ ] 重启后会话还在（SQLite）

## 测试

```bash
npm run check        # tsc --noEmit && node --test（187 个测试）
npm run smoke        # 不接 MC / 不接模型：跑一遍「抢占 → 续做 → 完成」并打印轨迹
node --test          # 只跑测试
```

模型用 pi-ai 的 faux provider 驱动，所以端到端测试（模型调工具 → 控制面 → 身体 → 结果回模型 → 第二轮回答）是离线可跑的。
