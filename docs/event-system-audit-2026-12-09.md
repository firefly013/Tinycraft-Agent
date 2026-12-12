# 事件系统只读审计（2026-12-09）

> 范围：事件冗余、运行日志频率分布、边沿/电平触发语义。只读调查，未修改生产代码，未写 FengChao 记忆。
> 证据来自本仓库源码、运行日志与 `session.db`；行号对应本次调查时的工作区版本（存在未提交改动）。

## 1. 事件冗余与自动战斗

### 1.1 不存在“远/近两档怪物靠近事件”

- 与怪物相关的事件只有 `danger.nearby`（L3）与 `reflex.engage`（L5 静默），由同一个每秒扫描的**互斥两个分支**产生：`src/body/index.ts:713-764`。
- 唯一的事件扫描阈值是 16 格：`src/body/index.ts:717`（扫描）、`:871`（KillAura 重扫）。拾取威胁半径是另一个用途：`src/body/index.ts:809`。
- 96 格 `FLEE_SCAN_RADIUS` 只用于逃跑执行体 `nearbyHostiles()`（`src/body/index.ts:629-630`、`:671-672`），**不产生任何事件**。
- 文档 `docs/BASELINE.md:129`、`:501` 明确写 `hostile.nearby`、`player.joined/left`、`inventory.changed` 三种事件**从未实现**，属于死设计事件，不是死代码。

### 1.2 自动战斗覆盖的是“打得过”的一支

- `assessCombat` 判 `flee` → `signalDanger()` 发 L3 + `reflex.flee` 静默 L5，不发 `reflex.engage`：`src/body/index.ts:722-734`、`src/body/index.ts:654-668`。
- 打得过 → `reflex.engage` 静默 L5：`src/body/index.ts:744-763`。静默事件只写上下文、不唤醒模型：`src/agent/runner.ts:236-245`、`src/core/intake.ts:211-218`。
- 反射表只有 5 个事件类型，各对应一个真实反射：`src/body/reflexes.ts:17-30`。没有生产后无人消费的事件。
- 因此 `danger.nearby` 是自动战斗**打不赢时的出口**，不是被自动战斗替代的重复提醒。

### 1.3 真正的问题：文档落后于实现，且提醒到达时已过期

- `docs/BASELINE.md:202`、`:496` 仍写“打不过时只提醒、身体不动、不抢不打断”，但代码已自动逃跑：`src/body/index.ts:732`、`src/body/index.ts:678-711`。
- L3/L4 在反射持身体期间排队，反射结束后才重投：`src/core/intake.ts:82-87`、`:93-107`。自动逃跑路径下，模型拿到的“危险”提醒很可能已经过时。
- 仍需保留 `danger.nearby` 的场景：饿到 ≤6 先吃再撤时只发 L3、不发 flee（`src/body/index.ts:725-733`）；pathfinder 不可用时不撤；KillAura 中途恶化停手时靠它通知（`src/body/index.ts:878-883`）。

### 1.4 冗余候选（按证据强度）

| 事件                            | 判断                   | 依据                                                                                                       |
| ------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------- |
| `hostile.nearby` 等三种         | 死设计，可删除文档条目 | `docs/BASELINE.md:129`、`:501`                                                                             |
| `self.health`                   | 弱冗余，最像“聚合”候选 | L2 只写记录（`src/body/index.ts:499-505`），快照已给当前血量；它只补“两次请求之间受过伤”的历史，且不带原因 |
| `danger.nearby`                 | 部分重叠但必要         | 与 `reflex.flee` 同判决同秒成对，消费方不同；删除会丢失打不赢场景的模型通知                                |
| `reflex.engage` / `reflex.flee` | 必要                   | 分别是自动战斗与自动逃跑的唯一触发器（`src/body/reflexes.ts:22-24`）                                       |

## 2. 日志事件频率分布

### 2.1 覆盖与口径

- 仅一个 agent 日志：`bots/BaselineBot/logs/agent-20261206.log`，43,197,155 B，5629 行全部可解析，时间跨度 `2026-12-06T08:22:26.912Z` – `14:38:00.332Z`（**6.26 小时**，不是几十小时）。未发现其他日期/其他 bot 的同类日志或归档。
- 统计口径：`mod="event"` 的 JSONL 行，以 `type` 为事件名；落盘点 `src/main.ts:388`。`trace` 用 `kind`、`boot` 用 `event`，均不混入事件频次。
- 事件行 668 条（11.87%），共 12 种事件。`mod` 分布：trace 2572、provider 1021、budget 959、event 668、memory 355、boot 54。
- 复核命令（真实输出与下表一致）：
  `grep '"mod":"event"' bots/BaselineBot/logs/agent-20261206.log | grep -o '"type":"[^"]*"' | sort | uniq -c | sort -rn`

