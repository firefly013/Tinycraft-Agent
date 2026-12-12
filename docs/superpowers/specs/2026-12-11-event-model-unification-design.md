# 事件模型统一设计（2026-12-11）

- 状态：设计待用户批准
- 范围：事件协议、条件监测器、现有事件的成对边沿迁移、玩家靠近/远离
- 关联：`docs/event-system-audit-2026-12-09.md`、`docs/pending-changes-2026-12-11.md`

> 勘误（2026-12-11 并入审查，以 `docs/pending-changes-2026-12-11.md` 0.6-1 与 A5 为准）：
>
> 1. §6「活动条件由执行体 `begin`/`end` 驱动」按字面会成环——执行体本身由 `enter` 触发。真实写法：**检测器 `begin`、执行体 `finally` `end`**，并补「认领超时兜底 `end`」。
> 2. §7.2 取 `bot.players` 会多出第二个真源：仓库没有一处读 `bot.players`，`sampleEntities()`（`src/body/live_state.ts:484-527`）已带玩家名与距离，抽成每秒采样即可。
> 3. §11 待确认补两项：命名候选（§5.1 已按 `type` + `phase` 写，需用户确认）、`eat` 循环的硬上限。

## 1. 意图与原因

当前事件模型有三套写法并存：

- 边沿但只有进入：`danger.nearby`、`reflex.mlg`、`item.drop.nearby` 进入时发一次，复位只改布尔值，不发退出事件。
- 电平 + 节流：`reflex.engage`、`reflex.flee`、`reflex.eat` 在条件持续期间按 3/2/4 秒重复发。
- 单点事件：`player.chat`、`tool.done`、`self.death`、`self.dimension`、`system.*`、`design.*`。

结果是同一个「持续状态」有时只留一条进入记录，有时每几秒刷一条；模型既读不到「什么时候结束」，也无法用统一规则消费。用户要求统一，并明确选择方案 B：**统一协议 + 统一条件监测器**。

## 2. 目标与非目标

目标：

- 持续状态一律成对：`enter` 与 `exit` 各写上下文一次，共享同一 `key`。
- 瞬时事件保持单点 `point`，不硬造退出。
- 消除散落的布尔锁存与重复节流；「只发一次、结束发一次」由机制保证，而不是每个开发者记得。
- 反射匹配只由 `enter` 触发；`exit` 永不触发反射。
- 玩家靠近/远离按同一机制实现。

非目标：

- 不改事件等级语义（L2/L3/L4/L5 与 `silent` 定义不变）。
- 不把 `player.chat`、`tool.done`、`design.*` 等瞬时事件改成边沿。
- 不处理 `self.health` 的删除/聚合（待 `pending-changes` A1 决定；若保留，可按同一机制变成阈值条件）。
- 不做日志/DB 落盘改造（`tool.done`、`design.*` 盲区另项处理）。

反目标：

- 为兼容旧事件名保留别名或双发。
- 把「持续状态」判断塞进渲染层或模型提示词。
- 用新的 pipeline 抽象替换现有 `intake`/`Runner`（那是另一层，不在本次范围）。

## 3. 约束

- `src/core` 不 import `src/body`；条件判定在身体层，事件仍经 `BodyOptions.onEvent` 进入 `Runner`。
- `silent` 语义保持不变：L5 静默事件写上下文、不唤醒；反射真的抢占时才 `intake.interrupt()`（`src/agent/runner.ts:237-243`）。
- 反射持有身体期间 L3/L4 排队、结束后按序重投（`src/core/intake.ts:82-87`、`:93-107`）；enter/exit 必须保持发射顺序。
- 不保留兼容层：事件改名后，旧名、旧测试、旧文档一起删。
- 快照不承担状态机职责；状态事件只负责「开始/结束」记录。

## 4. 方案选择

| 方案                            | 做法                                                | 取舍                                    |
| ------------------------------- | --------------------------------------------------- | --------------------------------------- |
| A 只统一协议                    | 加 `phase` 字段，逐处改发射点                       | 改动小，但布尔锁存和漏写退出仍靠人      |
| **B 协议 + 条件监测器（已选）** | A + 一个 `ConditionTracker` 统一采样/迟滞/begin-end | 一次迁移成本，之后同类条件只填数据      |
| C 单事件 + active 字段          | 不拆 enter/exit，payload 带 `active`                | 消费方要自己判断状态转换，排序/去重易错 |

