# 待确认修改清单（2026-12-11）

> 来源：从「事件列表是否冗余」这一问开始的全部只读调查；证据明细见 `docs/event-system-audit-2026-12-09.md`。  
> 状态：**仅调查与设计，未改生产代码**。下面每项请勾掉或写「不改 / 改法」；只有勾定的项才进入设计与实施。  
> 本轮主线：**0 节（事件系统统一改造）**。A1/A2/A5 与 B2/B3/B4/B5/B6/B9/B13/B16 的裁决都归到 0 节，正文条目只留原证据与指向，不另立第二套结论。  
> 数据口径：`bots/BaselineBot/logs/agent-20261206.log`，6.26 小时（2026-12-06 08:22:26Z–14:38:00Z），事件行 668 条；首小时 agent 事件流缺失，部分由 `session.db` 补齐。用户重装系统丢失此前几十小时日志，无归档可恢复。

---

## 0. 事件系统统一改造（2026-12-11 并入方案，待批准）

> 落地方案：`docs/superpowers/specs/2026-12-11-event-model-unification-design.md`（181 行，2026-12-11 09:22，未批准、未动代码）。本节是它在本清单里的入口与摘要；两份冲突时以本节为准——`0.6-1`（`begin` 谁发起）与 A5 末条（`player.near` 数据源）是实施前新发现的缺口，已在该设计文档顶部加勘误指向本节。

### 0.1 结论：两类事件，不把点事件硬做边沿

按「是否存在一段持续状态」分两类：

- **持续状态** → 成对：`enter` 一次、`exit` 一次，共享同一个 `key`。模型能读到「什么时候结束」。
- **瞬时事件** → 单点 `phase='point'`：`player.chat`、`tool.done`、`design.*`、`system.error`、`self.death` 这类没有状态可言的，硬造退出只会拧出怪东西。

统一要同时解决三件事，缺一就会退回半边缘半电平：

| 层                    | 回答什么             | 落点                               |
| --------------------- | -------------------- | ---------------------------------- |
| 协议（`phase`/`key`） | 模型看到什么         | `src/core/events.ts` 的 `LogEvent` |
| 条件监测器            | 什么时候发           | 新增 `src/body/conditions.ts`      |
| 触发解耦              | 反射什么时候再抢身体 | 0.6-1（方案原文缺这一条）          |

### 0.2 现状三类写法（证据）

| 写法                 | 事件                                                                                                     | 现状                               | 证据                                                                         |
| -------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------- |
| 只有进入、无退出     | `danger.nearby`、`reflex.mlg`、`item.drop.nearby`                                                        | 进入发一次；复位只改布尔，不发退出 | `src/body/index.ts:628-632`、`:654-668`、`:737-742`；`:842-861`；`:798-831`  |
| 电平 + 秒级节流      | `reflex.engage`、`reflex.flee`、`reflex.eat`                                                             | 条件持续期间按 3 / 2 / 4 秒重发    | `:611`、`:619`、`:752-763`；`:634`、`:730-733`；`:636`、`:780-795`           |
| 单点                 | `player.chat`、`tool.done`、`self.death`、`self.dimension`、`system.*`、`design.*`                       | 一次性发生，无状态                 | `:467-497`、`:532-581`、`src/agent/runner.ts:439-445`、`src/main.ts:276-282` |
| 语义已成对但形态不一 | `self.death`→`self.respawn`、`system.disconnected`→`system.reconnected`、`self.dimension` 的 `from`/`to` | 语义成对，类型与字段不统一         | `:520-581`                                                                   |

（方案原文把 `reflex.eat` 的节流记作 `:729-733`；那一段是 `reflex.flee` 的发射点。`reflex.eat` 在 `:780-795`，`EAT_COOLDOWN_MS` 定义在 `:636`。）

### 0.3 成对清单