### 2.2 agent 日志频次表（全 12 项）

| 排名 | 事件                  | 次数 | 占事件行 |
| ---: | --------------------- | ---: | -------: |
|    1 | `self.health`         |  303 |   45.36% |
|    2 | `item.drop.nearby`    |  124 |   18.56% |
|    3 | `reflex.engage`       |   97 |   14.52% |
|    4 | `reflex.flee`         |   47 |    7.04% |
|    5 | `danger.nearby`       |   39 |    5.84% |
|    6 | `self.respawn`        |   19 |    2.84% |
|    7 | `self.death`          |   19 |    2.84% |
|    8 | `reflex.eat`          |   11 |    1.65% |
|    9 | `system.disconnected` |    3 |    0.45% |
|   10 | `system.reconnected`  |    3 |    0.45% |
|   11 | `system.kicked`       |    2 |    0.30% |
|   12 | `system.error`        |    1 |    0.15% |

Top 4 合计 571 条，占 85.5%。按小时：10–12 点 465 条（69.6%）；`reflex.engage` 在 14 点爆发 33 次（11 点仅 7 次）；`item.drop.nearby` 从 10–12 点每小时 24–35 次降到 13 点 8 次、14 点 1 次。不能按全天平均外推。

### 2.3 日志口径的两个大坑

- **`tool.done` 完全不在 agent 日志**：`src/agent/runner.ts:439` 的 `deliverToolDone()` 直接 `notify()`，绕过 `main.ts:388` 的落盘。复核 `grep -c '"type":"tool.done"' <log>` = 0。在 `session.db` 的 `pi.user` 中有 1039 条严格匹配“工具名+完成：”的记录（另有 15 条把多个事件文案合并在一条记录里）。按工具：mineBlock 380、craft 169、goTo 119、inventory 109、useBlock 107、collectBlock 70、placeBlock 43、furnace 25、placeHere 14、attack 2、BuildNetherPortal 1。
- **`session.db` 只持久化 L2/L5，不含 L3**：`danger.nearby`(39)、`self.respawn`(19)、`system.reconnected`(3) 只在 agent 日志。该库 802 条 `mc.event`；首小时（08:30:30–09:34:13）有 211 条事件早于 agent 日志的首条事件 09:35:44，说明首小时事件流未落 agent 日志。
- `design.done/failed/cancelled` 也不写事件日志（`src/main.ts:277` 直接 `runnerRef?.notify()`）。跨源合并后约 1918 条事件记录，`tool.done` 约占 54%、`self.health` 约占 23%。

### 2.4 战斗专项

- `reflex.engage` 97、`reflex.flee` 47、`danger.nearby` 39、`trace.kind="reflex"` 224、`trace.kind="preempt"` 37。
- 显式 `attack` 工具只有 2 次成功（复核 `session.db` 中 `attack 完成` 记录数 = 2）；战斗几乎全由 `reflex.engage` 自动接管。
- 事件文本中“距离”只出现 4 次，是“拉开距离”的建议文案，不携带数值。怪物距离是每轮世界快照的常规内容（`bots/BaselineBot/logs/request-001.log`），不是离散事件。

### 2.5 零触发不等于无用

本次未出现：`player.chat`、`self.dimension`、`reflex.mlg`、`design.done/failed/cancelled`。原因是这段运行没有聊天、没有维度切换、没有高空坠落、没有设计会话。不能据此删除。

## 3. 边沿/电平触发现状

> 当前仓库没有统一的边沿检测层：`docs/BASELINE.md:644` 明确把 `edges.ts` 列为“不搬”。真正的感知循环是 `setInterval(scan, 1000)`（`src/body/index.ts:833-839`）和 `physicsTick`（`:862`），`src/agent/loop.ts:27-54` 只是 durable 的 `tailHook`。

### 3.1 边沿锁存（进入一次，退出只静默复位）