## 5. 事件协议

### 5.1 `LogEvent` 字段

在 `src/core/events.ts` 增加：

```ts
export type EventPhase = 'point' | 'enter' | 'exit';

export interface LogEvent {
  type: string; // 稳定主体名：'danger' | 'combat' | 'player.chat' | ...
  phase: EventPhase; // 新字段；point 表示瞬时事件
  key?: string; // 状态实例标识；缺省用 type（玩家的 key 为 `player:<username>`）
  // 其余字段不变：kind / level / silent / payload / text / ts
}
```

- `type` 不再把方向写进字符串：`danger.nearby` → `type:'danger', phase:'enter'`；`reflex.engage` → `type:'combat', phase:'enter'`。
- `key` 用于多实例状态（每个玩家一对）；缺省时 `key = type`。
- `text` 仍是给模型看的正文；`batchText()` 统一加前缀：`enter` → `[开始] `，`exit` → `[结束] `，`point` 不加。前缀只加一次，避免各发射点各写一套。
- 日志/DB 落盘增加 `phase` 与 `key` 字段；旧记录不回溯。

### 5.2 反射匹配

`selectReflex` 只对 `phase === 'enter'` 做匹配：

```ts
if (event.phase !== 'enter') return { kind: 'ignore', reason: 'exit/point 不触发反射' };
```

`REFLEXES` 的 `types` 改成主体名：`['mlg']`、`['flee']`、`['combat']`、`['eat']`、`['pickup']`。`exit` 事件仍走 `intake`，只写记录。

## 6. 条件监测器

新增 `src/body/conditions.ts`（身体层；只认识判定与事件草稿，不认识模型）：

```ts
interface ConditionDraft {
  level: Level;
  silent?: boolean;
  payload?: unknown;
  text: string;
}

interface ConditionSpec {
  name: string; // 'danger' | 'combat' | ...
  cadence: 'second' | 'tick'; // 采样频率
  clearSamples?: number; // 迟滞：连续多少次不活跃才 exit
  evaluate(): { active: boolean; data?: unknown };
  enter(data?: unknown): ConditionDraft;
  exit(data?: unknown): ConditionDraft;
}

class ConditionTracker {
  add(spec: ConditionSpec): void;
  sample(cadence: 'second' | 'tick'): void; // 状态条件
  begin(name: string, data?: unknown): void; // 活动条件：显式开始
  end(name: string, data?: unknown): void; // 活动条件：显式结束
}
```

- 状态条件（`danger`、`player.near`）由 `sample()` 驱动：不活跃→活跃发 `enter`；活跃→不活跃累计 `clearSamples` 次后发 `exit`，计数器清零。
- 活动条件（`combat`、`flee`、`eat`、`pickup`、`mlg`）由执行体 `begin/end` 驱动：`begin` 幂等、`end` 幂等；`end` 在 `finally`/`abort` 路径也必须发。
- 同一个 `name` 同时只允许一个活动实例；多实例状态用 `key`（玩家名）区分，tracker 内部按 `key` 存 active 集合。
- 所有事件仍经现有 `emit()` → `BodyOptions.onEvent` → `Runner.notify`；不新建第二条投递链。

## 7. 条件清单与迁移

| 新事件        | 旧事件               | 类型       | 进入/退出判据                                                                   | 等级 / silent           |
| ------------- | -------------------- | ---------- | ------------------------------------------------------------------------------- | ----------------------- |
| `danger`      | `danger.nearby`      | 状态，1 秒 | 进入：`assessCombat` 判 `flee`；退出：连续 30 次样本不判 `flee`（复用现有迟滞） | enter L3；exit L2       |
| `combat`      | `reflex.engage`      | 活动       | `runKillAura` 开始 / 无目标、判 flee、30 秒上限、abort                          | enter/exit 均 L5 silent |
| `flee`        | `reflex.flee`        | 活动       | `fleeFromDanger` 开始 / 到达安全、被抢占、abort                                 | enter/exit 均 L5 silent |
| `eat`         | `reflex.eat`         | 活动       | 进食反射开始 / 不饿、没食物、abort                                              | 均 L5 silent（A2 已定） |
| `pickup`      | `item.drop.nearby`   | 活动       | `pickupDrops` 开始 / 捡完、超时、abort                                          | 均 L5 silent            |
| `mlg`         | `reflex.mlg`         | 活动       | 快速下落且 `planMlg` 有方案 / 着地、方案失效、abort                             | 均 L5 silent            |
| `player.near` | 新增（A5）           | 状态，1 秒 | 进入：距离 ≤ 16；退出：距离 > 24（迟滞）；key=`player:<username>`               | enter L3；exit L2       |
| `health.low`  | 若保留 `self.health` | 状态，1 秒 | 低血阈值 + 迟滞                                                                 | 待 A1 决定，不纳入本次  |

