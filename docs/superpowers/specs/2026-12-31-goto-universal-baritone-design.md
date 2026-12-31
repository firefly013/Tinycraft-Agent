# goTo 万能可达与 baritone-mf 接入设计

- 日期：2026-12-31
- 状态：待用户审批（brainstorming 产出）
- 关联：用户确认的方向（2026-12-31）：`goTo` 是万能工具，只要目标在生存规则下人类可达（显式安全拒绝除外），Bot 就必须可达；放弃继续修补 `mineflayer-pathfinder`，全量替换为自有的 `~/baritone-mf` 移植；`mineflayer-pvp` / `mineflayer-collectblock` 一并丢弃自写；`baritone-mf` 直接放进 tinycraft-labs，不改 npm 发布；水域规则取 **B（极高代价回避，只有无干路时才可过水）**。

## 1. 意图与核心契约

### 1.1 要解决的问题

当前 `goTo` 是 `mineflayer-pathfinder` 的一次性 A* + 外层补丁：24 格线性分段、只有向下超过 24 格才走专门的直井下潜、连续 4 次停滞就放弃、液体目标守卫、掉血计时器、分段预算、`dig_guard` 清理寻路器遗留挖掘状态；同时 `mineflayer-pvp`、`mineflayer-collectblock`、`retreat_pathfinder` 还绕过或依赖同一个 pathfinder。

结果是 `goTo` 既不满足“只要人类可达就能到达”，也无法连续重规划：12-19 日志中模型在 1×1 竖井里试图回地面，`goTo` 到地表/相邻格反复失败（`Path was stopped before it could be completed`、`分段寻路 60 秒还没到`、原地不动仍差 1.6 格），最后只能由模型一轮一轮手工组合 `placeHere` + `mineBlock` 往上蹭。这正是“补丁套补丁”的来源：没有单一机制对“能不能到达”负责。

### 1.2 硬契约（本设计要落地的用户原话）

> `goTo` 是万能工具：只要那个地方在 Minecraft 生存规则下人类可达（挖掘、放置、垫脚、搭桥、跳跃、游泳/涉水等），且不违反第 4 节的安全拒绝，Bot 就必须可达；模型只需要把目标坐标给 `goTo`，不再需要自己组合 `placeHere`/`mineBlock` 去“走路”。

补充规则：

- 失败必须如实、分类明确：安全拒绝、目标不可达（A* 无路）、调用方超时、被取消/Stop、引擎不可用、掉血中止，不互相冒充。
- 规划与执行必须**持续重规划**：世界变化、执行卡住、路径失效后从当前位置重新决策，而不是把一次搜索结果当成不可更改的判决。
- 所有会移动身体的功能（`goTo`、`collectBlock`、`furnace`、`craft`、`portal`、`fortress`、`place_bot`、`pickup`、`retreat`、hunt 预检、`mlg` 冻结、`RunScript` 里的 `goTo`）走同一个导航引擎与同一套目标语义；不允许再有第二个文件直连寻路库。
- 取消/Stop/死亡/断线/掉血/被反射抢占必须在返回前真正停止移动与输入；`mlg` 这类保命反射要求立即冻结。

### 1.3 验收场景（来自真实日志）

1. 模型在自挖的 1×1 竖井底部（如 12-19 的 `(-2,-1,18)`），直接 `goTo(地面坐标)`，不需要额外 `placeHere`/`mineBlock` 调用，Bot 自己挖头顶/垫脚（或挖台阶）到达地面并回报“到了”。
2. 目标在未加载区块：分段渐进寻路，靠近后区块加载再继续；不把“当前看不到”当不可达。
3. 正在跑 `goTo` 时被掉血/反射抢占/Stop/断线：立即停住，返回后从当前位置重新开始时可继续到达。
4. 目标在液体里：直接拒绝（安全拒绝）；水在去路中间时优先干路，无干路才过河（见 4.3）。
5. 无路可走（被基岩/危险液体/不可破坏结构封死）：如实报不可达，不假装到达、不无限重试。

## 2. 目标 / 非目标 / 反目标

**目标**

- 把 `baritone-mf` 作为 vendored 库放进 tinycraft-labs，成为唯一寻路/移动执行引擎；完全删除 `mineflayer-pathfinder` 及其补丁层。
- 删除 `mineflayer-pvp`、`mineflayer-collectblock` 依赖与装配，自写等价能力（工具选择、近战接近/攻击运动）。
- 在 baritone-mf 上补齐 tinycraft 需要的安全与接口扩展（见第 6 节）：落水高度上限、水域高代价回退、完整液体破坏守卫、只读路线预检 API。
- 新建 Promise 风格的 `Navigator` 适配层（`goto(target, context, opts)` / `stop()` / 预检 / 模式配置），迁移全部调用方并保留各自现有契约（超时文案、失败分类、掉血停手、抢占续做、`RunScript` 挂起恢复、Stop 清理）。
- 同步文档与测试；用单元测试 + 真机 E2E 验证第 1.3 节场景。

**非目标**

- 不把 Baritone 的命令系统/聊天控制/矿工进程/建筑等能力暴露给模型，也不新增模型可见工具（工具面保持现状）。
- 不重写战斗数值、威胁扫描、进食、逃跑选点算法；只替换底层移动/寻路执行。
- 不用 Baritone 的 `MineProcess` 替代现有 `collectBlock`（现有原语保留自己的扫描、液体判定、检查点与回执语义）。
- 不改变反射优先级、事件等级、模型提示词语义（除了 `goTo` 文档描述随新契约更新）。
- 不解决本设计外的待裁决项（公聊防刷屏、压缩阈值、日志体积、Restart 语义等）。

