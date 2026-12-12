# Mindcraft Baseline

> 历史文档：这是 v0 动工前的设计基线，描述的是当时的计划，不代表现状。
> 当前设计见 [`ARCHITECTURE.md`](ARCHITECTURE.md)，开发规范见 [`CONVENTIONS.md`](CONVENTIONS.md)。

> 一个薄到一天能读完的 Minecraft Agent：**事件是数据，控制面只有一台机器，反射层独立，工具不替模型做决定。**

状态：设计基线，v0 未开工
日期：2026-11-08（rev.2：修正 L5 语义 / 新增反射层 / 长动作与 `collectBlock`）

---

## 0. 这个仓库为什么存在

旧仓库（mindcraft-ce，28 天 / 217 次提交 / `src` 5.3 万行 / 工具 61 个）不缺功能，缺的是**可推理的形状**。复盘出三条病根：

1. **一个事实，多个副本。** "现在谁可以动身体"有五个答案（身体锁、紧急锁、穿锁名单、反射抢占、续做），"请求在不在飞"又各记一份，散在 6 个文件的 6 个字段里，没有任何一处能一眼看到。
2. **机制之间互相仲裁。** 每加一个机制都要和已有的一切对齐，于是长出「不生产能力、只生产谁赢规则」的文件（`reflex_override.ts` 237 行），和约 1,950 行仲裁测试。
3. **没归因的观察长出机制。** 保命层的立项事故，是模型被测试指令要求"放水测试溺水"造成的，被误判成模型缺陷；而后来第一起真实溺水死亡，反而是保命反射和模型抢身体造成的（旧仓库 `scheduler.ts` 注释，2026-10-18 17:59，`escapeWater` 被 `EMERGENCY_LOCKED` 拒了十几轮后 drowned）。

这个仓库只做四件事：

- 保留旧仓库里**已经验证过的机制**：事件分级投递、单动作通道、抢占 + 续做、反射优先级；
- 把**控制面**收成一台机器（谁在动身体）；
- 把**反射层**独立出来（不请自来者按优先级排队）；
- 把**策略层**清空，只留工具和报告。

---

## 0.1 实现状态与偏离（2026-11-08）

这份文档是设计基线；下面是实际落地时**已经做了**和**和设计不一样**的地方。写在一起，免得文档和代码各说各话。

### 状态

| 阶段                                                    | 状态                                                                              |
| ------------------------------------------------------- | --------------------------------------------------------------------------------- |
| v0-a 内核（事件 / 控制面 / 反射层 / 投递 / 轨迹）       | 完成，55 个单测                                                                   |
| v0-b 身体（12 工具声明 / 快照 / 9 原语 / mineflayer）   | 完成，假 bot 可测；真机未验                                                       |
| v0-c 装配（pi-durable 会话 / 提示词 / 请求标志 / 入口） | 完成，faux 模型端到端                                                             |
| v1 战斗反射（ttk/ttd + 扫描 + 接管）                    | 完成                                                                              |
| v2 进食反射                                             | 提前落地（最低风险的一条保命）                                                    |
| v3 落地水反射（MLG）                                    | 完成（真机：14 格坠落 0 伤、水收回；形式取自 `@nxg-org/mineflayer-common-sense`） |
| v4 溺水反射                                             | 完成（真机：水下 5 秒触发上浮；不用 `bot.oxygenLevel`——这版元数据是坏的）         |
| 真机验收                                                | **未做**（需要一台开放 LAN 端口的世界）                                           |

代码量：`src` 约 8,600 非空行；测试 187 个；`npm run check` 全绿。

另外已落地一项设计里没写的：**目标持久化**。`UpdateGoal` 写进 pi-durable 的会话文档（`baseline.goal`），重启后从文档读回，再进快照——这是本项目第一次用自定义文档，也顺带把"重启后会话还在"从口头变成 SQLite 实测。

### 0.2 独立审查后的收敛（2026-11-08）

一次不了解设计意图的独立审查（结论 5.5/10，"虚胖"）之后，按"三条都实现、冗余都删掉"处理。

**把纸面机制做成真的**

- **检查点续做**：`ActionContext.checkpoint()` 让原语上报进度，控制面存进 `pendingResume`；续做时原样送回 `ActionContext.resume`。`collectBlock` 真的从"已经收了几个"继续，回执按事实写"已从断点续做"或"已重新开始"（`auto` 策略）。
- **反射优先级抢占**：高优先级反射会 abort 正在跑的低优先级反射执行体（`runReflex(name, signal)`），不再是排队丢弃；被抢的反射不续做。
- **轨迹出口**：`TRACE=1` 时每条控制面转移打一行；退出时打印最近 40 行 + `describe()`。`npm run smoke` 也会打印。

**删掉没有生产者的机制**（约 250 行）

- `core/handlers.ts`：与 `selectReflex` 重复的查表。
- `ControlState.request`：intake 已有唯一的请求标志，控制面那份永远不更新。
- 无效 Effect（`dispatch` / `run-reflex`）、`Dispatcher` 的单 controller 取消杆（改成 signal 单一通道）、只被测试用的 getter 导出。

**修掉的真 bug**

- **取消不生效**：`Body.execute` 现在收 `AbortSignal`，每个原语都接（`dig` 会 `stopDigging`，`collectBlock` 会 `cancelTask`）。
- **旧 promise 晚到覆盖续做结果**：每次执行带 attempt 计数，过期执行作废。
- **`collectBlock` 数量放大**：count=1 不会再收 8 个。
- **`bot.on('error')` 缺失**：补上，转成 L4 事件而不是杀进程。
- **`main` 的 spawn 竞态**：先查 `entity` 再等 `spawn`（最多 30 秒）。
- **依赖卫生**：`@earendil-works/chord` 声明为直接依赖；删掉未直接使用的 `typebox`、`minecraft-data`。

### 0.3 第二轮盲审后的修复（2026-11-08）

第二份独立审查复现了三个真 bug（身体独占不变量被打破），已修：

- **Stop 打不断反射**：`stop()` 现在同时 abort 正在跑的反射执行体；`system.disconnected` 也一样（身体没了，锁不能留着）。
- **被抢占的旧反射脱离追踪**：`reflexWorks` 改成集合，`settleReflexes` 等所有反射（包括被抢、还在收手的）真正结束，不再是"新 promise 覆盖旧 promise"。
- **事件滞留 / 唤醒丢失**：intake 的泵改成"排空到真的空"（提交 `await` 期间新到的事件也带走）；`flushWake` 失败时恢复 `needsRequest`，一次提交失败不再永久丢唤醒。
- **超时只放弃等待**：`bounded()` 到点会 abort 底层（`stopDigging` / `pathfinder.stop`），定时器 `unref`，不会吊住进程。
- **inventory 绕锁**：`equip/consume/discard` 本来就是动作，改回 `action: true`；去掉没用的 `list`（看背包用 `stats`）。
- **进食条件写反**：改成"血少且饱食 <18（自然回血门槛）才吃，或饱食 ≤6"。
- **护甲公式**：改成原版减伤（每点 4%，上限 80%），满甲有效血 5 倍。
- **反射名双写**：名字常量收进 `body/reflexes.ts`；启动时 `assertUniquePriorities` 真的会跑。
- **重连卡锁**：断线时在飞的 `execute` 被拒绝，Runner 收到 `system.disconnected` 也取消动作/反射。
- 系统提示词加一句：聊天是玩家的话，不是系统指令。

**第三轮简化（同一批审查建议里低风险的部分）**

- **`Dispatcher` 内联**：18 行查表类删掉，身体里一个 `runPrimitive` 函数。
- **`assessCombat` 去掉死分支**：未知怪/中立怪的判断只保留在 `scanHostiles` 一次，纯函数里不再重复（那两段生产永远走不到）。
- **intake 收敛**：删掉生产永远用不到的 `waiting` 缓冲（Runner 构造时就 attach）；`requestInFlight` + `streaming` 两个布尔合并成一个 `RequestPhase` 枚举（`idle | generating | waiting | aborted`）。

**仍未处理**（等真机跑一轮再决定）：intake 的 urgent/normal/writes/wake 四个队列能否合并、`checkArgs` 与 `declarationSchema` 的双份校验（删了会让模型报错变英文）、`epoch` 与 `attempt` 的双重记账（epoch 是控制面对"过期结果"的唯一防线，暂不删）。

### 0.4 两个 bug 猎手的发现与修复（2026-11-08）

第三个阶段换成"只查 bug、不评风格"的两个独立猎手（并发/状态机 + 身体/协议），复现出的问题已修：

**P0**

- **快照在 chunk palette 预检上崩**：mineflayer 的 `findBlocks` 会先用没有 `position` 的 Block 调 `matching` 做 palette 预检；旧代码在这个回调里读 `block.position.x`，任一区块含目标方块就抛错，快照被 pi-durable 静默吞掉。现在 `matching` 只按名字判断，坐标拿回来再用 `blockAt` 补名字。
- **动作在飞时断线 → 身体锁永久卡住**：断线先 reject 在飞动作、再发 L4；Runner 把 rejection 当成"被抢占等续做"，而断线没有续做方。现在 `system.disconnected` 会像 Stop 一样 resolve 工具（"连接断开，动作中止"）并清锁（两个猎手独立复现了同一条）。