| 条件（新事件名） | 旧事件               | 进入判据                                  | 退出判据                                                                   | 价值                                                      |
| ---------------- | -------------------- | ----------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------- |
| `danger`         | `danger.nearby`      | `assessCombat` 判 `flee`                  | 连续 30 次扫描不判 `flee`（复用 `DANGER_CLEAR_SCANS`，`:628`、`:737-742`） | 模型知道危险解除，可恢复原任务                            |
| `combat`         | `reflex.engage`      | 扫描判定该动手、反射被派发                | 无同层目标 / 判 `flee` / 30 秒上限（`KILLAURA_MAX_MS`，`:613`）/ abort     | 模型知道「打完了」，现在只有「接管了」                    |
| `flee`           | `reflex.flee`        | `fleeFromDanger` 开始（`:678-711`）       | `isSafeFrom` 成立（`:683`）/ 被抢占 / abort                                | 模型知道何时能继续干活                                    |
| `eat`            | `reflex.eat`         | 低血且背包有食物                          | 不饿 / 没食物 / abort                                                      | 模型知道吃完了（配合 A2 改静默）                          |
| `pickup`         | `item.drop.nearby`   | 身体空闲且附近有掉落（`:802-831`）        | 无掉落 / 捡完 / 硬超时 `PICKUP_HARD_MS`（`:924`）/ abort                   | 把「附近有掉落」与「身体正在捡」分开                      |
| `mlg`            | `reflex.mlg`         | 快速下落且 `planMlg` 有方案（`:843-861`） | 着地 / 方案失效 / abort                                                    | 成对但多半静默，主要为协议统一                            |
| `player.near`    | 新增（A5）           | 距离 ≤ 阈值 + 回差                        | 距离 > 阈值 + 回差，按玩家名做 key                                         | A5 的天然形态，替代「靠近一次」的单点                     |
| `health.low`     | 若保留 `self.health` | 低血阈值 + 回差                           | 离开阈值（样本数回差）                                                     | 替代每 2 秒一条的无意义血量事件；与 A1 的另外三个选项互斥 |

**保持单点、不成对的**：

- `player.chat`、`tool.done`、`design.done/failed/cancelled`、`system.error`、`system.kicked`：没有持续状态。
- `self.death`：死亡是点。与 `self.respawn` 是语义上的生命周对，保持两条 `point`，不塞进同一 `type`。
- `self.dimension`：payload 已带 `from`/`to`，拆成 enter/exit 只是多一跳。
- `system.disconnected`/`reconnected`：语义成对但断线期间模型不能做事，成对不带来新信息（0.8-06 待你确认）。

### 0.4 统一协议

在 `src/core/events.ts` 加两个字段：

```ts
export type EventPhase = 'point' | 'enter' | 'exit';

export interface LogEvent {
  type: string; // 主体名：'danger' | 'combat' | 'player.chat' | ...
  phase: EventPhase; // 新字段
  key?: string; // 状态实例标识；缺省用 type，玩家为 `player:<username>`
  // kind / level / silent / payload / text / ts 不变
}
```

命名有两个候选，方向只该有一个真源：

| 候选                        | 写法                                    | 代价                                                                                                                                                                |
| --------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1（推荐，草稿已按此写）** | `type='danger'` + `phase='enter'`       | 反射表 types 改为 `['mlg','flee','combat','eat','pickup']`（现为全名，`src/body/reflexes.ts:31-40`）；日志要 `danger.enter` 这种可读形式时由落盘/渲染拼，不进匹配键 |
| 2                           | `type='danger.enter'` / `'danger.exit'` | 方向有两个真源（字符串后缀 + `phase`），消费方判后缀；好处只是 grep 一眼看到                                                                                        |

文案方向不写进发射点：`batchText()`（`src/core/events.ts:46-48`）统一加 `[开始] ` / `[结束] ` 前缀，`point` 不加。这样同一个条件的 enter/exit 文本只描述状态本身，不各写一套进行时/完成时。

**必须同时做的一条**：合并成主体名后，`enter` 与 `exit` 的 `type` 相同，而反射只按 `type` 匹配（`src/core/reflex.ts:32-42`、`src/agent/runner.ts:236`）。匹配必须先判 `phase === 'enter'`，否则每条 `exit` 会再触发一次反射——这是重复触发缺陷，不是兼容问题。

### 0.5 统一条件监测器

新增 `src/body/conditions.ts`（身体层；`src/core` 不认识 Minecraft 语义，门禁 `tests/budget.test.ts` 已固定这条）。