**反目标**

- 与 `mineflayer-pathfinder` 共存或以“回退到 pathfinder”兜底（两者都写输入/物理，必然互相破坏；pvp/collectblock 还会自动重新加载 pathfinder）。
- 用近似规则替代 tinycraft 已有的完整机制（例如用 baritone 自带的相邻格液体检查顶替共享洪水填充判定），或为单个调用方新写一条寻路分支。
- 引入隐藏限额、截断模型可见信息或未经批准的默认超时。

## 3. 调研事实与差异

### 3.1 baritone-mf 现状（2026-12-31 调研）

- `/home/Evernight/baritone-mf`：`typecheck` 通过；单元测试 112 文件 / 1298 项全绿（约 7 秒）；`dist/` 与最新源码同步，包含 ESM/CJS 入口及 3 个 worker（`dist/worker/pathWorker.mjs`、`packerWorker.mjs`、`elytraWorker.mjs`）与共享 chunk。
- 能力：A*（分段/增量超时回拨/拼接）、完整移动集合（traverse、ascend/descend、diagonal、pillar、parkour+parkourPlace、downward、fall、traverse 搭桥、swim）、进程（CustomGoal、GetToBlock、Mine、Follow、Farm、Explore、Builder…）、命令、缓存、未加载区块渐进寻路（`simplifyUnloadedYCoord` 默认 true）。
- 接入注意：
  - 包入口只有命名导出（没有 default export）；README 的默认导入示例有误。
  - `dist/` 被其 `.gitignore` 忽略且无 `prepare`；worker 由主入口用 `import.meta.url`/`__dirname` 定位相邻 `worker/*.mjs` 与共享 chunk，**必须保留完整 `dist/` 相对结构**、不能打单文件 bundle。
  - 依赖 Mineflayer 内置 physics 必须开启（`bot.physics.simulatePlayer` 存在且 `physicsTick` 正常）；仅支持 1.21.4 + mineflayer 4.39.x + Node ≥22。
  - `loadPlugin` 在连接前是排队的；`bot.baritone` 在 `inject_allowed`/`spawn` 后才有；世界/path worker 初始化完成前不能发目标（否则 `No path worker available`）。
  - 不是 Promise API：`setGoalAndPath()` 立即返回；完成/失败通过 `PathEvent` + 状态轮询判定（到达常见终态是 `CANCELED` + `"Pathing complete"` 日志，`AT_GOAL` 不保证发；`CALC_FAILED` 不含异常；`CANCELED` 可能重复）。`registerEventListener` 无注销接口，每个 bot 只应注册一次并自行分发。
  - `cancelEverything()` 是优雅取消（可能走到安全点才停）；`forceCancel()` 立即清输入与路径（搭桥/空中立刻停有掉落风险）；`requestPause()` 只停一个 tick，持久暂停用 `pause`/`resume` 命令。
  - 死亡不会自动取消寻路；没有掉血停手机制；`end`/`kicked` 才触发 `shutdown()`（异步 flush/terminate）。
  - `GoalNear` 是含 Y 的三维欧氏球容差；`GoalBlock` 是脚部方块精确坐标。
  - `allowInventory` 默认 false（垫脚/搭桥方块只能来自快捷栏/副手）；`allowBreak`/`allowPlace` 默认 true；`allowParkour`/`allowSwimming` 默认 false；`allowWaterBucketFall` 默认 true（可水桶落地最多 20 格）；`maxFallHeightNoWater` 默认 3；静水默认可进入且**任意高度落入静水都合法**；岩浆不可入；`dontMineUnderFallingBlock`/`avoidUpdatingFallingBlocks`/`pauseMiningForFallingBlocks` 默认 true；`avoidance` 默认 false。
  - 液体破坏守卫只有相邻格局部检查（`strictLiquidCheck` 可收紧），没有可注入的 `safeToBreak` 回调；搜索在 worker 里，只接收设置快照。
  - `dist/index.d.ts` 把 `IPlayerContext` 错标成值导出（`verbatimModuleSyntax` 下必须 `import type`）。

### 3.2 tinycraft 当前寻路面（需要迁移的全部位置）

- `src/body/navigator.ts`：`goals` 重导出 + `goto/stop/ensureMovements/movementMode/planHuntPath/pruneHuntPaths/available`；`buildMovements` 的 full/hunt 配置与 `safeToBreak` 包装（共享液体判定）；`installLiquidGuard` 对 `bot.pathfinder.goto` 的液体目标补丁。
- `goTo`（`src/body/primitives.ts`）：分段/深目标下潜 `descendShaft`+`findDryColumn`/掉血 100ms 计时/液体目标拒绝/回执文案；`prims.goTo.resume` 重走同一 args。
- 其他调用方：`collectBlock`（逐目标 `GoalNear 1.5` 30 秒 + 失败三分法）、`furnace.walkBackToFurnace`、`craft` 走向工作台、`portal` 的 `goAround/standNearSite/ensureReach/walkTo/enterPortal`、`fortress` 每段 24 格、`place_bot.reach`（`GoalPlaceBlock`→`GoalNear`）、`pickup`（威胁门卫 + 250ms abort + `nav.stop`）、`retreat_pathfinder`（直连 pathfinder `GoalBlock` + 精确节点步进 + `path_stop` 确认停止）、`hunt` 的 `planHuntPath` 只读预检与缓存/prune、`mlg.freezeBody` 每 tick `nav.stop`、`RunScript` 的 goTo 挂起/恢复、`body/index.ts` 的 `canAutoPathfind` 闸门与 `autoPathfindingEnabled`。
- 插件耦合：`mineflayer-pvp`（`attack` 原语与 KillAura 的追击/攻击，直接依赖 pathfinder）、`mineflayer-collectblock`（仅借用其加载的 `bot.tool.equipForBlock` 做收获工具选择；其内部自动加载 pathfinder）、`dig_guard.clearStuckPathfinderMining`（在每处 `bot.dig` 前清理 pathfinder 挖掘状态）。
- 现有小缺陷（替换后自然消失，不单独修）：`findDryColumn` 调用把目标 y 误当搜索半径；深目标分支漏掉掉血检查与 timer 清理；深目标成功回执 x/z 用当前格而非请求目标；注释写着液体“极高代价、别无选择才考虑”但实际配置把水放进回避表导致基本不可入水（见 4.3 决策修正）。