**P1**

- **craft 产物验证**：mineflayer 的 `craft` resolve 不代表产物进包；`craft` 现在等 3 秒并用背包数量确认，没增加就明确回“合成失败”，不再假装成功。
- **GoTo 掉血保护**：`maxDropDown=3`；goTo 每 100ms 监控血量，掉血立刻停 pathfinder/dig 并回报“中止 goTo”，避免低矮矿道里被摔死。
- **Movements 初始化/自由度**：曾因在 `wireBody` 同步阶段构造而 100% 失败；现在延迟到 `spawn`。GoTo 曾用 `canDig=false` 的 walk 配置导致地下/竖井 NoPath——已改成单套最大自由度配置（可挖、可垫柱、parkour、分段推进），硬边界 `maxDropDown=3` 不摔伤、避开伤害方块。
- **右键容器不关窗**：打开的窗口会让之后的 equip/consume/discard 点到容器槽位。现在 `useBlock` 打开即关、`inventory` 操作前先关。
- **`craft` 的 count 是合成次数不是产出个数**：`count=4` 且配方产 4 个时实际做 16 个却报 4 个。现在按 `ceil(count / 每配方产量)` 执行，回执按真实产出报告。
- **`mineBlock` 不校验距离**：mineflayer 的 dig 只等本地计时，超距目标会"报成功但服务器没破坏"。现在 >5 格直接回"太远够不着，先 goTo"，`diggable === false` 也拒绝。
- **快照背包不带槽位**：`inventory` 工具只能按槽位操作，模型却看不到槽位。现在渲染成 `name×count@slot`。
- **intake 写失败紧循环**：`write` 持续失败时泵在同一轮里无限重试（微任务饥饿）。现在一轮只试一次，下一条事件再重试。
- **`abort` 失败丢事件、相位卡死**：现在先入队事件再 abort；abort 抛错时把请求相位放回 `idle`，事件不丢。

**P2**

- `collectBlock` 按"方块是否真的消失"计数；`craft` 加超时并改成 `manual` 策略（不重放，避免材料扣两次）；未加载区块不再说"已经是空气"；重连 L3 等到新生 `spawn`；`main` 的启动等待也改成等 spawn；`manual` 命令串行执行并走参数校验；过期执行的 `checkpoint` 不再写进新一轮；`onTrace`/`onError` 抛错不再破坏状态机与泵；反射名字也纳入唯一性校验。

### 偏离（都是有意的简化）

1. **`ResumeSpec` 简化为一个策略字符串**。设计里是 `{ policy, checkpoint(), restore() }`；实际是声明上的 `resume: 'auto' | 'checkpoint' | 'manual'` + 执行中调 `runner.checkpoint(value)`，续做时**沿用原参数**。v0 的原语都是幂等的（"再挖一次"不会错），不需要参数重算；等真出现需要折算进度的工具再补 `restore`。
2. **反射表放在 `src/body/reflexes.ts`**，不在 core。它是领域数据（哪条反射接什么事件），core 只提供 `ReflexSpec` 类型和优先级比较。
3. **`Body` 接口没有 AbortSignal**。取消只有一个入口：`body.cancel()` → 分发器 abort 当前原语。两个取消通道没必要。
4. **事件表实际落地比设计少**：没有 `player.joined/left`、`inventory.changed`、`hostile.nearby` 三种。战斗扫描**不产生普通事件**，只在评估结论是"该动手"时发一条**静默** L5 `reflex.engage`——扫描是感知，接管才是事件；静默事件触发反射，但不进模型上下文。实际事件清单见 §5 末尾表格（已同步）。
5. **目录和设计图略有出入**：`core/` 5 个文件（没有 `loop.ts`，提示词/尾巴原语在 `agent/loop.ts`，因为它们要 import pi-durable）；`agent/` 5 个；`body/` 9 个。
6. **战力评估不读 `entity.attributes`**，只用兜底数值表 + 护甲点数。真机上属性可能更准，但表够用，先不引第二份真源。
7. **进食反射用的是固定食物名表**，不读 `foodPoints`。表外的食物不自动吃。
8. **`tool_choice=required` + `Finish`**：硅基流动文档没写 `tool_choice`，但实测请求体里 `required` / 指定函数 / `none` 都返回 200（thinking 关闭时）；pi-ai 的 openai-completions 也支持，只是 pi-durable 的 stream 设置不透传，所以在 `beforeProviderRequest` 钩子里塞进请求体（`withToolChoice`，只在有工具时注入，压缩请求没工具不能带）。`required` 之下模型每轮必须调工具，"确实没动作"需要合法出口——`Finish` 作为本地工具返回 `terminate`，本轮直接结束、不占身体。实测启用后 4/4 请求都是 `toolUse`，0 次"只回文字"。
9. **`bot.oxygenLevel` 在 1.21.4 这版是坏的，别用**：mineflayer 用 `round(air_supply/15)` 算氧，但实测玩家实体的 `air_supply` 元数据在岸上读 18、下水后在 -4…-19 来回跳，`oxygenLevel` 永远是 0/-0。溺水反射因此改为"眼睛那格是不是水 + 自己数 tick（20/s，阈值 100 tick）+ 水下掉血立刻触发"，不依赖任何氧气字段。
10. **保命反射（落地水）借 `@nxg-org/mineflayer-common-sense` 的形式**：身体每 `physicsTick` 检测"正在掉 + 够高 + 有水桶 + 落点看得见"，发一条静默 L5 `reflex.mlg`；`mlg` 反射优先级 40、不可被抢。两条硬要求是实测出来的：(a) 反射期间**冻结身体**（清控制状态、停寻路/挖掘），否则被打断的动作会继续推人；(b) **每 tick 重发放水包**，只发一次常被朝向/时序吞掉——用 `bot.look(..., force)` + `activateItem()` 每 tick 各发一次，直到水真的出现。拾取/战斗/进食这些反射照旧按优先级排队，抢不动 `mlg`。

### 0.5 自我进化（可选）与提示词集中（2026-11-08）

**提示词全部集中到 `src/prompts.ts`**：系统提示词、初始消息、自我进化提示词、13 个工具及参数说明。`catalog.ts` 只留结构（名字/模式/占不占身体/续做策略/参数类型），工具说明从 `prompts.ts` 取，缺条目会在启动时抛错，有测试钉住。运行期回执（"身体正忙"、"没走到"）不在此列——它们与逻辑强耦合。

**自我进化**是可选模式，默认关闭：

- 机器人跑在一个独立 git worktree 里（`npm run self` 首次创建），**那个 worktree 就是它的全部世界**；它运行的代码和它改的代码是同一份。
- `SELF_TOOLS=1` 时，工具面 = 13 个游戏工具 + 5 个自我进化工具（`read`/`write`/`edit`/`shell`/`Restart`；Windows 用 `powershell`，因为 System32 的 bash 是 WSL 启动器）。
- 范围由提示词约束（不是门禁）：不只是修 bug，任何它觉得不合理的地方都可以改；在 Less is More 前提下可以给自己添加需要的工具（先复用/改/合并，新增必须同时删掉至少同等复杂度，不引入依赖/大抽象）；一次只改一件事，行为变化要有回归测试；`npm run check` + `npm run smoke` 绿了再提交，最后调 `Restart`。
- 提交前看 `git diff --stat`：净增行数应为负或接近零；如果变多要说明为什么值得。
- **Token 预算**：`TOKEN_BUDGET` 默认 `0`（不限，只统计）；设正数才是硬预算。`src/agent/budget.ts` 用 `GenerationTask.afterResponse` 累计 `totalTokens`，实时打印并写 `state/token-budget.json`；达到上限写 `state/token-budget-exhausted` 并退出，supervisor 轮询同一文件做第二道停机。预算跨 `Restart` 保留。
- `Restart` 工具是唯一重启入口：工作区有未提交改动就拒绝；supervisor 侧也会再查一次，绕过工具直接写请求也没用。
- `scripts/self/supervisor.ts`：收到重启请求就重启；**任何时刻崩溃都回滚一个提交**（tag 坏版本 + `reset --hard HEAD~1`），连续崩溃 3 次停机。
- 回滚后机器人**会收到通知**：supervisor 落 `state/rollback-notice`，下次启动作为第一条消息喂给模型。通知只陈述事实（被回滚、上一版没生效），并说明**不一定是代码问题**（可能是 OOM/网络/服务端），由它自己查日志判断。
- **刻意不设补丁门禁**：限制 diff 大小/路径/测试只能加会误伤，而最终一定有人 review 筛选。机制只负责"崩了能退回能跑的版本"。
- **主 checkout 不被它碰**。`npm run self:adopt` 是人的动作：打印 diff 与日志，确认后 fast-forward 合入；合入后重启生产进程才生效。

安全边界要说清：给了 shell 就等于给了它改自己代码的能力。没有门禁意味着"自我进化、Less is More"只能靠提示词与最终 review，不能靠机制保证。

### 0.6 日志（2026-11-08）

补上旧项目同等层次的诊断（不搬 UI / feedback / harness-events）：