- **两种条件**：状态条件由 `sample()` 驱动（`danger`、`player.near`，`health.low` 若保留）；活动条件由 `begin`/`end` 驱动（`combat`、`flee`、`eat`、`pickup`、`mlg`）。谁调 `begin` 不能含糊，见 `0.6-1`。
  |     |     |
  | --- | --- |
- **两档节拍**：`cadence: 'second' | 'tick'`。`mlg` 必须在 `tick`（`bot.on('physicsTick')`，`:862`）——摔死窗口远小于 1 秒，压进 1 秒循环会漏。方案原文「一个扫描循环驱动全部条件」要读成「一个监测器、两档节拍」。
- **两种回差都要，不能只留一种**：时间回差（`danger` 连续 30 次样本，`:628`、`:737-742`）与值回差（`player.near` 进入 ≤A、退出 >B）。两者在实现里是两套判定，用一个 `clearSamples` 盖不住。
- **key 与多实例**：tracker 按 `key` 存 active 集合，`key` 缺省 `type`。
- **单链投递**：仍走 `emit()` → `BodyOptions.onEvent` → `Runner.notify`（`:361-363`）；反射持有身体期间进 deferred、按序重投，enter/exit 不合并不去重（`src/core/intake.ts:82-107`）。
- **幂等**：`begin`/`end` 幂等；`end` 在 `finally` 与 abort 路径都必须发，否则状态永久 active。

### 0.6 方案本身的三处缺口（并入时发现，实施前必须定）

**1. 触发必须与事件解耦，否则反射只接管一次（真缺陷）**

现状反射由事件驱动（`src/core/reflex.ts:32-42`、`src/agent/runner.ts:236`）；3 秒（`reflex.engage`）、2 秒（`reflex.flee`）、4 秒（`reflex.eat`）的节流和 `pickupSignaled` 的 `finally` 复位（`:938`）都是「再触发」机制，不是「再记录」机制。边沿化后条件持续期间不再发 `enter`，反射跑完就再也不会被同一条件触发：目标还在、掉落还在、还饿着，身体都不动。

解法：**`begin` 的发起方是扫描器/检测器，`end` 由执行体的 `finally` 发**，一轮执行 = 一对 enter/exit。设计文档 §6 写的是「活动条件由执行体 `begin`/`end` 驱动」，按字面会成环（执行体由 `enter` 触发），实施前要改口径。

附带一条：`enter` 之后没人认领（被更高优先级反射占着、`stopping`、`yieldToModel` 让位）时，必须有**认领超时兜底 `end`**，否则状态永久 active。这就是 B13「`pickupSignaled` 卡住」的推广形态（`:917-942`、`:941`）。

**2. `eat` 一次只吃一口**

反射体只 `consume` 一个槽（`:912-916`），靠 4 秒重发吃第二口。边沿化后必须在一次反射内循环吃到不饿或没食物（设计文档 §7.1）。补一条：循环要有硬上限（可食物数或时间），否则「不饿」判定与 `consume` 实际结果不一致时会空转。

**3. 上下文成本会变，验收口径要重跑**

`danger` 退出若 L2，每段危险多一条记录（六小时样本 `danger.nearby` 39 条，退出同量级）；`eat` 改静默（A2）后少一截。改完用同一口径重跑 `docs/event-system-audit-2026-12-09.md` §2 的分组查询，别拿旧表当验收标准。

### 0.7 迁移面

| 面      | 要动的                                                                                                                                                                                                                                                                                       | 量                |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| 生产    | `src/body/index.ts`、`src/body/reflexes.ts`、`src/body/combat.ts` 的事件名                                                                                                                                                                                                                   | 8 / 6 / 4 行      |
| 测试    | `tests/body.test.ts`、`tests/reflex.test.ts`、`tests/intake.test.ts`、`tests/runner.test.ts`                                                                                                                                                                                                 | 30 / 7 / 3 / 2 行 |
| 文档    | `docs/BASELINE.md:483-501` v0 事件表**整体替换**为「7 类条件 + 单点事件」（`health.low` 计入则 8 类；B16 不是补 4 种）；`:635-644`「不搬 `edges.ts`」要改写口径——旧实现不搬，但统一条件层是本次新增的真实一层；`:129`、`:501` 按新语义重写；`docs/ARCHITECTURE.md:79-94` 加 `phase` 与监测器 | —                 |
| 日志/DB | `session.db` 只持久化 L2/L5（B9），`phase`/`key` 要进落盘字段，旧记录不回溯；旧事件名消失后历史日志断代，审计文档**追加注记**（旧名→新名映射）不改写历史                                                                                                                                     | —                 |