## 4. 安全规则与已确认决策

### 4.1 用户已拍板

1. **全量替换**：`baritone-mf` 成为唯一导航引擎；删除 `mineflayer-pathfinder`、`mineflayer-pvp`、`mineflayer-collectblock` 及 `dig_guard` 补丁。
2. **直接放进 tinycraft-labs**：vendored 进仓库，不发 npm；`baritone-mf` 可以随意修改。
3. **pvp / collectblock 自写替代**。
4. **水域规则 B**：水/岩浆以极高代价回避，优先走干路；当且仅当没有干路时允许过河；不主动进岩浆；最终目的地在液体里仍直接拒绝；不允许任意高度落入水中；不开启水桶落地（`allowWaterBucketFall=false`）。

### 4.2 保留的安全规则（全部继续生效）

- **最终目的地不能在液体里**（`allowLiquidWaypoint` 仅用于内部中转的既有例外保留给需要的调用方；新引擎不依赖分段，但守卫语义不变）。
- **岩浆/火焰/仙人掌/甜浆果/凋灵玫瑰/细雪/营火/岩浆块/滴水石锥等伤害方块回避**（沿用 `hazards.ts` 唯一表；`allowFallIntoLava=false` 保持硬编码禁止）。
- **不能挖开会引液体到身上的方块**：必须走 tinycraft 共享的完整洪水填充判定 `blockOpensLiquidRisk`，不允许用 baritone 自带的相邻格检查降级替代。
- **下落伤害上限**：任何下落（包括落到水里）最多 3 格（`maxFallHeightNoWater=3` 的口径：4 格起才掉血），禁止水桶落地/落地垫参与 `goTo`（MLG 落地垫是独立反射，不在此列）。
- **掉血停止**：`goTo` 进行中累计掉血达到现有阈值（基线起 ≥3 点；起始血量读不到时等第一次读数，不按 20 猜测）立即停止移动并返回现有“中止 goTo：去 (...) 的路上掉血了（start → now）…”语义。
- **取消 / Stop / 死亡 / 断线**：必须立即停止输入与移动；不与 `mlg` 抢控制；被反射抢占后可从当前位置重新开始/续做。
- **不新增隐藏限额/截断**；旧 `goTo` 里的 240s 下限、分段 24 格、60s/45s/420s 预算、4 次停滞/4 次尝试、500 层等具体常量未被用户逐项批准，已列入全仓限额审计交用户裁决（见 §12/§13）。新 Navigator 本身不藏任何隐式超时，只接受调用方显式传入的 `timeoutMs` 与 `context.signal`；去留用户裁决前不把任何具体数值写死进新实现。

### 4.3 水域规则 B 的具体落地（实现细节，作者可纠正）

- 不把 `water`/`flowing_water` 放进 `blocksToAvoid`（否则会退化成现状的“绝不入水”，违背用户选的 B）。
- 给 baritone-mf 增加水域惩罚设置（例如 `waterPathCost` / `liquidCost`，默认保持上游行为，tinycraft full 配置设为极大值如 `1_000_000`），凡移动涉及进入/处于/离开水格都加这笔代价：有干路时 A* 必然选干路；没有干路时可通行过河。
- 开启 `allowSwimming=true`（否则深水只能贴底走，过河能力不可靠）；`sprintInWater` 等沿用上游默认。该点属于实现细节：若用户希望只允许浅水涉水而不游泳，把该设置改回 false 即可。
- 落水高度同样受 `maxFallHeightNoWater=3` 限制（需要改 baritone-mf 的水面落点分支，见第 6 节）；`allowWaterBucketFall=false`。
- 水体中的伤害风险（溺水）由 baritone 的物理/移动执行负责；如真机 E2E 发现过河不可靠，按缺陷修在 baritone-mf 侧，不在 tinycraft 侧加“溺水反射”。

## 5. 方案比较与选择

| 方案          | 内容                                                                                                                                                                                   | 结论                                                                                  |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **A（选定）** | vendored `baritone-mf` 全量替换 pathfinder；重写 `navigator.ts` 为 Promise 适配层；迁移全部调用方；删除 pvp/collectblock/dig_guard 并自写替代；给 baritone-mf 补安全扩展与只读预检 API | 唯一满足“一个引擎负责可达性”的方案；利用现成完整 Baritone 移植；一次性清掉补丁层      |
| B             | 只替换 `goTo`，其他工具继续用 pathfinder                                                                                                                                               | 不成立：两者写同一输入/物理不能共存，pvp/collectblock 会自动加载 pathfinder           |
| C             | 不用 baritone-mf，自己写导航引擎或继续修 pathfinder                                                                                                                                    | 成本高于在现成移植上收口；pathfinder 已被用户明确否定；仅当许可证安排走不通时才会考虑 |