| 机制                          | 触发与复位                                                                                        | 代码                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `danger.nearby`               | `dangerActive` 锁存，连续 30 次扫描不危险才复位；复位不发退出事件                                 | `src/body/index.ts:628-632`、`:654-668`、`:723-743` |
| `reflex.mlg`                  | `mlgSignaled` 锁存；非快速下落或方案为 null 时复位，反射 finally 再复位；代码为当前未提交改动所修 | `src/body/index.ts:842-862`、`:895-901`             |
| `item.drop.nearby`            | `pickupSignaled` 锁存；无掉落/有敌人时复位；反射结束复位，失败时设抑制窗口                        | `src/body/index.ts:797-830`、`:917-942`             |
| `self.dimension`              | `lastSpawnDimension` 字符串比较，单事件同时带 from/to                                             | `src/body/index.ts:542-581`                         |
| `self.death` → `self.respawn` | `lastDeath` 在 spawn 时读取并清空                                                                 | `src/body/index.ts:519-566`                         |

### 3.2 电平触发（条件成立可周期性重发）

- `reflex.eat`：只要仍饿，每 4 秒再发一次；源码注释明说“节流而不是只发一次”（`src/body/index.ts:774-795`，测试 `tests/body.test.ts:519-537`）。改成边沿会导致吃一口就停。
- `reflex.engage`：冷却 3 秒、战斗反射运行期间不发，但冷却后仍可重发（`src/body/index.ts:611-621`、`:752-763`）。
- `reflex.flee`：2 秒节流，撤退反射没接管前可重发（`src/body/index.ts:729-733`）。
- 感知检查本身（`checkFalling`、`scanPickup`）是每 tick/每秒电平检测，只是用锁存把**发射**压成边沿。

### 3.3 真正的成对语义只在内部状态机

- 身体锁 `claim ↔ reflex-done` / `action-done`：`src/core/control.ts:157-206`、`:220-284`。
- 反射计数 `reflexStarted ↔ reflexFinished`：`src/core/intake.ts:93-107`；Runner 侧 `src/agent/runner.ts:502-552`。
- 请求在飞 `requestStarted ↔ requestFinished`：`src/core/intake.ts:126-136`；abort 失败也显式复位（`:230-247`）。
- **没有任何世界/身体感知事件有显式退出事件**（无 `danger.clear` / `mlg.end` / `pickup.end` / `combat.end`）。

### 3.4 适合改成“进入一次 + 结束一次”的候选

1. `danger.nearby`（最强候选）：进入 L3 唤醒模型，退出可复用现有 30 次扫描迟滞，但退出建议 L2/静默，避免“解除危险反而吵醒模型”。
2. `reflex.engage`：结束时补一条静默完成记录，让模型知道“打完了”；现状只有接管记录。
3. `reflex.flee`：若已有危险退出事件，单独加 flee 结束事件价值有限，宜合并考虑。

不建议改：`reflex.mlg`、`item.drop.nearby`（生命周期短、复位完整）、`reflex.eat`（必须持续）、`self.dimension` 与死亡→重生（已自带双边语义）。

## 4. 统计与判断的局限

1. 日志仅 6.26 小时，事件流只覆盖其中 5.01 小时，不能代表“最近几十小时”。
2. 日志频次 ≠ 模型可见成本：L2/静默事件不唤醒；节流值影响次数。
3. `session.db` 只有文本、没有 `type`，类别由文案前缀推断；L3 完全缺失。
4. `request-001.log` 每次请求覆盖写，只是最后一个时点，不能做频率统计。
5. `pickupSignaled` 在“事件已发但反射未 claim 且掉落持续存在”时是否会卡住，静态无法证实；`chatRepeat` Map 键从不删除（`src/body/index.ts:468`），长时间运行会增长——本次未做运行时验证。
6. 改成成对边沿事件属于公开事件契约变化，本文件只记录现状与方向，不含代码修改。

## 附录：完整事件清单（19 种 type）

> `type` 是字符串，没有集中常量表；本清单逐一枚举所有 `LogEvent` 构造点：`src/body/index.ts` 的 `emit()`（`:361-363`）与两处 `options.onEvent()`（`:1045`、`:1062`）、`src/agent/runner.ts:439`、`src/main.ts:277`。
> 次数口径：agent 日志 6.26 小时；`tool.done` 只有 `session.db` 有；`design.*` 不落事件日志。零次只说明本次运行未触发。