### 0.8 待你定

- [ ] 01 命名：候选 1（主体名 + `phase`）还是候选 2（`danger.enter` 全名）。草稿按候选 1 写。
- [ ] 02 方案：B 已是草稿基线。选 A 则 0.6-1 必须同时做，否则反射只接管一次；选 C 让消费方自己判转换，enter/exit 各写一次的语义丢失，排序去重更易错。
- [ ] 03 A1 `self.health`：删除 / 聚合 / 改 `health.low` 条件（只有第三项进本次改造）。
- [ ] 04 A5 `player.near`：阈值 16 / 24（回差 8 格）、enter L3 / exit L2、key=`player:<username>` 是否照此定；数据源与扫描入口的结论见 A5 末条（复用 `sampleEntities()` 抽成每秒采样，不另读 `bot.players`），半径 32 还是收紧到 24 一并定。
- [ ] 05 `eat` 行为变化：一次反射循环吃到不饿，是否接受。
- [ ] 06 `self.death`→`self.respawn`、`system.disconnected`→`reconnected` 保持 `point`（草稿建议保持；`self.dimension` 已带 `from`/`to`，拆两条只是多一跳）。
- [ ] 07 `danger` 与 `flee` 是否合并：同一判决、同一秒两条（B3，一条 L3 唤醒模型、一条 L5 触发反射）。草稿裁决**保留两条**——合并会让「提醒」与「接管」耦合，而 L3 唤醒与 L5 不唤醒不能同体。

---

## A. 用户已表态要改（设计尚未批准，均未动代码）

### A1. `self.health`：用户认为看不出用途，「感觉没有更好」

- [ ] 确认处理方式（四选一，不要同时勾「保留」与「阈值条件」——它们是两条互斥路径）：
  - [ ] **删除逐次事件**（我的建议）
  - [ ] 改成按请求聚合一条带时间窗/掉血量的记录
  - [ ] 保留
  - [ ] 改成 `health.low` 阈值条件，进入/退出成对（`0.3` 末行、`0.8-03`；只有这一项会进本次统一改造）
- [ ] 证据：快照每轮都给 `身体：血量 X/20，饱食 Y/20，…，战力 Z`（`src/shared/live_state.ts:384-396`，每轮尾部 `src/agent/bot.ts:254`）；事件给过去同一组数字，`batchText()` 只拼 text（`src/core/events.ts:46-48`）、`flushWrites()` 只提交 batchText（`src/core/intake.ts:251-262`），无时间戳、payload 为空、L2 不唤醒。
- [ ] 频次：agent 日志 303/668（45.36%）；303 条仅 180 种文本，18 条与前一条完全相同；最后一次请求上下文 431 条、7,118 字符。
- [ ] 唯一损失：两次请求之间「掉血又回满」的历史；但该历史无时刻、无原因，是否值得保留由用户定。

### A2. `reflex.eat`：用户明确「应该改，不是极其重要的保命动作，不应无条件打断」

- [ ] 确认设计：emit 加 `silent=true`（`src/body/index.ts:785-795`）
  - 效果：复用 `src/agent/runner.ts:237-243` 的「抢占成功才 `intake.interrupt()`」；L5 记录仍写上下文（`src/core/intake.ts:211-218`）。
  - 测试：`tests/body.test.ts:438-456` 断言 `silent === true`；`tests/runner.test.ts`（参考 `:216`）补「没抢到不 abort / 抢到才 interrupt」两条。
  - 文档：修 `docs/BASELINE.md:201` 的「只喊一次」（实际 4 秒节流，源码 `:780-795`）。
- [ ] 与 0 节的关系：静默解决「不打断」，`eat` 成对（`0.3`）解决「模型不知道吃完了」——两半要一起做。边沿化后执行体必须一次循环吃到不饿，否则退化成只吃一口（`0.6-2`）。
- [ ] 现状缺陷：非静默 L5 无条件 `abortAndWithdraw()`（`src/core/intake.ts:211-218`），反射没抢到身体也打断模型一轮。