## 6. baritone-mf 需要做的修改（vendored 后）

1. **落水高度上限**：修改 `MovementDescend.dynamicFallCost` 的静水落点分支（以及 `MovementFall` 的落水/水桶分支），让落水同样要求 `unprotectedFallHeight <= maxFallHeightNoWater + 1`（与落地口径一致），不再任意高度接受静水落点；`allowWaterBucketFall=false` 由配置关闭。补 vitest：>3 格入水被拒、≤3 格允许、水桶落被拒。
2. **水域高代价设置**：在 `Settings.ts` 新增一个设置（如 `waterPathCost`/`liquidCost`，默认值保持上游行为；tinycraft full 配置设 `1_000_000`），在移动代价计算中对“目标格/当前格为水”的移动加该代价；确保 settings 快照/worker 自动透传（`snapshotSettings` 遍历 `allSettings`）。补测试：有干路时不选水路、无干路时可选水路。
3. **完整液体破坏守卫扩展点**：
   - 搜索侧：A* 判定某方块可破坏前，调用可注入的破坏守卫（借助现有 `workerSetupModule` 在 path worker 中加载 tinycraft 的 `blockOpensLiquidRisk` 适配到 baritone 的世界镜像，或等价接口）；不安全 → 视为不可破坏。
   - 执行侧：每次实际 `bot.dig` 前对真实世界重新判定（判定在动作时刻）；若计划后世界变化导致不安全，停止当前挖掘并取消/重算路径，绝不破坏。
   - 不允许用 `strictLiquidCheck` 等相邻格近似替代 tinycraft 的完整洪水判定。
4. **只读路线预检 API**（供 `planHuntPath`）：在 baritone-mf 增加用现有 path worker/A* 计算路径但不设置 goal、不控制输入、不影响当前进程/路径的入口；接收 settings 快照与 Goal，支持取消与 world 快照语义，返回 success/noPath/timeout/canceled；tinycraft 适配层保留现有缓存、失效、prune 行为。
5. **搜索失败语义区分（超时 ≠ 不可达）**：baritone-mf 现在把“搜索超时”和“穷尽后证明无路”都报成 `CALC_FAILED`；默认 `failureTimeoutMS=2000` 会让深/远但可达的目标被误判不可达，直接违背核心契约。需要让搜索结果携带失败原因（proven exhausted / search timeout），并在 Navigator 中：
   - 只有 proven exhausted 映射为“目标不可达”（unreachable / NoPath 类错误）；
   - search timeout 视为非终态：在调用方剩余超时预算内继续搜索/重规划（例如下一次搜索或加预算），直到证明不可达或调用方超时；调用方超时只报 timeout，不冒充不可达；
   - `planHuntPath` 保留现有 `timeout` / `noPath` 两种结果与 hunt 门卫的既有处理（预检请求本身不因一次 search timeout 冒充不可达，仍按现有契约返回 timeout/不缓存）。
     涉及 baritone-mf 的 A* / PathingBehavior / PathEvent（或状态查询）改动与 vitest。
6. **放置站位目标（preserve `GoalPlaceBlock` 语义）**：`place_bot` 现在用 pathfinder 的 `GoalPlaceBlock(target, range=3)`，语义是“走到目标方块 3 格内、能看见并可放置到目标某个可放置面的站位”。baritone-mf 自带的 `GoalPlace`/`GoalGetToBlock` 语义不同（面向目标上方或相邻距离），不能直接替换。需要在 vendored baritone-mf 中提供一个等价的放置站位 Goal（或由适配层/baritone-mf 计算可放置面与合适站位并作为目标），保留失败回退 `GoalNear(target,3)` 与“走到了才装备/放置”的顺序；补测试。
7. 其他小修：`dist/index.d.ts` 的 `IPlayerContext` 改为 `export type`；如需要暴露 `whenReady()`/worker 就绪 Promise；确保 `forceCancel()`/`cancelEverything()` 后输入清理可验证。

## 7. 架构与职责划分

### 7.1 Vendoring 与构建

- 将 `~/baritone-mf` 整体复制为 `vendor/baritone-mf/`：保留 `src/`、`test/`、`docs/`（如有需要）、`scripts/`、`LICENSE`、`NOTICE`、`README.md`、`package.json`、`tsconfig.json`、`tsup.config.ts`、`vitest*.config.ts`；不复制 `.git/`、`node_modules/`。
- 许可证：作为独立子目录保留 LGPL-3.0 的 `LICENSE`/`NOTICE` 与源码声明，不改标为 MITNC；tinycraft 主代码许可不变；README/第三方许可说明写明。用户已知悉并接受此安排。
- tinycraft 通过根 `package.json` 的本地依赖（如 `"baritone-mf": "file:vendor/baritone-mf"`）或等价方式引用，不发布 npm。
- 因为 worker 文件由构建产物定位且不能 bundle，`vendor/baritone-mf/dist/`（`index.js`/`index.cjs`、`index.d.ts`、`worker/*.mjs`、共享 `chunk-*.mjs`）必须随仓库提交，保证 clone 后直接可跑；同时提供根脚本（如 `npm run build:baritone`）在修改 baritone-mf 源码后重建并提交。sourcemap 是否入库由实施时按仓库整洁偏好决定（推荐不提交 `.map` 以减小体积）。
- 根 `package.json` 增加 `test:baritone`（跑 vendor 的 vitest）或把 vendor 测试纳入验收流程。