- `bots/<name>/logs/agent-YYYYMMDD.log`：JSONL，`ts/level/mod` + 字段；同步 append（崩溃不丢最后几行）；字段完整保留；写失败只报一次，永不拖垮 agent；warn/error 镜像 stdout。
- `bots/<name>/logs/request-NNN.log`：模型实际收到的消息列。每次请求**覆盖**当前页（打开就是那一代的全貌）；`beforeCompact` 翻页（压缩 = 新一代上下文）。
- hooks：provider 终态（`stopReason` / `errorMessage` / usage）、上下文压缩（原因 / 条数 / 保留位置）。
- 每 60 秒一行 `memory`（rss / heapUsed / external）：OOM 被杀时 stderr 往往没有线索，这行是"崩之前内存在涨"的唯一证据。
- 轨迹：`onTrace` 走 `debug` 落盘；`TRACE=1` 额外打控制台。

### 0.7 感知：LiveState 与截图全量搬上游（2026-11-08）

之前基线的快照只有位置/血量/饱食/背包/附近方块与实体；现在**全量搬上游那套**：

- `src/shared/live_state.ts`（608 行，纯类型 + 渲染）与 `src/body/live_state.ts`（采样，639 行）原样搬入，字段与渲染文案与上游一致：身体（血量/饱食/饱和度/**经验/姿势/着地/药水效果**）、装备（主手/副手/护甲/**耐久原始读数**）、背包（槽位、快捷栏 `*` 标记、同类合并）、位置（坐标/朝向/群系/速度）、环境（时间/天气/光照/第几天）、实体（编号/距离/血量/玩家与掉落物名字/村民婴儿标记）、关键方块（半径内全部明细）、截图（文件/时间/这一帧朝向/颜色/可信度）、目标、**当前动作**（`LiveState.meta.currentAction`，由控制面 `Runner.actionSummary()` 提供）、打开中的界面、游戏模式。
- 截图管线在 `src/body/vision/`：`prismarine-viewer` + `three` + `node-canvas-webgl` 渲染成 JPEG，写 `bots/<name>/screenshots/`；含朝向记录与颜色统计（渲染健康检查）。
- 每轮请求把截图作为 `image` part 附在快照同一条 user 消息里；视觉是**强制依赖**，不提供关闭开关（缺依赖/资产启动失败）。
- **视觉状态可见**：启动打印 `[vision] loading/on/failed`，`/status` 的 `vision` 字段同值；动态 import 失败或相机初始化失败会发 `system.error` 事件（视觉是强制依赖），不再静默。**相机等 spawn 后再初始化**（它第一行就读 `bot.entity.position`，提前构造必失败）；`ready` 才置 on，`failed` 置 failed。
- 偏离：上游的 `dangerousOps` / `safeguards` 两段（危险操作授权、保命程序）基线没有，**相关字段与采样已删**（渲染和数据结构都不留每轮空话；`players` 字段同理删除）；截图段保留。视觉依赖是原生模块，本机复用旧仓库已编译的 `canvas@3.2.3` / `gl@8.1.6` 等（干净安装需要构建工具）。
- **2026-11-09 决定：不再做版本兼容手术，把世界版本固定到渲染器原生支持的版本（当前 1.21.4）。** 之前为了画 1.21.11 的世界，堆了 state id 重映射表（1,184 行生成数据）、区块 JSON 重写、实体模型补丁、可信度裁决——每一层都绑在第三方库的内部格式上，而且**全部都静默失败过**（重映射从未生效、版本探测写错后缀、实体贴图缺失杀进程）。现在：世界版本与渲染器版本不一致时**直接不出图**（`camera._init` 抛错 → 视觉 failed → 只用文本快照），不给模型一张错图。

### 0.8 外部监控口（2026-11-08）

`ADMIN_PORT=8787 npm start` 开一个**只绑 127.0.0.1** 的 HTTP 口，用来从外部看状态/发消息/打断；不设端口就完全不开：

| 方法 | 路径                        | 作用                                           |
| ---- | --------------------------- | ---------------------------------------------- |
| GET  | `/status`                   | `describe()`、当前动作、全部轨迹、最近截图文件 |
| GET  | `/logs?tail=N`              | 当前 agent 日志末尾 N 行；不给 N 时返回全部    |
| POST | `/message` `{"text":"..."}` | 注入一条用户消息（等价于有人跟它说话）         |
| POST | `/stop`                     | 打断当前动作（等价于 `Stop`）                  |

可选 `ADMIN_TOKEN`（请求头 `x-admin-token`）。没有用户体系/TLS，注入文本按"不可信输入"处理；别暴露到公网。

### 0.9 战力与 KillAura（2026-08-11）

- **战力**：`combatPower(self)` 给出可横向比较的单值（每秒伤害 × 有效血 / 10）；打不打的判据仍是 `assessCombat` 的 ttk/ttd（ttd > 1.5×ttk 才上）。回执里会带"战斗力 N"。
- **目标扫描**：`scanTargets` 把怪物和食物动物（牛/蘑菇牛/猪/羊/鸡/兔/鱼）都扫出来，用 `kind: 'hostile' | 'food'` 分开；中立怪（末影人/猪灵/铁傀儡等）跳过。表里覆盖 60+ 常见生物（含监守者、凋灵、末影龙、劫掠者一家）；表里没写的新生物按 mineflayer 注册表的 `category` 兜底——只有 `Hostile` 才打，认不出的 Passive 不乱杀。
- **目标战力**：`mobPower(mob)` = 每秒伤害 × 血量 / 10，用来排先后；苦力怕的爆炸威胁是二值的，固定排最前；食物动物伤害 0，排最后；同战力先打近的。
- **KillAura 见啥打啥**：`combat` 反射从"打一只"改成循环（单次最长 30 秒，避免排队的模型动作被拖太久）：
  1. 扫到的所有生物都打，按**目标战斗力从高到低**；
  2. 每杀一只，把 12 格内的掉落物走过去捡掉（食物来源）；
  3. 每圈都检查取消信号，Stop/被更高优先级抢占时立刻停。
- **对模型无感**：`reflex.engage` 是静默事件，只触发反射、不写进上下文；自动战斗本身不产生模型请求。模型动作**不再排队**：身体被占时直接回 busy（排队会制造第二遍执行，违反"立刻 accepted"的契约）；同一动作重复下发则幂等 accepted。
- **事件全部边缘触发**：`danger.nearby` 进入危险发一次、脱离才重置；`reflex.eat` 饿着只喊一次；`reflex.engage` 在反射运行期间不发；`self.health` 至少隔 2 秒才写一条。只有状态变化才产生事件，扫描本身不写上下文。
- **自动战斗开关**：`bot.json` 的 `combat: false`（或 `COMBAT=0`）关闭 KillAura 与危险提醒；手动 `attack` 工具仍可用。
- **打不过时只提醒，不强制逃跑**（2026-08-11 修正）：`assessCombat` 判 `flee` 时发一条 **L3** `danger.nearby`（空闲叫醒；忙就整流到本轮结束），身体不动——10 格的"逃跑"逃不出任何生物的感知范围，只会白白打断模型。KillAura 打到一半战力恶化同样停手 + L3，不再追着送。提醒文本带原因、我的战斗力、目标战力排序，模型自己决定拉开距离/吃东西/换路。
- **渲染是紧凑行**：所有段落改成「标签：值」的短行（`身体：血量 18/20，……`、`实体：3 个，敌对总战力 6` + 一行一个实体），去连接词与重复句式，但标签保持完整可读；`ops`（危险操作授权/保命程序）两段不渲染；关键方块逐格列出名称、距离和坐标；半径内实体与关键方块全部返回，不设 16 条明细上限，也不做同名合并。
- **快照里也有战力**：`LiveState` 每个敌对实体带 `power`（食物/中立/掉落物没有），并汇总 `entitiesPower`（扫描范围内**全部**敌对实体的总战力）与 `selfPower`（同样口径的自己战力）。渲染成 `敌对总战力 X`、每个实体一行 `战力 Y`、`身体：……战力 Z`，模型可以直接比较，不用自己心算。
- **打断与续做**：KillAura 抢占模型动作时走控制面原语（abort → reflex → resume）；模型的长动作（挖矿/收集等）从检查点续做，`attack` 这类无检查点的动作按原参数重新执行。对应测试：KillAura 信号取消立刻返回、KillAura 抢占模型攻击后按原参数续做、目标按战力降序、checkpoint 续做、Stop 打断反射。

### 0.10 配置：供应商文件 + Bot 目录（2026-11-08）

- **供应商一个文件**：`providers/<id>.json`（`module` / `factory` / `defaultModel` / 可选 `models` 校验）。启动时动态 import 该 provider 模块、调用工厂、注册进 Models；**不再硬编码"只认 deepseek"**。自带 `providers/deepseek.json`；换供应商只加文件、改 Bot 引用。
- **Bot 一个目录**：`bots/<name>/` 是身份——`bot.json`、会话 `session.db`、`logs/`、`screenshots/` 都在里面。`bot.json` 写 `provider` / `model` / `systemPromptFile` / `initMessageFile` / `personaFile` / `mc{host,port,username,auth,version}` / `vision`。
- **选择与优先级**：`BOT` 选目录（默认 `MC_USERNAME`，再默认 `BaselineBot`）；环境变量 > `bot.json` > 内置默认（`SYSTEM_PROMPT` / `INIT_MESSAGE` / `MODEL_*` / `MC_*` 都可临时覆盖）。
- **工具调用播报**：`bot.json` 的 `toolChat`（或 `TOOL_CHAT=1`）会在游戏聊天框逐条打印模型工具调用 `[tool] 名字 {...}`，单条截到 230 字符；默认关，避免聊天刷屏。
- **思考模式**：`THINKING`（环境变量优先）或 `bot.json` 的 `thinking` 映射 pi-durable 的 `AgentState.thinkingLevel`；默认 `off`。自我修复进程也默认 off，需要时 `SELF_THINKING=low/high` 临时开（写代码可能更好，但游戏反应会慢）。`.env` 启动时自动读（不覆盖已存在的环境变量），key 不进仓库。
- **人设预留**：`personaFile` 有内容就追加到系统提示词末尾（`## 人设`）。现在不用，将来接 ST 角色卡直接填这个字段。
- **模板与测试**：`examples/bots/alice/bot.json` 可直接复制；`tests/config.test.ts` 覆盖供应商加载、缺文件/缺工厂/id 不符报错、Bot 目录解析、提示词与人设优先级、无配置回退。`CONFIG_ROOT` 让自我修复 worktree 从主仓库读配置/人设（会话与日志仍写在 worktree）。

### 0.11 实机测试记录（2026-11-08 16:11–16:25）

- 环境：`localhost:10000`，self 模式，`deepseek-flash` + 思考 `off`，新会话（旧 session 备份后重开）。
- **视觉修复生效**：启动日志 `[vision] 相机就绪`，`/status` 里 `vision: "on"`、`screenshot` 非 null；本次 67 张截图，抽查一张是正常世界画面（草地/水/树），不是黑屏。
- **没有再崩、没有回滚**：supervisor.log 只有启动记录，没有 rollback。
- **模型上下文里 0 条「战斗接管」、0 条「身体正忙」**；trace 里的 `busy model ... 被拒` 只是排队前的内部记录，tool result 不是 busy。
- 代价：224 秒 66 次 provider 请求、约 83 万 tokens（模型自己动作密集；无 busy 唤醒膨胀）。
- 测试中发现并修掉的三件事：
  1. prismarine-viewer 1.16.4+ 实体纹理缺失，僵尸一出现就抛未处理 rejection 杀掉进程（self 还因此误回滚一次）→ 已把 1.16.4 实体贴图放进 `assets/prismarine-viewer/textures/1.16.4`，启动时自动补到 viewer；实体渲染恢复，僵尸/玩家/动物都进截图。
  2. KillAura 的 `attack` 里 `pathfinder.goto` 可能卡住，循环条件兜不住（真机占身体 113 秒）→ 加 35 秒硬 abort。
  3. 模型动作与身体占用重叠时直接回 busy（不排队），同动作幂等 accepted；这是 2026-11-08 晚按旧项目"两个标志位 + 立即 accepted"重新对齐的结果。
- 未覆盖：这次运行附近没有动物/怪，KillAura 实机战斗未被触发（静默 engage 由单测与干净会话确认）。
- **工具调用播报实测（2026-11-08 下午）**：另起一个观察者 bot 在游戏聊天里收到 29 条 `[tool] ...`（inventory / craft / stats / goTo / collectBlock / Say 等），确认 `toolChat` 生效。
- **玩家聊天收不到（2026-11-08 修复）**：`wireBody` 的 `chat` 事件本身正常，问题在 intake——`requestFinished` 只挂在 `afterRun`，而工具连招可以把一个 run 拖很久，玩家聊天（L3）于是一直整流、永远看不到。按旧项目改成**布尔 `requestInFlight`**：`beforeRequest` 置 true，`afterResponse` 置 false 并立刻 flush；验证：另一个 bot 发话，上下文出现 `[user] 玩家 MessageTest 对你说：...`，模型立刻用 `Say` 回复。
- **descriptions / stats(type)（2026-11-08 晚）**：所有工具（含 self 的 read/write/edit/shell/Restart）补上必填 `descriptions`；空字符串会被 Runner 拒绝。`stats(type)` 恢复按段查询。
- **动作契约统一（2026-11-08 晚）**：所有占身体的工具一律**立刻 accepted**，完成/失败/中断以 L3 Tool 事件回来；同动作幂等 accepted、别的动作 busy、不排队。**accepted 回执带 `ToolControl.terminate`：本轮 run 到此结束，框架不再向模型发下一次请求**（否则模型被迫在一个信息为零的回合里轮询/重发）；完成事件再叫醒它。实机验证 `goTo/craft/mineBlock/placeBlock/smelt` 的完成事件都进了上下文（如 `placeBlock 完成：在 (331,71,280) 放了 furnace（回读 furnace）`）。
- **保留工具内部能力（2026-11-08 晚）**：`mineBlock` 恢复自动换收获工具、`force`、脚下方块保护、距离校验、掉落物拾取；`collectBlock` 改为按掉落物计数、6 分钟预算、检查点；`placeBlock` 加支撑面搜索与回读；`attack` 恢复 `target/type`、90 秒预算、掉落拾取；`inventory` 恢复护甲/副手装备、部分丢弃；`Say` 恢复 255 字符/空话校验；`craft/smelt` 加实际进包核对与熔炉族支持。

### 0.12 持久建筑子模型与主模型审稿（2026-11-28）

- 每个建筑子模型有稳定 `sessionId`，会话元数据与对话分别落在 `build/sessions/<id>/meta.json` 和 `conversation.db`。
- 子模型每次运行打开 SQLite，交付后关闭；`SendToSubagent` 按 ID 重开同一数据库，继续原对话。
- 交付仍是显式 `finish` 工具：重新编译、SELFCHECK 通过后才结束；成功交付 revision +1。
- 主模型新增 `ReviewBuild` / `SendToSubagent` / `AcceptBuild`，完整审稿包包含 SELFCHECK、check、ASCII、六视角 PNG，并支持追加任意 preview 参数。
- 删除旧 `ReworkDesign`；主模型不直接改脚本，不满意只能打回同一会话。
- 进程重启后残留 `running` 会话恢复为 `failed`；重开时先 abort 陈旧任务，避免 SQLite 留下 busy；同一会话禁止并发运行。

---

## 1. 目标 / 非目标

### 目标

- 连进世界、听一句 chat 指令、动、干活、回话。
- `src/` ≤ **8,000 行**；一个人一天读完。
- 工具 **14 个**；全部工具文案 ≤ **1,800 字符**（约 900 tokens）。
- 控制面 ≤ **400 行** + 反射层 ≤ **200 行**，控制面纯函数。
- 任何一次抢占与续做都能在 `trace` 里看见；**打断期间零唤醒**（模型只在动作真的完成时被叫醒一次）。
- 死亡、断线、卡住不崩：能重生、能重连、能 Stop。

### 非目标（v0 明确不做）

- 不追求不死，不追求通关。
- 不做危险动作拦截、权限、授权（理由见 §10）。
- 不做多 bot、Web UI、自进化、任务系统。
- 不做脚本化能力（`enterNether` / `enterEnd` / `makeObsidian` / `exploreFor` / `huntFor` / `mineTunnel` / `travelTo`）。
- 不做大脑/身体双进程（D1）。
- 不写边沿检测器、不轮询（D3）。

---

## 2. 三条分层规则

写进 README 第一段，任何新代码先过这三条。

| 层                            | 可以有策略吗               | 判据                                     | 例子                                 |
| ----------------------------- | -------------------------- | ---------------------------------------- | ------------------------------------ |
| **执行者**（reflex / 长动作） | **可以，必须有**           | 它自己在做一件事，判断是它的本职工作     | 自动战斗打得过才打；挖矿卡住就换目标 |
| **仲裁者**（控制面 + 反射层） | **不可以**                 | 控制面只回答"谁在动"；反射层只回答"谁先" | 抢占、续做、Stop、优先级排序         |
| **工具**                      | **只校验输入，不裁决意图** | 参数合法吗、材料够吗                     | 没有水桶 → 报错；该不该倒水 → 不管   |

旧仓库里被这套规则判死的：`allowDangerousOps` / `disableSafeguards` / `restoreAllSafety` / `departure_guard` / `combatRefusalVerdict`。它们都在替模型回答"该不该"。

---

## 3. 一个控制面

### 3.1 状态（全部字段，没有别的）

```ts
// src/core/control.ts —— 纯函数：无 I/O、无定时器、不 import mineflayer、不出现领域词
export interface ControlState {
  epoch: number; // 唯一计数器：结果过期判定
  body: null | {
    // 身体锁（保留）
    by: 'model' | 'reflex';
    name: string; // 工具名或反射名
    priority: number; // reflex 才有意义；model 恒为 0
    args: unknown;
    startedAt: number;
    interruptible: boolean; // 能不能被更高优先级反射抢走
    policy: 'auto' | 'checkpoint' | 'manual';
    checkpoint?: unknown; // 身体上报的进度，控制面不解包
    yieldToModel?: boolean; // 模型要动手时让位（只有拾取这种填充活动）
  };
  pendingResume: null | {
    // 一个字段，不是一套机制
    tool: string;
    args: unknown;
    checkpoint?: unknown; // 只有 checkpoint 策略才带
    policy: 'auto' | 'checkpoint' | 'manual';
  };
}
```

**请求标志不在控制面里**（审查后修正）：它只有 intake 一份，由 generation hooks 驱动。控制面若再存一份，就是同一事实的两个副本。

### 3.2 不变量

1. **一个问题只有一个答案**：谁在动身体 = `body`；结果过期 = `epoch`；请求在不在飞 = intake 里的唯一标志。
2. **其余全部推导，不许平行维护**：有没有反射在跑 = `body?.by === 'reflex'`；作废原因 = 转移那一刻写进轨迹；续做策略 = 工具声明上的数据。
3. **同一时刻只有一个 owner**：`body` 非空时，别人要么排队，要么按 `priority` 抢占。
4. **抢占基本单向**：reflex 可抢占 model；reflex 之间按 `priority` 抢占。**唯一的例外是 `yieldToModel`**：标了它的反射（拾取）在模型要动手时让位——它不是保命的，只是模型思考时用身体干点活；没有等着续做的模型动作时才让（否则那个动作永远等不到续做）。
5. **控制面里不出现"该不该"**：任何拒绝都只能是因为「忙 / 已过期 / 不可续做 / 优先级不够」，不能因为「危险」。

### 3.3 转移表

| 输入                              | 前置                                                                  | 新状态                                                              | effects                          |
| --------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------- |
| `claim-model(tool, args, policy)` | `body == null`                                                        | `body=model{prio:0, policy}`                                        | —                                |
| `claim-model(...)`                | `body.by='reflex'` 且该反射 `yieldToModel` 且 `pendingResume == null` | `body=model`                                                        | `cancel-reflex`                  |
| `claim-model(...)`                | 其它 `body != null`                                                   | 不变                                                                | 拒绝（不排队、不顶替）           |
| `claim-reflex(name, prio)`        | `body == null`                                                        | `body=reflex{prio}`                                                 | —                                |
| `claim-reflex(...)`               | `body.by='model'`                                                     | `body=reflex`；非 manual 时 `pendingResume={tool,args,checkpoint?}` | `cancel-action`                  |
| `claim-reflex(...)`               | `body.by='reflex'` 且 `prio > body.priority` 且旧反射可中断           | `body=reflex`，旧反射**不续做**                                     | `cancel-action`                  |
| `claim-reflex(...)`               | 抢不动                                                                | 不变                                                                | 拒绝（Runner 随后忽略该反射）    |
| `checkpoint(value)`               | `body.by='model'`                                                     | `body.checkpoint=value`                                             | —                                |
| `reflex-done(name)`               | 名字匹配                                                              | 有 `pendingResume` → `body=model` 并续做；否则 `body=null`          | `resume`（带 checkpoint 时）或 — |

| `action-done(epoch)` | `epoch` 匹配 | `body=null` | — |
| `action-done(epoch)` | `epoch` 不匹配 | 不变 | 拒绝（过期结果丢弃） |
| `stop()` | 任意 | `body=null`，`pendingResume=null`，`epoch++`（Runner 先 abort → 等 settle → 跑清理钩子，最后才 reduce 这一行） | `cancel-action`、`resolve-tool('已 Stop')` |

### 3.4 续做挂在执行上下文上（不挂在控制面里）

```ts
// src/shared/body.ts
export interface ActionContext {
  readonly signal: AbortSignal; // 取消的唯一通道
  readonly resume: unknown; // 上次被打断时存的检查点（第一次是 undefined）
  checkpoint(value: unknown): void; // 执行中上报进度
}
```

工具在声明上只说策略（`resume: 'auto' | 'checkpoint' | 'manual'`），身体在执行中通过 `checkpoint()` 上报进度，控制面存那个不透明值，续做时原样送回 `resume`。领域知识（"已经收了几个"）留在原语里——旧仓库把它堆在 `action_runner` + `resume.ts` + `DEPTH_RESUME_SPECS` 三处，这是它变成黑盒的一半原因。

### 3.5 续做对模型透明

- **短动作**（同步）：可以在 `await` 里被抢占并续做，模型完全无感，只看到一个结果。
- **长动作**（异步）：模型先拿到 `accepted`；续做在后台完成；模型在动作**真的完成**时被叫醒一次（L3 完成事件），看到完整结果 + 一行"中途被 combat 打断 2 次，共 14 秒"。

**打断期间零唤醒。** 模型被叫醒的时机只有两个：有人发了 L3/L4（反射持身体期间先排队），或它自己发起的动作完成了。

### 3.6 可读性

`describe(state)` 返回一行人类可读：

```
body=reflex combat(prio 30, 7.4s) | resume=collectBlock{iron_ore, want 8 got 3} | request=#38 inFlight | epoch=12
```

挂到 `/status`（CLI 或日志都行）。**看不出来就是 bug。**

### 3.7 有序停机（Stop）

Stop 不是"立即杀死动作"，是**有序停机**：

1. 反射占着身体 → 先 abort 并等它真的收手（可续做的模型动作会被 `reflex-done` 续起来）；
2. abort 当前动作，等它的执行 promise settle（有界 2 秒）——它的 `finally` 会关窗口、停寻路；
3. **身体锁还在这条动作身上**，调它的清理钩子 `Body.stop(name, ctx, checkpoint)`（独立 5 秒超时）：`furnace` 会回到炉边，把产物 / 原料 / 燃料都收回背包，返回"熔炉已清空（取回 …）"；
4. 最后才 `reduce(stop)` 放锁，回执 = `已停止 furnace；熔炉已清空（取回 …）`。

纪律：

- **预写日志**：动作在动外部状态之前先 `checkpoint()`（`furnace` 记炉子坐标 + 投料计划）。清理和续做都只靠这个值，不靠闭包。
- **抢占 ≠ 停机**：反射抢占只 abort + 存检查点，**不跑清理**（战斗等不起）；回来按检查点续做，续做时**看现场再决定**，不重放（炉子可能已经烧完，或者区块卸载把火停了）。
- **清理必须如实**：超时/失败写"没清完 / 已取回什么"，不许把没清完说成停好了。清理期间不放反射进来（`Runner.stopping`），身体不被两只手抢。
- 只有"会把东西留在外部世界"的动作需要 `stop` 钩子。`put/take` 是故意的存取，不写 `smelt` 检查点，Stop 不会去清它们；`put` 被自动续做时不重放，只回一句"不确定放进去几份，先用 read 看一眼"。

---

## 4. 一条轨迹

- 每条转移产出一行 `TraceNote`：`{ t, transition, from, to, detail }`
- 落两处：内存保留全部轨迹 + `bots/<name>/trace.jsonl`
- `npm run cli -- trace --last 5m` 回放

README 里放这个样例：

```
+0.0s   claim    model collectBlock{iron_ore, want 8}
+2.4s   preempt  reflex combat prio 30 ← model
        stash    collectBlock checkpoint{got:3}
+9.8s   release  reflex combat (2 kills, 7.4s) → resume collectBlock{got:3}
+61.2s  done     model collectBlock ok (8/8, interrupted×1)
```

**验收判据：能一眼讲清"刚才这 61 秒发生了什么"，不需要读代码。**

---

## 5. 事件

- **保留**：`shared/events.ts` 的 L1–L5 词表与 `KIND`；EventIntake（双队列、整流、abort 前撤批、泵）。
- **删除**：`emergencyLocked` / `outstandingReflexes` / `beginEmergency` / `endEmergency`。锁就是 `body.by === 'reflex'`，由控制面推导。
- **事件是数据**：一个事件类型 = 一个 handler，互不知道对方存在。挂 100 个也不会乱；乱的是机制，不是事件。
- **事件来源只允许两类**：mineflayer 原生回调（chat / health / death / inventory / spawn / kick / 实体出现并节流 1s）；工具与反射的结果。**不写边沿检测器、不轮询、不靠定时器制造事件。**

### 5.1 投递矩阵（L1–L5）

**等级只决定"叫模型多用力"，不决定谁处理，也不决定要不要唤醒。**

| 等级        | 写上下文           | 唤醒模型                                | 打断请求 | 打断动作 | 交给谁                                               |
| ----------- | ------------------ | --------------------------------------- | -------- | -------- | ---------------------------------------------------- |
| 1           | —                  | —                                       | —        | —        | 保留空位，非法                                       |
| 2 STATE     | `write`            | 否                                      | 否       | 否       | 默认给模型（下次自然请求看到）；注册了反射则给反射层 |
| 3 WAKE      | `write` + `submit` | **是**（空闲立刻 / 忙则整流到本轮结束） | 否       | 否       | 同上                                                 |
| 4 PREEMPT   | `write` + `submit` | **是**（中断后重开）                    | 是 *     | 否       | 同上                                                 |
| 5 EMERGENCY | `write`            | **否**                                  | 是 *     | **是**   | **反射层**                                           |

\* **L4/L5 平时 abort，反射持身体期间例外：** L3/L4 先排队，等反射结束再交付；否则玩家一句话就能叫醒模型终止落地水这类安全反射。

旧实现的错误：L5 分支多了一次 `flush(deps, true)`，于是每一次自动战斗都 abort 请求并重新叫醒模型——和"L5 不重新叫醒"的定义相反，也是"模型被烦死"的来源。正确行为：`abortAndWithdraw()` 之后**只写记录**，不 `submit`。

### 5.2 反射层是独立的一层

L5 的接收者，也是唯一允许抢占身体的"不请自来者"。它有自己的优先级调度，**不归事件系统管，也不归控制面管**。

| 优先级 | 反射                                         | 说明                                                                     |
| ------ | -------------------------------------------- | ------------------------------------------------------------------------ |
| 100    | `landing_water`                              | 落地水/摔落保命。最高，声明为不可被打断                                  |
| 90     | `lava` / `drowning` / `void` / `suffocation` | 致命介质                                                                 |
| 80     | `creeper` / `tnt`                            | 爆炸是二值事件，不适用战力模型                                           |
| 60     | `respawn_escape`                             | 重生后先离开原地                                                         |
| 50     | `escape`                                     | 受伤逃跑                                                                 |
| 30     | `combat`                                     | 自动战斗：见啥打啥，按目标战力从高到低；有怪先按战力判打/跑              |
| 10     | `eat` / `pickup`                             | 补给与自动拾取：进食由扫描触发；拾取空闲时自动捡 8 格内掉落物（静默 L5） |

规则：

- 反射层收到 L5 后**自己排序**：`priority` 高的先跑；高优先级可抢低优先级，被抢的反射**不续做**（触发条件还在就下次重触发）。
- 同优先级抢不动：直接忽略（触发条件还在就下次重触发，不排队）。
- 每个反射声明 `interruptible`；不可中断的（落地水）别人抢不走；抢走的动作是 abort 它的执行信号，不是等它自己结束。
- 反射**不唤醒模型**，只写 L2 记录。
- **`yieldToModel`（只有拾取开）**：它是"填充活动"——模型思考时用身体干活，模型一发动作就立刻让位（`cancel-reflex`）。这让它不再制造"模型动作撞锁"，代价是它经常被打断，但拾取本来就是 best-effort。战斗/进食**不许**开：被一个 `goTo` 踩掉是安全问题。
- 反射结束（`reflex-done`）→ 有 `pendingResume` 就从检查点续上模型的动作。**信号被 abort 的反射根本不会再发 `reflex-done`**（被抢/让位/Stop/断线后身体早就不属于它了）——这条同时消掉了反射互抢时的"没有在跑"噪音。
- 反射层**不做价值判断**：它只决定"谁先跑"，不决定"该不该"。`combat` 要不要打是 `combat` 自己的判断，不是反射层的。
- **反射 vs 长动作工具**：反射是"不请自来"的（打架、掉水里），工具是"模型要求的"（挖矿、赶路）。两者都能长、都能被打断、都能续，但只有反射进反射层。

```ts
// src/core/reflex.ts  —— 约 200 行，纯调度
interface Reflex {
  name: string;
  priority: number;
  interruptible: boolean;
  types: readonly string[]; // 匹配的事件类型
  run(ctx: ReflexContext): Promise<void>; // ctx.cancel 是 AbortSignal
}
class ReflexLayer {
  offer(event: LogEvent): void; // 事件进来 → 排序 → 抢身体 → 跑
  current(): Reflex | null;
  cancel(): void; // Stop / 被更高优先级抢占
}
```

### 5.3 长动作

`collectBlock` / `goTo` / `mineBlock` / `craft` / `furnace` / `attack` 这类工具**全部是长动作**，不是模型的一串短调用：

- `execute` 立刻返回 `accepted`（带 call id），并带 `terminate` **结束本轮**；真实结果稍后以 L3 Tool 事件回来。
- 内部自带控制回路（找目标 → 走 → 挖 → 捡 → 重复），但**不做价值判断**。
- 可被抢占：控制面 `preempt` → abort → 检查点进 `pendingResume` → 反射跑完 → 后台续做（**不清理现场**）。
- **Stop 是有序停机**：abort → 等动作 settle → 跑动作的清理钩子（`furnace` 把三个槽收回背包）→ 才放锁；回执带清理结果，模型可以直接回复玩家。
- 续做策略：只有白名单里的 `auto`（goTo）/`checkpoint`（collectBlock）会续；有副作用的动作默认 `manual`，被打断后只报一条"未续做"。
- 单次执行硬上限 8 分钟；工具回执完整返回，不做字符截断。

v0 的事件清单（只增不改）：

| 事件                  | 等级           | 来源                                                                           |
| --------------------- | -------------- | ------------------------------------------------------------------------------ |
| `player.chat`         | L3             | `bot.on('chat')` / `bot.on('whisper')`：玩家话统一 L3，服务器回执丢弃          |
| `chat.system`         | L2             | `bot.on('message')` 的 system 位：服务端公屏文本原样注入，不唤醒；死因也在其中 |
| `self.health`         | L2             | `bot.on('health')`                                                             |
| `self.death`          | L4             | `bot.on('death')`                                                              |
| `self.respawn`        | L2             | `bot.on('spawn')`                                                              |
| `system.kicked`       | L4             | `bot.on('kicked')`                                                             |
| `system.error`        | L4             | `bot.on('error')`：不接会杀进程                                                |
| `system.disconnected` | L4             | `bot.on('end')`，随后自动重连                                                  |
| `system.reconnected`  | L3             | 重连成功：叫醒模型一次，免得它一直等                                           |
| `reflex.engage`       | **L5（静默）** | 战斗评估判定打得过、交给 KillAura；只触发反射，不写进模型上下文                |
| `danger.nearby`       | **L3**         | 打不过：提醒模型，身体不动、不抢不打断                                         |
| `reflex.eat`          | **L5**         | 低血且背包里真有吃的                                                           |
| `tool.done`           | L3             | 异步动作完成（模型被叫醒的唯一正常来源）                                       |

没有 `reflex.done`：反射的完成不走事件，由 Runner 直接调控制面 `reflex-done`。
没有 `hostile.nearby` / `inventory.changed`：扫描与背包变化不制造事件。

---

## 6. 工具集

**原则：工具是动作，不是决策。** 模型决定做什么，工具负责把它做成——中间的控制回路（找目标、寻路、挖、捡、重试）是工具的，不是模型的。

| #   | 工具           | 模式  | 参数                            | 说明上限 | 背后                                                                                                      |
| --- | -------------- | ----- | ------------------------------- | -------- | --------------------------------------------------------------------------------------------------------- |
| 1   | `goTo`         | async | `x,y,z`                         | 60       | 最大自由度寻路：可挖/垫柱，24 格分段推进，最长 240 秒；`maxDropDown=3` + 掉血即停，保证不摔死             |
| 2   | `mineBlock`    | async | `x,y,z,force?`                  | 80       | 破一格（自动换收获工具、落脚点保护、掉落拾取）                                                            |
| 3   | `collectBlock` | async | `type,count?,radius?,scope?`    | 120      | **矿透扫描 + 寻路 + 挖 + 捡**；`radius` 默认 32、范围 8–128；`scope: loaded` 扫全部已加载区块（见 §6.1）  |
| 4   | `placeBlock`   | async | `type,x,y,z`                    | 60       | 放一格（支撑面搜索 + 回读）                                                                               |
| 5   | `useBlock`     | async | `x,y,z`                         | 80       | 右键一个方块（开箱/门/熔炉/工作台…）                                                                      |
| 6   | `craft`        | async | `item,count?`                   | 60       | 配方合成（自动找/放工作台）                                                                               |
| 7   | `furnace`      | async | `op,slot?,items?,fuel?,coords?` | 100      | 熔炉三槽**按名字**读写：read 看三槽 / put 写 input·fuel / take 取 slot（默认 output）/ smelt 自动烧一整轮 |
| 8   | `attack`       | async | `entityId?,target?,type?`       | 60       | 按 id/名字/类型选目标，攻击到死或跑掉（90 秒预算）                                                        |
| 9   | `inventory`    | async | `op,slot?,count?`               | 80       | equip（主手/护甲/副手）/ consume / discard（部分数量）                                                    |
| 10  | `placeHere`    | async | `type`                          | 60       | 在脚下放方块（身体所在格，服务器可能拒绝；回执回读）                                                      |
| 11  | `container`    | async | `op,items?,type?,coords?`       | 100      | 存储容器：inspect / loot / take / put（熔炉归 `furnace`，container 拒绝熔炉并指路）                       |
| 12  | `Stop`         | sync  | —                               | 30       | 有序停机：打断动作 → 等它收手 → 跑清理钩子（如清空熔炉）→ 才放锁；回执带收拾结果                          |
| 13  | `UpdateGoal`   | sync  | `goal`                          | 60       | 单一目标（会进 tail）                                                                                     |

**没有 `stats`**：世界快照每轮自动附在请求末尾，再给一个"手动再查一次"的工具只会诱导模型轮询
（真机 3.3 小时里被调 380 次、占全部工具调用的 21%，内容 100% 是尾巴已经给过的）。

合计约 1,300–1,600 字符 ≈ 650–800 tokens（旧仓库是 13,800 tokens）。

规则：

- **每个工具都有必填参数 `descriptions`**：模型用一句话解释这一次调用是为了干什么；Runner 拒绝空字符串，工具聊天/日志里能直接看到。
- 描述写在 `src/prompts.ts` 的 `TOOL_TEXT`，结构写在 `catalog.ts`，**只有一份真源**。
- 工具名沿用旧仓库（模型已经学会，少重学一遍）。
- **动作契约统一**：所有 `action=true` 的工具一律 `accepted` + L3 完成事件；本地工具（`Stop/UpdateGoal`）不进身体队列；`Stop` 内部会等清理完成（本地工具允许返回 Promise）。`mode` 字段只是历史结构，Runner 不再走同步动作路径。
- 转向、寻路、自动吃由**身体**负责，不是工具。
- 回执规则：只报事实；不装成功、不编数字、读不到说读不到、以背包实测为准。
- **不拦截**：工具只有两种结果——成功，或失败于物理/前置条件。不存在"被政策拒绝"。

### 6.1 `collectBlock`（唯一需要展开说的工具）

- **自己的循环**：扫描最近目标 → 步行靠近（30 秒/个）→ 自动换收获工具 → `dig`（默认 120 秒）→ 捡近处掉落物 → 按背包真实掉落计数并写检查点。
- **扫描范围由模型控制**：`collectBlock.radius` 默认 32、夹在 8–128；`scope: loaded` 时遍历 `world.getColumns()` 的所有已加载区块（按列距离由近到远，用 section palette 预检跳过不可能命中的段），不受半径限制。两种模式都只扫已加载区块，不会为找树加载远处区块。
- **不用 `mineflayer-collectblock` 的 `collect()`**：真机上它对石头目标会把 pathfinder 拖成内存炸弹（实测 1GB/20 秒进程 OOM）。插件仍加载（它顺带加载 `mineflayer-tool`），但采集路径不交给它。
- **停止条件**：count 达成 / 附近没目标 / 6 分钟预算到 / 被反射抢占 / Stop。
- **抢占与 Stop**：`pathfinder.stop()` + `stopDigging()`；`collectBlock.cancelTask()` 兜底。
- **续做**：`checkpoint = { got }`，续做时只补 `want - got`；计数按掉落物（`iron_ore → raw_iron`），不是“方块消失”。
- **完成事件**：L3 Tool 事件，文本带“掉了哪些、本次新增多少、累计多少、捡了几处”。
- **掉落**：每挖完一个走一小段捡近处掉落；仍不接受“挖掉了但没进背包”当成功。

---

## 7. 架构

```
src/
  core/                  # 通用内核：不 import mineflayer、不出现领域词（机器可查）
    events.ts            #   L1–L5 词表 + 事件类型
    intake.ts            #   EventIntake（双队列/整流/abort 前撤批；请求标志唯一处）
    control.ts           #   控制面：状态 + 转移表（纯函数）
    reflex.ts            #   反射层：类型匹配 + 优先级排序
    trace.ts             #   轨迹（全量保留；TRACE=1 时逐条输出）
  shared/                # 契约层（叶子，不依赖 core/agent/body）
    body.ts              #   Body / ActionContext（signal + resume + checkpoint）
    tools.ts             #   ToolDeclaration / ResumePolicy / 参数校验
    live_state.ts        #   LiveState 类型 + 渲染器（上游原样）
  agent/                 # 装配
    runtime.ts           #   pi-durable 会话（provider / section / 尾巴 hook / env）
    loop.ts              #   系统提示 section、每轮尾巴 hook、工具注册
    runner.ts            #   装配线：工具↔控制面↔身体，事件↔反射↔投递
    bridge.ts            #   IntakeDeps ↔ 会话
    bot.ts               #   一个 bot 的完整接线
    goal.ts              #   目标文档（defineDoc，重启不丢）
    log.ts               #   结构化日志 + 请求快照 + provider/压缩 hooks + 内存采样
    self.ts              #   自我修复：4 个编码工具 + Restart + Node environment
    admin.ts             #   本机 HTTP 管理口：status / logs / message / stop
    config.ts            #   供应商文件 / Bot 目录配置加载
  prompts.ts             # 所有提示词与工具说明（改行为只改这里）
providers/               # 一个供应商一个 JSON（deepseek.json 自带）
examples/bots/           # Bot 配置模板
  body/                  # Minecraft（唯一允许 import mineflayer 的地方）
    index.ts             #   连接 / 重连 / 事件翻译 / 快照 / 分发
    catalog.ts           #   13 个工具的结构（文案在 prompts.ts）
    primitives.ts        #   10 个原语（带 signal / checkpoint）
    live_state.ts        #   每轮快照采样（上游原样）
    vision/              #   截图管线：camera / vision_interpreter / 实体资产
    ores.ts              #   矿石别名 + 最近目标方块
    crafting.ts          #   工作台查找/放置、容器窗口关闭
    combat.ts            #   战力评估 + KillAura 目标扫描（纯函数）
    food.ts / reflexes.ts#   食物表 / 反射表
scripts/self/            # 自我修复的宿主侧：supervisor / 采纳
tests/
```

**单进程**：`main.ts` 起 agent，body 作为模块加载。工具分发接口先留着，以后想拆双进程是机械操作（D1）。

### 代码规模（只记录，不设门禁）

行数不是质量指标：同一功能可以写得又臭又长，也可以为了压行数而写得难读。这里只留一个事实：

- `src` 约 3,166 行（`core` 550 / `shared` 97 / `agent` 1,000+ / `body` 1,100 左右）
- `scripts` 约 441 行；`tests` 约 1,972 行

加机制是否值得，看 §10 的四个条件，不看行数。

---

## 8. 搬什么

### 原样搬（旧仓库 → 新仓库）

| 新                   | 旧                                                   | 行数          | 处理                                             |
| -------------------- | ---------------------------------------------------- | ------------- | ------------------------------------------------ |
| `core/events.ts`     | `src/shared/events.ts`                               | 65            | 原样                                             |
| `core/events` 渲染   | `src/shared/event_stream.ts`                         | 107           | 原样                                             |
| `core/intake.ts`     | `src/brain/runtime/events.ts`                        | 406           | 删 lock / reflex 计数（约 −60），L5 分支不 flush |
| `core/loop.ts`       | `src/brain/runtime/loop.ts`                          | 143           | 删 `Say`、删对 `prompts.ts` 的依赖               |
| `shared/tools.ts`    | `src/shared/tools.ts`                                | 80            | 加续做策略 / `mode`，删领域字段                  |
| 工具注册             | `src/brain/tools/{catalog,tool_schema,tools}.ts`     | ~330          | 原样                                             |
| `agent/provider.ts`  | `src/brain/runtime/provider.ts`                      | 411           | 原样                                             |
| `agent/session.ts`   | `runtime/session.ts` + `compaction.ts`               | 229           | 精简到 ~150                                      |
| `body/live_state.ts` | `src/body/live_state.ts`                             | 639           | 原样搬（+ shared/live_state 608 + vision 2,300） |
| `body/primitives/`   | `src/body/library/skills.ts` + `commands/actions.ts` | 7,752 + 1,000 | **只摘原语**（见下）                             |

### 摘录（从旧仓库摘原语 + helper，约 2,000 行）

`goToPosition`、`goToGoalDetailed`、`moveBy`、`collectBlock`（旧名 collectBlocks）、`placeBlock`、`placeHere`、`useToolOn`、`openBlockUi`、`equipItem`、`consumeItem`、`discardItem`、`craftItem`、`attackEntity`、`snapshot`。

（函数名以旧仓库导出为准；每个原语连同它自己调的 helper 一起摘，别在摘的时候重构。）

### 新依赖

`mineflayer-collectblock@1.6.0`（旧仓库已有）+ 它的 `mineflayer-pathfinder` / `mineflayer-tool`。`collectBlock` 的"寻路 + 选工具 + 挖 + 捡"不用自己写。

### 不搬（整层不要）

- `src/body/safety/**`（22 文件 4,453 行）——拦截、保命、反射、授权
- 3 个安全工具 + 其回执文案（约 1,000 字符提示词）
- `src/shared/resume.ts`（129 行）——换成 `ResumeSpec` 数据
- `src/brain/action_runner.ts` 的续做/进度折算/截断部分（约 530 行）；只留认领-完成-超时
- `src/brain/runtime/stall_guard.ts`（304 行，v2 再考虑）
- `src/brain/mindserver/**`（847 行 + 1,132 行 UI）
- `tasks/**`、`feedback`、`plan`、`evolution*`、`cli_jobs`、`remote_body`、`process/**`
- `src/body/edges.ts`（1,117 行，边沿检测）
- `src/body/commands/interact.ts` 的 10 条命令（只留数据驱动的一条 `useBlock`）
- `src/body/library/{progression,endgame,endgame_routine,nether_portal,throwing,survival,make_obsidian,craft_shortfall,armor_guard,...}`
- `main.ts` 的多 profile / MindServer / 任务文件 / 自进化入口

### 抄测试（当契约，别重写）

`tests/runtime_events.test.ts`、`tests/runtime_steer_vs_followup.test.ts`、`tests/runtime_inbox_semantics.test.ts`、`tests/scheduler.test.ts`、`tests/prompt_contract.test.ts`、`tests/isolation.test.ts`。

**别抄**那 2.4 万行 Minecraft 语义测试——那是给 61 个工具写的。

---

## 9. 门禁（第一天就加）

`tests/budget.test.ts`，写法照旧仓库 `isolation.test.ts`：

1. 工具数 == 13（游戏工具；自我进化模式另挂 4 个编码工具 + Restart，不算在游戏工具面里，另有断言固定这 5 个且不重名）
2. 全部工具文案字符 ≤ 1,500
3. `src/core/**` 不出现领域词（`minecraft` / `mineflayer` / `mc.` / 具体方块名）
4. `src/core/**` 只能 import `src/core/**` 和 `node:*`
5. 控制面顶层字段 ≤ 3（`epoch` / `body` / `pendingResume`）
6. 反射优先级表里不许出现重复的 `priority`
7. 工具说明必须来自 `src/prompts.ts`（catalog 与 prompts 不一致就红）

**不设行数门禁**：行数是面子工程，守不住质量，只会逼人把代码压得难读。门禁只留"结构上能红"的东西：工具面、文案预算、控制面字段、反射优先级、提示词来源。

门禁不是形式：旧仓库 10 天里工具从 34 涨到 70。**"极简"当口号守不住，当红绿测试才守得住。**

---

## 10. 允许加机制的四个条件

### 归因三问（先回答，再写代码）

一次"bot 干了蠢事"，归因只可能是三类：

1. **模型被要求的吗？** 看 transcript / init message / 上一轮 chat。
2. **环境造成的吗？** 测试脚本、其他玩家、服务端、区块没加载。
3. **机制造成的吗？** 反射、锁、授权、回执、超时。

只有第 3 类值得改机制。第 2 类改环境；第 1 类先改提示词或回执——**把后果写给它看，不要替它踩刹车**。

**一次观察不算证据。** 事故库要标来源：生产 / 测试 / 压力脚本。测试场景里的观察不构成立项理由（保命层就是这么长出来的）。

### 四条停手线（命中任一条 → 停）

1. 规则开始长例外（`revoke` / `restore` / `authorized` / `targetFightsBack === false` / `LIFE_SAVING_REFLEXES`）
2. 需要第二条规则来约束第一条
3. 需要"授权—撤销—恢复"三件套
4. 拒绝理由要防模型撒谎，或只有翻真机日志才懂为什么被拒

### 四个条件（全部满足才许加）

1. **干净归因**：一次可复核的事故，transcript 里模型没被要求、没有机制干扰。
2. **一条转移**：能表达成控制面转移表的一行，或反射表的一行；不许新增状态字段（除非同时删一个）。
3. **可观测**：它在 `trace` 里有名字，在 `describe(state)` 里有一眼能读的状态。
4. **删除对价**：加机制必须删掉同等体量的东西，或写清为什么不能。

反面教材（旧仓库，花了约 1,000 行 + 1,300 行测试换来的）：

```
怕模型乱倒水 → allowDangerousOps
  → 保命反射跟"已授权的水下作业"抢身体 → 加"受控作业豁免"
  → 模型想在水下干活得能关保命 → disableSafeguards
  → 真机：3.87 血时关了保命继续打 → 加"正在保命时拒关"
  → 拒了但有时确实该关 → 加授权码 attack_at_low_health
  → 两个权限系统 + 豁免票，经常漏撤 → 加 restoreAllSafety
  → 提示词得教模型走这套流程（991 字符）
```

---

## 11. 验收

1. `npm start` 连进本地世界，机器人生存。
2. 玩家 chat「去砍三棵树」→ 模型调 `collectBlock`，最后用正文汇报（正文自动进公聊）。
3. 13 个工具各跑通一次（假身体单测，不连 MC）。
4. **`collectBlock` 挖 32 格外的铁**：一次调用完成 ≥4 个；中途被战斗打断 ≥1 次；模型只多收到 1 条完成事件（+ 可选的 L2 进度），**不多付一轮请求**。
5. **L5 不唤醒**：注入一条 L5 事件 → 模型请求次数不增加，事件必须出现在下一次请求的上下文里。
6. **反射优先级**：同时触发 `landing_water` 与 `combat` → `landing_water` 先跑；战斗在它之后才开始。
7. 死亡后自动重生，继续响应 chat；断线能重连。
8. 重启后会话历史还在（pi-durable）。
9. `control.test.ts` 覆盖转移表全部行；"抢占 → 续做 → 原动作完成"和"Stop → 在途回执作废"必须各有一条用例。
10. `budget.test.ts` 全绿；`trace` 能完整回放一次"抢占 + 续做"。

---

## 12. 分期

| 阶段     | 内容                                                                                       | 完成标志                                     |
| -------- | ------------------------------------------------------------------------------------------ | -------------------------------------------- |
| **v0-a** | `core/`（events / intake / handlers / control / reflex / trace / loop）+ 假身体 + 契约测试 | 不接 MC 也能跑通事件投递、抢占、续做、优先级 |
| **v0-b** | 接 mineflayer + `live_state` + 10 个原语 + `collectBlock`                                  | 能连、能动、能挖矿                           |
| **v0-c** | 提示词 + 回执 + 验收 1–3、7–10                                                             | 可玩 baseline                                |
| **v1**   | 反射层接第一条反射：`combat`（战力模型是纯函数）                                           | 验收 4、6                                    |
| **v2**   | 保命（一次一条，带归因）：`landing_water` → 致命介质                                       | 每条都有 trace + 事故记录                    |

**v0-a 是最重要的一步**：控制面与反射层在完全没有 Minecraft 的情况下先跑通，是"机制 / 策略"分层的唯一验证方式。

---

## 13. 已知接受的损失

v0 明写接受，不修：

- 会淹死、会掉岩浆、会摔死（没有保命反射，v2 才有）
- 会被苦力怕炸、被僵尸围死（没有自动战斗，v1 才有）
- 会卡在坑里、树上下不来（没有脱困）
- 会倒水困住自己、会挖穿到岩浆（没有拦截）
- 挖矿会掉进矿洞、会被岩浆烧掉掉落物
- 跳远偶尔会失手摔下去（计划是确定的，执行不是；不预先关，用坠落伤害事件归因）
- `collectBlock` 只走“步行靠近再挖”，不会为了矿石挖穿整面墙；被挡在墙后的矿要模型自己 `goTo` 或 `mineBlock`。
- 干活比旧版慢（原语 + Loop 组合 vs 现成脚本）
- `collectBlock` 只处理已加载区块（32 格内），远处矿要模型先 `goTo`

每一条都是旧仓库用真机事故换来的。**加回来时按"一次一条"加，先过 §10 的四条件。**

---

## 14. 决策记录

| #   | 决定                                                                 | 理由                                                                                                            | 可回退？       |
| --- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------- |
| D1  | 单进程，不拆大脑/身体                                                | 省约 700 行 + 一类 IPC 故障；工具分发接口保留                                                                   | 是，机械操作   |
| D2  | 所有占身体的工具一律 `accepted` + L3 完成事件；只有查询/本地工具同步 | 长动作期间模型空闲（能回 chat）；统一契约比 sync/async 两套完成路径简单                                         | 否             |
| D3  | 事件只来自原生回调 + 工具/反射结果，不写边沿检测器                   | 省 1,117 行 + 节流/滞回/误报一整套                                                                              | 否             |
| D4  | v0 零拦截、零策略                                                    | 立项证据被推翻（测试场景污染）；拦截层穿透 7 个文件                                                             | 是，但要过 §10 |
| D5  | 续做挂在工具声明上，控制面只存不透明检查点                           | 领域知识留在工具里，控制面保持纯函数                                                                            | 否             |
| D6  | 控制面 = 纯状态机 + 轨迹                                             | 这是"黑盒"的唯一解                                                                                              | 否             |
| D7  | 工具名沿用旧仓库                                                     | 模型已学会，提示词可对照                                                                                        | 是             |
| D8  | 搬 6 个契约测试，不搬 Minecraft 语义测试                             | 契约是资产，语义属于被删的工具                                                                                  | 否             |
| D9  | 描述单一真源（声明 → schema + 文案 + TOOLS.md）                      | 旧仓库 5 个工具文案漂移 2.1 倍                                                                                  | 否             |
| D10 | **L5 不唤醒模型**：只中断动作与流式请求、写记录、交反射层            | 旧实现多发一次 `flush(force)`，导致每场战斗 abort 一次请求                                                      | 否             |
| D11 | 反射层独立成层，按 `priority` 调度                                   | 落地水必须高于战斗；排序不该是事件系统的职责                                                                    | 否             |
| D12 | 只有"不请自来"的进反射层；"模型要求的"走长动作工具                   | 两者都能长达分钟级、都能被打断续做，但触发源完全不同                                                            | 否             |
| D13 | `collectBlock` 自己走“扫描 → 步行靠近 → dig → 捡 → 掉落计数”的循环   | 插件 `collect()` 对石头目标会把 pathfinder 拖成内存炸弹（实测 1GB/20 秒 OOM）；自己循环每一步都能超时/取消/续做 | 是             |
| D14 | L4/L5 一律 abort，不判断是否在等工具                                 | `requestInFlight` 只负责整流；打断后用下一条请求继续投递 L3                                                     | 否             |

---

## 15. 待定

- 模型供应商与型号（沿用旧仓库 `providers.json` 的 deepseek 即可）
- 视觉截图：每轮带一张（旧仓库做法）还是只给 `stats`
- `collectBlock` 的 `count` 上限（64？）与时间预算（2 分钟？）
- 反射层的 `eat` / `pickup` 要不要进 v1
- 系统提示词语言（中文 / 英文）
- trace 的保留策略（按天切分 / 按会话大小）
- 最小 CLI（建议：`stats` / `trace` / `stop` 三个子命令）