### A3. 自动撤退改造的残留分支

- [ ] 确认修复：`runKillAura` 中途判 `flee` 时（`src/body/index.ts:878-883`）改为走与 `scanCombat` 相同的撤退路径（发 `reflex.flee`），文案统一为「身体正在往怪物最少的方向撤。」
- [ ] 证据：主路径已在 `ba4652f` 改为自动撤（`src/body/index.ts:723-733`、`fleeFromDanger :678-711`）；`signalDanger` 默认文案 `:654-668`。日志中旧文案 4 条（09:40–10:08Z）、新文案 34 条（10:28Z–14:33Z）、残留「停手了，你定怎么处理。」1 条（11:11:41Z）。
- [ ] 同步修文档：`docs/BASELINE.md:202`、`:496` 仍写「身体不动、模型自己决定拉开距离/吃东西/换路」。

### A4. 矿脉合并：用户明确「必要的」

- [ ] 确认做法（三选一）：
  - [ ] **方案 1（推荐）**：在 `sampleBlocks()`（`src/body/live_state.ts:541-581`）采样后对矿石做 26 邻域（含对角线）flood-fill，复用现有 `blocks` 段落；渲染 `coal_ore 矿脉×142，最近格 (-8,58,47)，距离 9.8 格`；非矿关键方块逐格保留；按最近格距离排序。
  - [ ] 方案 2：新增 `veins` 段落但保留 `blocks` 全量（信息最全但不省 Token）。
  - [ ] 方案 3：只按名称聚合、不判邻接（丢空间分布，模型无法定位矿脉）。
- [ ] 确认深板岩规则：默认按**精确方块名**单独成脉（`deepslate_coal_ore` 不与 `coal_ore` 合并）；若按矿物类别合并请注明。
- [ ] 收益实测：最后一次请求快照文本 28,121 字符，741 行关键方块占 26,592 字符（94.6%）；739 格矿石按 26 邻域同名合并后为 57 脉 + 2 个非矿方块（741 行 → 59 行）。
- [ ] 必须同步的契约与测试：
  - [ ] `docs/BASELINE.md:203`「关键方块逐格列出…不做同名合并」。
  - [ ] `docs/superpowers/plans/2026-11-28-tinycraft-zero-truncation.md:102-107`（历史计划文档建议追加说明，不改写历史）。
  - [ ] `tests/live_state.test.ts:115-132`（21 格铁矿全保留）与 `:134-144`（同名方块逐格保留）——替换为矿脉契约，不留兼容层。
  - [ ] `docs/CONVENTIONS.md:156`「效果第一，不拿省 token 牺牲效果」——用户已明确授权本次合并，建议写入具体例外契约：类型/格数/最近坐标保留，非矿关键方块仍逐格。

### A5. 新增「玩家靠近 / 玩家远离」事件（用户 2026-12-11 提出）

- [ ] 用户原话要点：这两个事件**需要加进去**；属于实现失误，没有把文档里写的东西全部实现出来。
- [ ] 本仓库当前事实：19 种事件里没有按距离触发的玩家事件，只有 `player.chat`（`src/body/index.ts:467-497`）。文档里的 `player.joined/left`（`docs/BASELINE.md:129`、`:501`）指的是「玩家加入/离开服务器」，且明确从未实现；它和「靠近/远离」不是同一语义，不能混为一谈。
- [ ] 文档核查：本仓库（含 git 历史与 FengChao 记忆）**搜不到**「玩家靠近/远离」的原始定义或阈值。若原始定义在重装系统时丢失的上游资料里，需要你补充。
- [ ] 已并入 `0` 节：事件名 `player.near`、成对边沿、enter L3 / exit L2、key=`player:<username>`（`0.3`、`0.4`、`0.8-04`）。仍待你定：距离阈值（提案 16/24，回差 8 格）、payload 是否带实体 id 与坐标。
- [ ] 数据源与扫描入口（`0.8-04`）：全库没有一处读 `bot.players`；`sampleEntities()`（`src/body/live_state.ts:484-527`）已经从 `bot.entities` 取到玩家名（`username`，`:503-510`）、距离与坐标，只是挂在快照采样里、半径 32 格、每请求一次。真问题是**节拍**——把这段采样抽成每秒一次，不另开 `bot.players` 路径（同一件事会出现两套真源）。`scanTargets`（`src/body/combat.ts:297`）只认敌对/食物，不复用。
- [ ] 不单独补 `docs/BASELINE.md` 的 v0 事件表：`0.7` 已定整体替换，不再一项一项往里塞。