### 7.2 插件生命周期（每个 bot 一个实例）

- `wireBody(bot, options)` 时加载 `createBaritonePlugin({ dataDir: './bots/<botName>/baritone', chatControl: false, logger })`，并等待 `bot.baritone` 与 path worker/世界就绪后把 `Navigator.available` 置 true；初始化失败走现有 `system.error` 事件并停用自动寻路（fail-closed，与当前 Movements 初始化失败语义一致）。
- `dataDir` 按 bot 独立（位于被 gitignore 的 `bots/` 下），避免多 bot 共享 settings/缓存文件互相覆盖。
- 断线重连：`createBody` 的 `factory()` 每次创建新 bot，`wireBody` 重新加载插件/创建 Navigator；旧 bot `end`/`kicked` 由插件自身 `shutdown()` 清理 worker；旧 navigator 随 bot 的 WeakMap 回收；断线时在飞调用按现有逻辑 reject。
- 死亡（同维度重生）baritone 不会自动取消路径：`self.death`/`system.disconnected` 时 Runner 已取消动作，确保 `nav.stop()` 立刻 `forceCancel()`；`self.respawn` 后正常恢复。
- 关闭：`body.close()` 调 `bot.quit()` 触发插件 shutdown；测试注入的假 bot 需要提供对应的假 baritone 接口（见 10.1）。

### 7.3 Navigator 适配层（`src/body/navigator.ts` 重写）

对外接口（概念，具体命名在实施计划中定）：

- `available`：插件/世界 worker 就绪且无粘滞失败时为 true。
- `ensureReady(mode?)`：等待/确认就绪并应用 `full`/`hunt` 配置档；未就绪返回 false；失败进入粘滞不可用（同当前 `ensureMovements` 的 fail-closed 语义）。
- `movementMode()`：当前档位。
- `goto(target, context, opts): Promise<void>`：
  - `target` 为结构化目标（如 `near(x,y,z,range)`、`block(x,y,z)`、`place(x,y,z,range?)`），由适配层映射到 baritone Goal（`GoalNear` 三维球容差、`GoalBlock`、§6.6 新增的放置站位 Goal 等）；不再向调用方暴露 pathfinder Goal 类。
  - `opts`：`timeoutMs`、`timeoutText`、`allowLiquidWaypoint?`；`context.signal` 负责取消。
  - 入口执行现有液体目标守卫（最终目的地，非液体放行）并保留 `goto-liquid` 观测与拒绝文案。
  - 启动 `CustomGoalProcess.setGoalAndPath`；每个 bot 只注册一次 `PathEvent` 监听器，按当前在飞 goto 分发；同时以固定节拍（tick 或 50ms）轮询 idle+到达条件；成功、无路（proven exhausted → unreachable）、搜索超时（非终态，按剩余预算继续搜/重规划）、外部超时、取消/Stop、掉血中止、引擎异常分别以明确错误/结果收口。
  - 掉血监测：沿用当前 100ms 轮询、起始血量未知处理与阈值（基线起 ≥3），触发即 `forceCancel()` 并返回现有“中止 goTo…”文案/错误。
  - 超时/取消：返回前必须确保寻路与输入已停（`forceCancel()` 并确认 idle）；超时错误保留 `bounded-timeout` 标记供 collectBlock 等区分分类。
  - 被抢占/恢复：`goTo` 继续登记可 resume（无 checkpoint），恢复时从当前位置按原目标重走；`RunScript` 内 goTo 挂起/恢复语义保持。
- `stop()`：立即 `forceCancel()`，清输入，幂等；供 `mlg` 冻结、Stop、死亡/断线、pickup 威胁中止、`nav.stop` 调用。另提供“等待确实停稳”的查询/等待（如 `settle(timeoutMs)`）供 `retreat` 精确节点步进确认停止后再走下一节点。
- `planHuntPath(target, signal?, isCancelled?)`：改为调用 baritone-mf 的只读预检 API；保留现有缓存键、世界版本/方块探针失效、取消 fail-closed、`pruneHuntPaths`、`cancelled` 不算不可达等契约；`hunt` 档位保持“不挖不放、不经过水、不走液体”。
- 模式配置档（`full` / `hunt`）为数据表：见第 8 节。

### 7.4 调用方迁移（保持各自现有行为契约）