### A. 身体事件（`src/body/index.ts`，15 种）

| type                  | kind / level / silent | 触发条件与位置                                                                             | payload                                 |                                        消费方 |       日志次数 |
| --------------------- | --------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------- | --------------------------------------------: | -------------: |
| `player.chat`         | User / 3（见注）/ 否  | `chat`/`whisper` 回调；`classifyChat` 丢弃重复刷屏与命令回执（`:467-497`）                 | username、message、whisper、expectReply |                               无反射；L3 唤醒 |              0 |
| `self.health`         | World / 2 / 否        | `health` 回调，≥2 秒节流（`:498-506`）                                                     | 空                                      |                                      只写记录 | 303（db 另计） |
| `self.death`          | World / 5 / 否        | `death` 回调，附死亡坐标/维度/死因（`:518-541`）                                           | x、y、z、dimension、cause               |                       无反射；L5 记录，不唤醒 |             19 |
| `self.respawn`        | World / 3 / 否        | `spawn` 且存在未消费的 `lastDeath`（`:553-566`）                                           | dimension、death                        |                                      唤醒模型 |             19 |
| `self.dimension`      | World / 3 / 否        | `spawn` 时维度字符串变化（`:568-578`）                                                     | from、to                                |                                      唤醒模型 |              0 |
| `system.kicked`       | World / 5 / 否        | `kicked` 回调（`:584-585`）                                                                | 空                                      |                             打断在飞动作/请求 |              2 |
| `system.error`        | World / 2 或 3 / 否   | Movements/客户端错误 L2（`:380`、`:589`）；视觉初始化失败 L3（`:426`、`:430`、`:440`）     | 空                                      |                              L2 记录；L3 唤醒 |              1 |
| `system.disconnected` | World / 5 / 否        | `end` 回调（`:1043-1052`）                                                                 | 空                                      | Runner 特判取消动作/反射（runner.ts:224-229） |              3 |
| `system.reconnected`  | World / 3 / 否        | 重连后首次 `spawn`（`:1058-1072`）                                                         | 空                                      |        Runner 特判（runner.ts:230-232）＋唤醒 |              3 |
| `danger.nearby`       | World / 3 / 否        | 判 `flee` 且 `dangerActive` 为 false；连续 30 次扫描不危险才复位（`:654-668`、`:723-728`） | action:'flee'、ttk、ttd                 |                  无反射；唤醒（反射期间排队） |             39 |
| `reflex.flee`         | World / 5 / 是        | 判 `flee`、无需先吃、2 秒节流（`:729-733`）                                                | reflex:'flee'                           |                        flee 反射（优先级 35） |             47 |
| `reflex.engage`       | World / 5 / 是        | 16 格内有同层可打目标；3 秒节流、战斗反射未运行（`:744-763`）                              | reflex:'combat'、action                 |                      combat 反射（优先级 30） |             97 |
| `reflex.eat`          | World / 5 / **否**    | 血<14 且饱食<18，或饱食≤6；4 秒节流，持续重发（`:773-795`）                                | reflex:'eat'、food                      |                         eat 反射（优先级 20） |             11 |
| `item.drop.nearby`    | World / 5 / 是        | 身体空闲、威胁半径内无敌对、掉落半径内有物品；`pickupSignaled` 锁存（`:797-830`）          | reflex:'pickup'、count                  |                      pickup 反射（优先级 10） |            124 |
| `reflex.mlg`          | World / 5 / 是        | 每 `physicsTick` 检测快速下落且 `planMlg` 有方案；`mlgSignaled` 锁存（`:841-862`）         | reflex:'mlg'、item                      |                         mlg 反射（优先级 40） |              0 |

注：`classifyChat` 的注释写“判成 L2/L3/L4”，但当前实现（src/core/chat.ts:61-88）只有两种结果：丢弃或 L3。战斗类事件在 `combatEnabled === false` 时都不发（src/body/index.ts:617-618）。

### B. 工具事件（`src/agent/runner.ts`，1 种）

| type        | kind / level / silent | 触发条件                                           | payload      | 消费方                        |              日志次数 |
| ----------- | --------------------- | -------------------------------------------------- | ------------ | ----------------------------- | --------------------: |
| `tool.done` | Tool / 3 / 否         | 异步动作完成出口 `deliverToolDone()`（`:437-447`） | tool、callId | 唤醒模型；不写 agent 事件日志 | agent 日志 0；db 1039 |