---

## B. 事件与触发机制层面的其余发现

- [ ] B1. **远近两档怪物靠近事件不存在**：只有 16 格一个事件阈值（`src/body/index.ts:717`、`:871`），96 格是逃跑执行参数（`:629-630`、`:671-672`）。`hostile.nearby`、`player.joined/left`、`inventory.changed` 在本文档中是「从未实现」的设计残留（`docs/BASELINE.md:129`、`:501`）。→ 清理文档残留；其中 `player.joined/left` 是服务器加入/离开，与 A5 的玩家靠近/远离不是同一件事，不能合并处理。
- [ ] B2. **`danger.nearby` 到达时已过期**：L3 在反射持有身体期间排队、结束后重投（`src/core/intake.ts:82-87`、`:93-107`）；模型看到「身体正在往怪物最少的方向撤」时可能已撤完。→ `0.3` 已定成对（enter L3 / exit L2），进行时文案改掉，撤退由 `flee` 成对表达；排队延迟本身不改，改的是模型能看到「何时解除」。
- [ ] B3. **`danger.nearby` 与 `reflex.flee` 同判决成对**：同一 16 格判决、同一秒内两条事件（`:654-668`、`:730-733`），消费方不同（模型求策 vs 反射执行）；`0.8-07` 已裁决保留两条，理由记在那里。
- [ ] B4. **世界感知事件无退出事件**：`danger.nearby`、`reflex.mlg`、`item.drop.nearby` 均为「进入一次 + 静默复位」，无 `danger.clear`/`mlg.end`/`pickup.end`（`:628-632`、`:797-830`、`:842-862`）。→ `0.3` 改判：全部持续状态成对；不再走「`reflex.engage` 另补一个完成事件」这第二种写法，`combat` 的 enter/exit 就是它。
- [ ] B5. **边沿/电平混用**：`reflex.eat`（4 秒）、`reflex.engage`（3 秒）、`reflex.flee`（2 秒）是节流电平重发（`:619-637`、`:752-763`、`:780-795`）。→ `0.5` 已定：秒级重发不再承担状态表达，「再触发」由监测器的每轮武装负责（`0.6-1`）；`reflex.eat` 必须持续的判断不变。
- [ ] B6. **无统一边沿层**：`docs/BASELINE.md:635-644` 明确不搬旧仓库 `edges.ts`；现状是散落布尔锁存。→ `0.5` 要新增 `src/body/conditions.ts`：旧 `edges.ts` 仍不搬，但「不加层」这个结论被推翻——统一条件层就是本次要加的那一层，`:635-644` 的措辞要一起改写，否则文档与实现再次相反。
- [ ] B7. **`tool.done` 日志盲区**：`src/agent/runner.ts:439` 直接 notify，绕过 `src/main.ts:388` 落盘；agent 日志 0 条，实际 1039 条、52,311 字符。→ 补日志，或在文档写明以 `session.db` 为准。
- [ ] B8. **`design.*` 日志盲区**：`src/main.ts:277` 直接 notify，三种设计事件不写事件日志。→ 同上。
- [ ] B9. **`session.db` 只持久化 L2/L5，不存 L3**；agent 事件流 09:35 才开始，首小时 211 条事件只在 DB。→ 修口径或文档化；`0` 节落地时 `phase`/`key` 要进落盘字段，旧记录不回溯（`0.7`）。
- [ ] B10. **静默 reflex 事件上下文重复**：`item.drop.nearby` 124、`reflex.engage` 97、`reflex.flee` 47 次；快照已有掉落物距离、敌对总战力、`状态：…动作 <currentAction>`（`src/shared/live_state.ts:474-479`）。→ 反射触发器必须保留，可压缩写进上下文的文案；成对后每轮执行只写 enter/exit 各一条，重复量本身会降。
- [x] B11. **`tool.done` 回执成本**：1039 条、52,311 字符，最大单项；结果不可替代。→ **已定（2026-12-11）：不是问题，不处理。** 回执是长动作唯一的结果来源，量级随动作数线性增长，属正常成本；不压缩格式。
- [x] B12. **`chatRepeat` Map 键从不删除**（`src/body/index.ts:468`）。→ **已定（2026-12-11）：整条功能删除，不是加清理。**

  这条 Map 只服务「复读抑制」：同一人同一句文本在 60 秒内第 4 条起丢弃（`src/core/chat.ts:8`、`:66-68`）。功能与表一起删，不留有界缓存，也不留开关。