| 调用方                      | 现状                                                                           | 迁移后                                                                                                                                                                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `goTo` 原语                 | 分段/深井下潜/掉血/液体拒绝/回执                                               | 删除分段与 `descendShaft`/`findDryColumn` 分支，直接 `nav.goto(near(x,y,z,1), ctx, {timeoutMs, …})`；保留目标任务状态、回执文案（到达/没走到/原地没动/打断/掉血）与 `resume` 重走；深目标同样交给统一引擎（能挖能垫）                                                       |
| `collectBlock`              | 逐目标 `GoalNear 1.5` 30s + 失败三分法（unavailable/unreachable/failed）       | 用新 `nav.goto(near(...,1.5))`；**保持现有模型可见三分法/回执/计数不变**：Navigator 内部区分超时/不可达/引擎不可用，collectBlock 仍把 noPath 与超时合并计入“N 个目标走不过去”，寻路不可用单独报，其它失败逐个列出；保留挖前一刻 `digLiquidRisk`、检查点、6 分钟总预算与清理 |
| `furnace.walkBackToFurnace` | `GoalNear 2` 15s，失败文案特定                                                 | 同目标/超时/错误分类迁移；Stop 清理路径不变                                                                                                                                                                                                                                 |
| `craft`                     | 附近 16 格工作台 `GoalNear 2` 20s，失败吞掉                                    | 同语义迁移                                                                                                                                                                                                                                                                  |
| `portal`                    | 5 处 `GoalNear`（0.5/0.6/1，8–10s），失败降级原地尝试                          | 同目标/超时/降级迁移；`stopNetherPortal` 调 `nav.stop`                                                                                                                                                                                                                      |
| `fortress`                  | 每段 24 格 `GoalNear 2` 45s；超时推进、真实错误立即返回                        | 迁移目标语义；保留 `isBoundedTimeout` 区分与错误分类                                                                                                                                                                                                                        |
| `place_bot`                 | `GoalPlaceBlock(target,3)` 失败回退 `GoalNear(target,3)` 60s；先走到位再拿物品 | 用 baritone-mf 新增的等价放置站位 Goal（3 格内、能放置到目标可放置面），失败回退 `GoalNear(target,3)`；保持“走到了才装备/放置”的顺序与 `digLiquidRisk`                                                                                                                      |
| `pickup`                    | 威胁门卫 + 每件 `nav.goto` 8s 内 + 250ms 威胁轮询 abort + `nav.stop`           | 直接换导航接口；威胁中止/当前件不计入/真实已捡数语义不变                                                                                                                                                                                                                    |
| `retreat_pathfinder`        | 直连 pathfinder 精确节点 + `path_stop` 确认停止                                | 改用新导航的精确目标步进 + `stop()`/settle 确认；保留受控逐节点行走与“未确认停止就不走下一节点”的安全语义                                                                                                                                                                   |
| `hunt` 预检                 | `planHuntPath` + 缓存/prune + 250ms 复核                                       | 接 7.3 的只读预检 API；保留预检/缓存/作废/放弃语义与“不挖不放不经过水”                                                                                                                                                                                                      |
| `mlg.freezeBody`            | 每 tick `navigatorFor(bot).stop()` + `stopDigging` 等                          | `nav.stop()` 改调 baritone `forceCancel()` 并清输入；测试断言冻结                                                                                                                                                                                                           |
| `RunScript` goTo            | 动作调用 + 抢占挂起/恢复                                                       | 同一原语；测试挂起恢复与取消后停止                                                                                                                                                                                                                                          |

### 7.5 删除与自写替代

- **删除依赖/模块**：`mineflayer-pathfinder`、`mineflayer-pvp`、`mineflayer-collectblock` 从 `package.json`/`package-lock.json` 移除；删除 `src/body/dig_guard.ts` 与 `tests/dig_guard.test.ts`；删除所有 `clearStuckPathfinderMining` 调用；清除所有直接 `require('mineflayer-pathfinder')`/`bot.pathfinder`/`bot.pvp`/`bot.collectBlock` 引用。
- **自写工具选择（替代 collectblock 插件）**：`ensureHarvestTool` 当前借 `bot.tool.equipForBlock`；改为自己在背包中按方块 `harvestTools` 与工具采集效率/耐久选择合适工具并装备（保持 `mineBlock`/`collectBlock`/`descend` 等所有调用点的“先装备再挖、无工具如实拒绝或 force”行为，补齐测试）。`bot.collectBlock.cancelTask` 等插件残留删除。
- **自写近战接近/攻击（替代 pvp）**：保持 `attack` 原语与 KillAura 的锁敌、战斗数学评估、命中/冷却/回执与日志；接近目标的移动改由新导航（动态目标：如按间隔重发 `GoalNear` 跟随或使用 baritone Follow 等，实施计划确定）或现有控制循环完成；保证被抢占/Stop 时停移动。**行为对照（默认视为既有可观察行为，需逐项复刻并补测试）**：跟随距离 2、攻击距离 3.5、感知/寻找目标距离 128、每次挥击前 `lookAt` 目标、攻击冷却求解节奏、切换目标前先停旧路径、苦力怕即将爆炸时举盾（若 tinycraft 现有战斗逻辑/测试依赖该行为）；去掉 pvp 的 `stopPvp` 仅保留自己的移动停止。
- **清掉 pathfinder 时代的旧契约与注释**：`ensureMovements`/`MovementMode`/`goals` 导出/液体补丁说明等相关文档、测试断言（`tests/docs.test.ts` 中 `ensureMovements` 文案、`tests/body.test.ts` 中 Movements 注入、`tests/hunt.test.ts` 的 pathfinder 节点语义等）同步改写；不留兼容层或别名。

## 8. Settings 配置档映射