### C. 设计会话事件（`src/main.ts:276-285`，3 种）

| type               | kind / level / silent | 触发条件                                                                  | payload                          | 消费方                 |      日志次数 |
| ------------------ | --------------------- | ------------------------------------------------------------------------- | -------------------------------- | ---------------------- | ------------: |
| `design.done`      | Model / 3 / 否        | 架构师 `onEvent({kind:'done'})`（`src/agent/architect.ts:47-48`、`:181`） | sessionId、blueprintId、revision | 唤醒模型；不写事件日志 | 0（未统计到） |
| `design.failed`    | Model / 3 / 否        | 架构师 `onEvent({kind:'failed'})`（`:155`）                               | 同上                             | 同上                   | 0（未统计到） |
| `design.cancelled` | Model / 3 / 否        | 架构师 `onEvent({kind:'cancelled'})`（`:140`）                            | 同上                             | 同上                   | 0（未统计到） |

### 文档中列出但从未实现（0 处代码）

`hostile.nearby`、`player.joined`、`player.left`、`inventory.changed`——见 `docs/BASELINE.md:129`、`:501`。它们不是事件 type，只是早期设计残留。

注（2026-12-11）：用户提出「玩家靠近/远离」事件本应实现、属于实现遗漏。本仓库文档与 git 历史中未找到该事件的定义；`player.joined/left` 是「加入/离开服务器」，与按距离触发的靠近/远离不是同一语义。该需求已登记为 `docs/pending-changes-2026-12-11.md` 的 A5，待用户给出事件名、阈值与等级后再写设计与改 `docs/BASELINE.md`。

## 5. 与每轮世界快照的重复度复核（2026-12-10）

快照每轮作为请求尾部附上（`src/agent/bot.ts:254`），默认段落包括：`body`（血量/饱食/饱和度/经验/姿势/着地/效果/战力，`src/shared/live_state.ts:384-396`）、装备、背包、位置、环境、实体（含距离）、关键方块、目标、`meta`（`状态：…动作 <currentAction>`，`src/shared/live_state.ts:474-479`）。最后一次请求的快照实测 28,121 字符（`bots/BaselineBot/logs/request-001.log`）。

### 5.1 `self.health`：确认是冗余候选

- 快照已经给出当前血量/饱食/战力；事件给的是**过去的同一组数字**，且 `batchText()` 只取 `text`（`src/core/events.ts:46-48`），`flushWrites()` 也只提交 `batchText`（`src/core/intake.ts:251-262`），所以模型看不到事件发生时刻。
- 事件 payload 为空、无原因；原因由 `danger.nearby`、`self.death` 等事件另行承载。L2 不唤醒，所以模型不会为它行动，下一次请求时当前值已在快照里。
- 频次最高（非工具事件）：agent 日志 303/668（45.36%），最后一次请求上下文里 431 条、7,118 字符；2 秒节流，303 条中只有 180 种不同文本，18 条与前一条完全相同（如反复出现 `血量 20/20，饱食 20/20`）。
- 结论：作为**逐次事件**没有决策价值。若要保留「期间受过伤」的信息，应改为按请求聚合一条带时间窗与掉血量的记录，而不是每 2 秒写一条无时间戳的当前值。

### 5.2 其余事件与快照的增量关系

| 事件                            | 快照是否覆盖                 | 增量信息                               | 判断                                                       |
| ------------------------------- | ---------------------------- | -------------------------------------- | ---------------------------------------------------------- |
| `self.death` / `self.respawn`   | 否（快照无死亡史/掉落坐标）  | 死亡坐标、维度、死因；重生后可行动通知 | 保留                                                       |
| `self.dimension`                | 快照有当前维度字段           | 「从哪切到哪」的跃迁标记               | 低频，保留                                                 |
| `system.*`                      | 否                           | 断线/踢下线/重连/诊断与降级后果        | 保留                                                       |
| `danger.nearby`                 | 快照有实体列表与敌对总战力   | ttk/ttd、打不过的判决与理由            | 保留（唯一求策事件）                                       |
| `reflex.engage` / `reflex.flee` | 快照 `动作` 字段覆盖当前动作 | 判决理由、打过谁、为何撤               | 作为反射触发器必要；作为上下文可压缩                       |
| `item.drop.nearby`              | 快照有掉落物距离与 `动作`    | 「附近 N 件、走过去捡」的意图          | 作为拾取触发器必要；作为上下文重复度高                     |
| `reflex.eat`                    | 快照有血量/饱食/背包         | 选中了哪种食物、正在吃                 | 作为反射触发器必要；L5 非静默会打断在飞请求，值得单独评估  |
| `reflex.mlg`                    | 否（快照采样不足以及时坠落） | 正在坠落、使用哪种垫具                 | 保留                                                       |
| `tool.done`                     | 快照只有 `动作`，无执行结果  | 工具完成/失败的具体结果                | 保留；1039 条、52,311 字符是最大上下文成本，宜压缩而非删除 |
| `design.*`                      | 否                           | 蓝图交付/失败/取消与 revision          | 保留                                                       |