|                                                                                         |     |     |
| --------------------------------------------------------------------------------------- | --- | --- |
| 删除面（全部引用已核，`grep -rn "repeatCount\|CHAT_REPEAT\|chatRepeat" src/ tests/`）： |     |     |

- [ ] `src/body/index.ts`：`:468-480` 表与计数逻辑、`:471` 的 key 拼接、`:486` 传入的 `repeatCount`、`:14` import 里的 `CHAT_REPEAT_WINDOW_MS`。
- [ ] `src/core/chat.ts`：`:8` 注释里那一条、`:17-18` 的 `repeatCount` 入参、`:32-33` 两个常量、`:65-68` 丢弃分支。
- [ ] `tests/chat.test.ts`：`:4` import 的 `CHAT_REPEAT_MAX`、`:36-44` 复读用例。`tests/body.test.ts` 没有相关用例（已核）。
- [ ] 文档：`docs/BASELINE.md:487` 的「服务器回执/重复刷屏丢弃」改为「服务器回执丢弃」——**代码删完再改**，否则文档又先行一步；`docs/event-system-audit-2026-12-09.md:136`、`:212` 是历史 artifact，按约定不改写，落地时追加注记。
- [ ] 代价（记录在案，不改决定）：宏或连发重复同一句话时，每条都会 L3 唤醒并进上下文。用户 2026-12-11 已接受。
- [ ] 接口影响：`ChatInput` 少一个可选字段、两个导出常量消失，`classifyChat` 的签名变化——已在此处点头，实施时不再另问。
- [ ] B13. **`pickupSignaled` 潜在卡住**：事件已发但反射未 claim、掉落持续存在时不再重发（`src/body/index.ts:797-830`、`:917-942`）。→ `0.6-1` 给出结构性答案：活动条件必须有「认领超时兜底 end」，否则卡住的不是重发，而是状态永久 active。实施时一并做，不再靠运行时观察。
- [x] B14. **死因字符串匹配已删除**（原 `lastDeathCause` 两秒残留，`src/body/index.ts:508`、`:522`）。**已定并已实施（2026-12-12）**：不再从服务端播报里正则猜死因——`DEATH_MESSAGE`、`lastDeathCause`、2 秒配对、`<` 前缀与用户名包含判定全部删除；`self.death` / `self.respawn` 的 `cause` 字段与文案一并去掉（公开载荷变化，已点头）。改由 `chat.system` 事件把服务端公屏文本原样注入上下文（L2，只记录不唤醒），死因由模型从原文自己读。玩家话仍走 `player.chat`，不重复进上下文。验证：`tests/body.test.ts` 两条新用例通过，`npm run typecheck` 通过。
- [ ] B15. **`classifyChat` 注释与实现不符**：注释说判 L2/L3/L4，实现只有丢弃或 L3（`src/core/chat.ts:60-88`）。→ 改注释或改实现，用户定。
- [ ] B16. **`docs/BASELINE.md:483-501` v0 事件清单落后**：缺 `self.dimension`、`reflex.flee`、`reflex.mlg`、`item.drop.nearby`，等级标注与代码不一致。→ `0.7` 已改口径：不是补这 4 种，是整体替换为「7 类条件 + 单点事件」，并注明「只增不改」这条契约同时失效。
- [ ] B17. **FengWang CLI 错配**：`.fengchao/config.yaml:9` 为 `fengwang_dir: "fengwang"`，目录不存在；`memory-map.md` 在 `fengchao/` 根；`fengwang --query` 报 `missing_required_file`。→ 修配置路径。

---

## C. Live State / Token 其余发现