| 设置/行为                                                | `full`（goTo 等）                                                                             | `hunt`（狩猎预检）              | 理由                                                              |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------- |
| allowBreak                                               | true                                                                                          | false                           | full 必须能挖（竖井/泥土/台阶）；hunt 契约不挖                    |
| allowPlace                                               | true                                                                                          | false                           | full 必须能垫柱/搭桥；hunt 契约不放                               |
| allowInventory                                           | true                                                                                          | false                           | full 从背包取垫脚方块（对齐旧 28 种脚手架能力）                   |
| acceptableThrowawayItems                                 | 现有 28 种常见垫脚方块（对齐旧 `scaffoldingNames`）                                           | 空/无                           | 不让模型逐次指定，引擎自动取用                                    |
| allowParkour                                             | true（可调）                                                                                  | true（现 hunt 也开 parkour）    | 对齐旧 `allowParkour=true`；avoid 高掉落伤害由 maxFallHeight 限制 |
| allowSprint                                              | true                                                                                          | true                            | 对齐旧配置                                                        |
| allowSwimming                                            | true                                                                                          | false                           | 决策 B 需要过河；hunt 不经过水                                    |
| water 惩罚（新增 `waterPathCost`）                       | `1_000_000`                                                                                   | 不适用（水在 blocksToAvoid）    | 干路优先、无干路可过河                                            |
| blocksToAvoid                                            | hazards 中除 water 外的全部（lava/流动 lava/fire/…含既有表）；hunt 额外含 water/flowing_water | 同左 + 水                       | 岩浆等仍绝对禁止；full 水靠代价                                   |
| maxFallHeightNoWater                                     | 3                                                                                             | 3                               | 现有安全契约：4 格起摔伤                                          |
| allowWaterBucketFall                                     | false                                                                                         | false                           | goTo 不做水桶落地                                                 |
| allowFallIntoLava                                        | 固定 false（保持上游硬编码）                                                                  | 固定 false                      | 岩浆安全                                                          |
| allowPlaceInFluidsSource/Flow                            | false                                                                                         | false                           | 不向流体格放方块（搭桥放在空气上）                                |
| strictLiquidCheck                                        | true（纵深防御）                                                                              | true                            | 配合完整破坏守卫钩子，而不是替代它                                |
| 破坏前完整液体守卫（新增钩子）                           | 接入 `blockOpensLiquidRisk`                                                                   | 同（allowBreak=false 自然不挖） | AGENTS 降级原则：不得用邻格近似替代完整机制                       |
| exploreForBlocks                                         | false                                                                                         | false                           | goTo 不随机探索；目标不可达就如实失败                             |
| avoidUpdatingFallingBlocks / pauseMiningForFallingBlocks | true（默认）                                                                                  | true                            | 避免沙/砾石塌落                                                   |
| 掉血停手                                                 | 适配层外部监听（≥3 点）                                                                       | 不适用                          | baritone 无内置                                                   |

注：`avoidance`（绕怪代价）、`allowDiagonalAscend/Descend`、`allowVines` 等未列出项沿用上游默认；是否开启以 E2E 结果为准，不在设计阶段拍板。

## 9. 文档与许可同步

- `docs/ARCHITECTURE.md`：把“寻路收口”改写为 Navigator + vendored baritone-mf 的唯一适配层；更新液体安全与安全配置描述；删除 pathfinder 专属描述。
- `docs/CONVENTIONS.md`：更新水域契约（B：极高代价回避、无干路可过河；不再写“让自动寻路不进水域”的绝对表述，而是“不主动进水，仅无干路时可涉水/游泳”），保留“不加溺水反射”原则。
- `docs/TOOLS.md`：`goTo` 描述改为万能可达契约 + 深目标/掉血/液体守卫/超时说明；删除 `ensureMovements` 等 pathfinder 词；`collectBlock`/`attack` 等若行为不变则最小同步。
- `docs/RUNSCRIPT.md`：`goTo` 仍可续做，描述与实现一致。
- `README.md`：工具表 `goTo` 行为、依赖与第三方许可（vendor baritone-mf，LGPL-3.0，保留 LICENSE/NOTICE；说明与 MITNC 的组合分发事实）。
- `docs/OPERATIONS.md`：如涉及插件/worker/缓存目录、日志模块新增（如需 `baritone` 日志路由）补充。
- `tests/docs.test.ts` 的文档门禁断言同步改写（不再要求 `ensureMovements`/寻路不可用旧文案，改成新契约对应的探针）。

## 10. 测试与验收

### 10.1 单元/回归（tinycraft，`npm run check`）

- 新建/重写导航适配层测试（用假 baritone 驱动：Goal 安装、PathEvent 分发、到达/失败/超时/取消/掉血/停止确认、模式配置切换、未就绪 fail-closed、重复注册不泄漏监听器、`planHuntPath` 缓存/失效/取消）。
- 改写所有 pathfinder 假对象注入的测试（`tests/body.test.ts`、`tests/hunt.test.ts`、`tests/primitives.test.ts`、`tests/fortress.test.ts`、`tests/portal.test.ts`、`tests/place_bot.test.ts`、`tests/trade.test.ts`、`tests/pickup.test.ts`、`tests/retreat.test.ts`、`tests/retreat_pathfinder.test.ts`、`tests/script*.test.ts`）为新 Navigator 假实现，测试行为而非具体库调用。
- 新增/保留安全测试：最终目标液体拒绝、goTo 掉血停手（含血量未知）、`mlg.freezeBody` 立即冻结、Stop/死亡/断线停止、`collectBlock` 失败三分法、`hunt` 不挖不放不经过水、`RunScript` 挂起恢复。
- 删除 pathfinder 专属测试（`tests/dig_guard.test.ts`、`tests/navigator.test.ts` 旧实现细节）与不再存在的断言。
- vendor 内 baritone-mf 测试：`npm run test:baritone` 全绿；新增第 6 节各项的 vitest。

### 10.2 真机 E2E（1.21.4 服务端）

在 baritone-mf 现有 E2E harness 与/或 tinycraft smoke 基础上增加验收场景：