### 5.3 危险文案与自动撤退的不一致

- 主路径已经改成自动撤退：`signalDanger` 的默认 suffix 在 `ba4652f`（2026-12-06 22:10 +0800）从 `身体没动，你定：拉开距离/吃东西/换路。` 改为 `身体正在往怪物最少的方向撤。`；`scanCombat` 同时发 `reflex.flee`，由 `fleeFromDanger` 真正撤退（`src/body/index.ts:654-668`、`:723-733`、`:678-711`）。日志中旧文案 4 条（09:40–10:08Z）、新文案 34 条（10:28Z–14:33Z），说明运行中途就已切到新代码。
- 仍有两条残留：
  1. `runKillAura` 中途发现打不过（`src/body/index.ts:878-883`）：只发 `signalDanger(..., '停手了，你定怎么处理。')`，**不发 `reflex.flee`**，身体停手但不撤；日志中该文案 1 条（11:11:41Z）。注释仍沿用「逃 10 格无效」的旧理由。
  2. `docs/BASELINE.md:202`、`:496` 仍写「打不过时只提醒、身体不动、模型自己决定拉开距离/吃东西/换路」。
- 这两处与用户此前要求的自动撤退语义不一致；本次只记录，不改代码。

### 5.4 零触发/低频事件的逐个判定（按设计意图，而非样本出现次数）

| 事件                                                           |  本次次数 | 判定                   | 依据                                                                                                                                                                       |
| -------------------------------------------------------------- | --------: | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `player.chat`                                                  |         0 | 保留                   | 唯一的 User 来源事件；`classifyChat` 会丢弃刷屏与命令回执，只在真的有人说话时发 L3 并要求先回应（`src/core/chat.ts:60-88`）；没人说话时零成本                              |
| `self.dimension`                                               |         0 | 保留                   | 下界计划明确要求与 respawn 分开的 L3（`fengchao/plan-records/2026-12-06_001_下界里程碑与末地门槛.md:22`）；快照只有当前维度，不表达「刚跨过传送门」这一跃迁                |
| `reflex.mlg`                                                   |         0 | 保留                   | 安全反射；`tests/body.test.ts:658-689` 覆盖进入一次与落地后重新武装，`scripts/mlg-smoke.ts` 是真机验收入口；零触发只是本次没有坠落                                         |
| `design.done` / `design.failed` / `design.cancelled`           |         0 | 保留（功能启用时）     | `DesignBuild` 是文档化工具（README.md:131、:150）；事件携带 sessionId、revision、交付摘要或失败原因；未启用设计会话时根本不产生，零成本                                    |
| `system.error`                                                 |         1 | 保留                   | 快照不含诊断与能力降级信息（如视觉/寻路失败）                                                                                                                              |
| `system.kicked` / `system.disconnected` / `system.reconnected` | 2 / 3 / 3 | 保留                   | 三种状态语义不同：被踢原因、断线重连等待、重连后可行动的 L3 唤醒                                                                                                           |
| `reflex.eat`                                                   |        11 | 保留；等级语义值得复核 | 是进食反射的唯一触发入口；当前非静默 L5 会无条件 abort 在飞请求（`src/core/intake.ts:211-218`），而静默路径只在反射真的抢占时才 interrupt（`src/agent/runner.ts:237-243`） |

综合判定：19 种事件里，只有 `self.health` 是「逐次事件」层面的明确冗余候选；其余要么承载快照没有的信息，要么是行为触发入口。需要修的是 `danger.nearby` 的中途停手分支与过期文档，不是删事件。