- [ ] C1. **关键方块逐格全量列出**：`sampleBlocks()`（`src/body/live_state.ts:541-581`）在半径 32 格（`PERCEPTION_RADIUS=32`，`src/shared/live_state.ts:172`）逐格过滤 `KEY_BLOCK_SET`（`:222-273`），存名称+距离+坐标；`blocks` 渲染器（`src/shared/live_state.ts:447-456`）一格一行。→ 由 A4 处理。
- [ ] C2. **「不做合并」是显式契约**：`docs/BASELINE.md:203` 与零截断计划 `:102-107`。→ A4 落地时同步。
- [ ] C3. **测试契约冲突**：`tests/live_state.test.ts:115-132` 与 `:134-144`。→ A4 落地时替换，不留兼容层。
- [ ] C4. **原则冲突**：`docs/CONVENTIONS.md:156`。→ A4 落地时写入授权例外。
- [ ] C5. **采样成本**：`KEY_BLOCK_SET` 注释称每轮约 27 万次迭代（`src/shared/live_state.ts:268-273`）；合并不会加重。→ 仅背景，非修改项。

---

## D. 已判断不用改（列全供复核，避免被误当遗漏）

> 这里的「不改」指不删除、不降低信息量；形态可能按 `0` 节重组（改名、成对），逐条已注明。

- `player.chat`：唯一 User 来源；有人说话才产生，零成本，保留（`src/core/chat.ts:60-88`）；其内部的复读抑制整条删除，见 B12，事件本身不动。
- `self.dimension`：计划明确要求与 respawn 分开的 L3（`fengchao/plan-records/2026-12-06_001_下界里程碑与末地门槛.md:22`），保留。
- `reflex.mlg`：安全反射，测试与真机 smoke 齐备（`tests/body.test.ts:658-689`、`scripts/mlg-smoke.ts`），保留；形态改为 `mlg` enter/exit（`0.3`）。
- `design.done/failed/cancelled`：设计会话启用时才产生，携带 revision 与失败原因，保留。
- `system.kicked/disconnected/reconnected/error`：语义不同，快照不含连接与诊断信息，保留；保持 `point`（`0.8-06`）。
- `self.death` / `self.respawn`：快照无死亡史与掉落坐标，保留；两条都保持 `point`（`0.8-06`）。死因字段已随 B14 删除，原文由 `chat.system` 提供。
- `chat.system`：2026-12-12 新增的 `point` 事件（`src/body/index.ts` 的 `bot.on('message')` system 位，L2）。服务端公屏文本原样进上下文、不唤醒；玩家话仍走 `player.chat`，两条路径不重叠。
- `reflex.engage` / `reflex.flee` / `item.drop.nearby`：反射的唯一触发入口，删事件等于删行为；事件重组为 `combat`/`flee`/`pickup` 的 enter/exit（`0.3`），触发入口不变，只压缩上下文文案。
- 零触发的 6 种（`player.chat`、`self.dimension`、`reflex.mlg`、`design.*` 三种）：按职责判断而非触发次数；六小时样本已足够。
- `docs/event-system-audit-2026-12-09.md`：本次审计 artifact，不是待改项。

---

## E. 交付层面的事实

1. 日志仅剩 6.26 小时，首小时 agent 事件流缺失；重装系统丢失的几十小时日志无法恢复。所有频率结论只在这份样本上成立。
2. 工作区 28 项改动中有一部分不是本次调查产生的（`fengchao/` 记忆与 changelog、`.fengchao/config.yaml`、`src/agent/meta.ts`），且会话期间仍在变化；动手前需确认这些改动是否与本次交付同源。

---

## 使用方式

1. 在每项前的方括号里勾定（可写自定义改法）；`[x]` 表示已定，不再重复讨论。
2. `0` 节先定命名、方案与那七项参数（`0.8-01`…`0.8-07`）；它的设计文档另存 `docs/superpowers/specs/2026-12-11-event-model-unification-design.md`，批准后按 TDD 实施。
3. A2、A4 勾定后由我先写设计文档，经你批准再用 TDD 实施。
4. B/C 类只实施被勾定项；B12 已定且是纯删除，不需要设计文档，按删除面清即可。D 类无需操作，仅用于复核。