1. 挖 1×1 竖井到底部，背包有镐+垫脚方块，`goTo(地面坐标)` 一次调用成功到达地面（含挖头顶/垫脚过程）。
2. 长距离/未加载目标：目标区块未加载时渐进到达。
3. 水域 B：有水路的替代干路时走干路；只有水路时能涉水/游泳到达对岸；目标在水中仍拒绝；>3 格落水被拒绝；`allowWaterBucketFall=false` 生效。
4. 完整液体破坏守卫：计划/执行中会挖通远处连通水流的方块被拒绝/重新规划（不能只用相邻判定通过）。
5. 掉血停手：`goTo` 中掉血达阈值立即停并回执；Stop/被反射抢占后输入清空且可从当前位置继续。
6. 死亡、断线重连后插件/worker 正常重建，无残留输入；`RunScript` 内 goTo 挂起恢复。
7. `collectBlock` / `furnace` / `craft` / `portal` / `fortress` / `place_bot` / `pickup` / `attack` / `hunt` 基本回归（至少 smoke 级别）。

## 11. 实施阶段（供后续 writing-plans 细化）

1. **Vendor 化**：复制 `~/baritone-mf` 到 `vendor/baritone-mf/`，保留 LICENSE/NOTICE，配本地依赖与构建脚本，提交 dist；跑通 vendor 测试与 tinycraft 基线。
2. **baritone-mf 扩展**：落水高度上限、水域高代价设置、破坏前完整液体守卫扩展点（搜索+执行）、只读预检 API、d.ts 修正与测试。
3. **Navigator 适配层与生命周期**：重写 `src/body/navigator.ts`、接入插件就绪/断线/死亡/掉血/Stop/模式配置、重写/新增适配层测试；先在测试桩上跑通。
4. **调用方迁移与删除**：逐个迁移第 7.4 节调用方；自写工具选择与近战移动；删除 pathfinder/pvp/collectblock/`dig_guard`；改写受影响测试。
5. **文档/许可与真机验收**：同步第 9 节文档与 `docs.test.ts`；跑 `npm run check`、`npm run test:baritone` 与真机 E2E 场景；收尾清理。

## 12. 风险与未知

- **许可证**：LGPL-3.0 的 vendored 代码留在 MITNC 仓库中是用户明确选择的接入方式；需要保留 LICENSE/NOTICE 并写清第三方声明，但组合分发的法律边界仍是风险点（非技术问题，按用户决定执行）。
- **水域物理/游泳**：baritone-mf 的游泳/涉水能力与 `allowSwimming=true` 尚需真机验证（含溺水/卡住风险）；必要时在 baritone-mf 内修，不在 tinycraft 加反射补丁。
- **破坏守卫跨 worker**：搜索在 worker 中运行，完整洪水判定需要把兼容的判定模块送入 worker 或在执行前阻断；实现复杂、必须同时保证“判定在动作时刻”。若 worker 侧无法可靠复用，需评估主线程搜索或同步镜像方案。
- **worker 生命周期与测试**：测试环境无真实 1.21.4 服务器时需假 baritone；重连/死亡/维度切换/worker 重启路径需要专门测试。
- **pvp 自写的运动/攻击节奏**：去掉 mineflayer-pvp 后需保证近战追击、命中、Stop/抢占与现有战斗评估一致；这是一块独立的行为迁移。
- **旧测试大量依赖 pathfinder 内部结构**：`tests/body.test.ts`、`tests/navigator.test.ts` 等需要成规模改写，工作量不小。
- **旧超时/分段契约**：旧 `goTo` 240s 下限、分段/深潜/重试常量与 `collectBlock` 30s、6 分钟等所有既有操作级边界均未逐项获批，已进入全仓限额审计清单由用户逐项裁决（保留 / 移除 / 改为调用方显式参数）；不替用户拍板保留。`collectBlock` 三分法（noPath 与超时合并为“走不过去”）属模型可见回执契约，默认保持不变。
- **未加载区块与搜索缓存**：行为依赖 baritone-mf worker 的世界镜像/2-bit 缓存；`planHuntPath` 只读预检 API 需要与 worker 现有快照语义对齐。

## 13. 留给人/后续决策的问题

- 设计方向已纳入用户对方向、pvp/collectblock 自写、vendor 化、baritone-mf 可改、水域规则 B 的全部确认；但在用户对全仓限额/兜底审计清单（含 `goTo` 旧超时/分段常量）逐项裁决前，本设计不定稿、不进入 writing-plans。
- 实现细节默认值（可纠正）：`vendor/baritone-mf` 目录名、`allowSwimming=true`、`acceptableThrowawayItems` 沿用旧 28 种、dist 是否入库 sourcemap。
- Builder check 的 5 个问题：区分搜索超时与证明无路（§6.5）、保持 `collectBlock` 三分法与回执不变（§7.4）、baritone-mf 新增等价 `GoalPlaceBlock` 放置站位目标（§6.6）、自写近战复刻 mineflayer-pvp 的可观察行为清单（§7.5）已作为作者决定落定；`goTo` 旧 240s 等超时边界因未逐项获批，已改为待用户裁决（§4.2、§12）。
- **待用户裁决（阻塞设计定稿）**：全仓限额/兜底审计清单中列出的各项历史常量与回退分支（包括 `goTo` 240s 下限、分段/深潜/停滞常量、`collectBlock` 30s/6min、各工具内部超时、反射硬上限等）逐项去留。