`danger` 的退出事件文案建议：`危险解除：附近没有判定为打不过的目标。` 进入文案沿用现有 `dangerText`，但去掉「身体正在往怪物最少的方向撤」的进行时（撤退由 `flee` 成对事件表达）。

### 7.1 `eat` 的连带修改

当前 eat 反射一次只 `consume` 一口（`src/body/index.ts:912-916`），靠扫描每 4 秒重发。改成边沿后不会重发，因此执行体必须在一次反射内循环吃到不饿或没食物；否则会出现「进入一次、吃掉一口、再也不吃」。这是本设计的必要组成，不是额外功能。

### 7.2 玩家靠近/远离

- 数据来源：`bot.players` 的实体位置；跳过自己；每玩家一条状态。
- 进入/退出阈值先按 16/24 格（迟滞 8 格）提案，待用户确认。
- 事件正文：`[开始] 玩家 <name> 靠近（X 格）` / `[结束] 玩家 <name> 离开（Y 格）`。
- 不做聚合：两个玩家各自一对；不用「最近玩家」一个状态，避免丢名字。

## 8. 上下文语义

- enter/exit 都写上下文；`point` 只一次。
- exit 默认不唤醒（L2 或 L5 silent），只有 `danger` 的进入是 L3 唤醒。
- `batchText()` 加前缀后，模型能直接看出「开始/结束」；`silent` 仍只影响唤醒与 abort，不影响是否写记录。
- 反射独占身体期间，enter/exit 都进 `deferred`，`reflexFinished` 按原顺序重投；不合并、不去重。

## 9. 测试

- `tests/conditions.test.ts`（新）：状态条件 enter 一次、exit 一次；迟滞未满不发 exit；活动条件 begin/end 幂等；abort 路径必发 exit；多 key（玩家）互不影响。
- `tests/body.test.ts`：每个旧事件迁移后的进入/退出断言；eat 循环吃到不饿；danger 30 次迟滞；player.near 16/24 迟滞。
- `tests/runner.test.ts`：`enter` 触发反射、`exit` 不触发；静默 enter/exit 写记录但不唤醒；eat silent 时未抢占不 abort、抢占才 interrupt。
- `tests/intake.test.ts`：enter/exit 在反射期间排队顺序不变。
- 删除旧的 `danger.nearby` / `reflex.engage` / `reflex.flee` / `reflex.eat` / `item.drop.nearby` / `reflex.mlg` 断言，不保留兼容测试。

## 10. 文档

- `docs/BASELINE.md:483-501` 的 v0 事件表整体替换为新的 7 类条件 + 单点事件；`:129`、`:501` 的「没有 hostile.nearby/player.joined/left」按新语义重写。
- `docs/ARCHITECTURE.md:79-94` 增加 phase 与条件监测器说明。
- `docs/pending-changes-2026-12-11.md` 的 A5 更新为「已纳入本设计」；B2/B3/B4/B5 标注处理方式。
- 不改历史计划文档；如需说明，追加注记。

## 11. 待用户确认

1. `player.near` 阈值 16/24（迟滞 8 格）是否合适；进入 L3、退出 L2 是否符合预期。
2. `self.health` 是否按 A1 删除/聚合；若不删，是否本次一并改成 `health.low` 阈值条件。
3. `eat` 反射改为一次循环吃到不饿，是否接受这一行为变化。
4. `system.disconnected/reconnected`、`self.death/respawn` 是否保持 `point`（本设计建议保持，只有持续状态才成对）。
