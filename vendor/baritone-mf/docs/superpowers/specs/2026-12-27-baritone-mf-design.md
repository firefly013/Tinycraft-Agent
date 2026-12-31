# baritone-mf：Baritone → Mineflayer 完整移植设计

日期：2026-12-27
状态：待审

## 1. 意图与背景

`baritone-mf` 是 Minecraft Java 版模组 **Baritone**（cabaletta/baritone，1.21.4 分支，提交 1119b73）到 **Mineflayer** 的完整移植，以 Mineflayer 插件形式发布（LGPL-3.0）。

**为什么做**：mineflayer-pathfinder 在移动模型和长距离寻路上只是 demo。用户在自己的机器人上持续打补丁，它仍达不到「人类能去哪机器人也能去」；而 Baritone 在游戏里几乎可以。用户要求的是**全部功能**，不做裁剪。

「全部功能」在本设计里的具体边界：

- **寻路内核**：全部 Goal（11 个具体 Goal + 基类）、分段 A* 与增量代价回退、最小改进重传播、回溯代价优待、路径拼接、回溯检测与暂停；8 种 Movement（Traverse、Ascend、Descend、Diagonal、Downward、Fall、Parkour、Pillar）及其执行状态机；MovementHelper 的全部判定（挖、放、台阶/楼梯/门/活板门/栅栏门、梯子/藤蔓、水/气泡柱、游泳、落地水桶、岩浆/火/仙人掌等危险方块、下落方块、工具与挖掘时间、代价计算）；预计算数据与快选表。
- **缓存**：2-bit 区块表示、区域文件持久化、高度图、方块位置索引（BLOCKS_TO_KEEP_TRACK_OF）、世界扫描器。
- **10 个 process**：CustomGoal、GetToBlock、Mine、Explore、Follow、Farm、Builder、Backfill、InventoryPauser、Elytra。
- **控制面**：253 个设置（同名、同默认值、同语义）、36 个命令及别名、航点、选区（SelectionManager）、schematic 体系（MCEdit `.schematic`、Sponge `.schem`、Litematica `.litematic`，以及掩码/旋转/镜像/替换等 Schematic 包装类）。
- **鞘翅下界寻路**：Baritone 1.21.4 已把原生 nether-pathfinder 改写为纯 Java，一并移植。

**不包含**（Mineflayer 中无对应物的纯客户端部分）：

- 路径/目标/选区渲染、GUI、HUD、通知、按键绑定、tab 补全；
- Fabric/Forge/NeoForge 打包，客户端 Mixin；
- Litematica/Schematica 客户端 mod 集成（改为文件路径加载）。

## 2. 目标 / 非目标 / 反目标

### 目标

**忠实度原则（用户要求：忠于原 Baritone）**：行为、语义、设置、命令、命名一律以 Baritone 1.21.4 为准；只用适配层做映射，不用替代设计或近似实现替换原逻辑；上游的怪癖与限制也保留（在 Mineflayer 中确实无法存在的纯客户端部分除外）。

1. **行为等价**：给定同样的世界与玩家状态，目标判定、移动代价、移动选择、执行动作与 Baritone 1.21.4 一致。
2. **完整功能面**：第 1 节列出的所有行为，全部可用。
3. **真实服务器可用**：连接原版兼容的 1.21.4 服务端（服务端权威、有延迟），只通过 Mineflayer / minecraft-protocol 的合法包通道驱动。
4. **可对照**：模块边界、类名、方法名、设置名、命令语法尽量与 Baritone 一一对应，能逐项核对，便于以后跟上游同步。
5. **可验证**：移植 Baritone 自带测试 + 适配层测试 + 本地真实 1.21.4 服务端的端到端场景。

### 非目标

- 其他 Minecraft 版本：架构按 minecraft-data 抽象，但本期只验收 1.21.4。
- 与 mineflayer-pathfinder 的 API 兼容层：不提供 setGoal/goto 的 drop-in 别名；入口是 Baritone 风格 API 与命令。
- 反作弊对抗/拟人化增强：保留 Baritone 的 randomLooking、antiCheatCompatibility 等设置，但不承诺绕过任何反作弊。
- 客户端外观与交互（渲染、GUI、按键、HUD、通知、tab 补全）。
- 多 bot 共享一个实例：每 bot 一个独立实例，不共享可变状态。

### 反目标

- 用简化或重设计的近似实现替换 Baritone 的移动细节——这正是 mineflayer-pathfinder 的失败模式。
- 用自造的物理模拟替代 Mineflayer 的实际物理与服务器校验来“证明”移动可行。
- 只有单元测试、没有真实服务器运行验证（Baritone 自己的 AGENTS.md 亦强调这一点）。
- 为了适配而重命名/重构 Baritone 的概念，导致无法与上游对照。

## 3. 约束与已定事实

- **目标版本**：Minecraft Java 1.21.4 ↔ Baritone 1.21.4 分支（已 clone 至 `reference/baritone`，提交 1119b73，2026-12-24）。
- **运行平台**：Mineflayer 4.39.x（Node ≥ 22），TypeScript。
- **服务器权威**：机器人位置由 Mineflayer 内置物理循环（prismarine-physics 1.11，50ms tick）预测推进，并被服务器位置包纠正。所有动作必须走 Mineflayer / minecraft-protocol 的合法通道（controlState、视角包、`block_dig`、`use_item_on`、`window_click` 等）。没有客户端 Mixin。
- **方块/物品数据**：minecraft-data 3.114（1.21.4），prismarine-block 1.22（`getProperties()`、`shapes`、`boundingBox`、`digTime()`、`canHarvest()`）。
- **单线程事件循环**：计算量大的工作（路径计算、区块打包、下界寻路）必须离开主线程（`worker_threads`）。
- **许可**：Baritone 是 LGPL-3.0；逐模块直译是衍生作品，本项目以 LGPL-3.0 发布，保留 Baritone 版权与来源声明。
- **验证环境**：本机有 Java 21，可下载并运行原版 1.21.4 服务端（离线模式）做端到端测试；无图形客户端。
- **用户已确认**：全部功能、目标 1.21.4、方案 1（忠实逐模块直译）、TypeScript + Mineflayer 插件形态、接受 LGPL-3.0、忠于原 Baritone（行为/语义/命名以 1.21.4 为准）、物理缺口用运行时扩展层补齐（方案 A；用户机器人没有需要避开的既有物理补丁）。

## 4. 方案

| 方案 | 做法 | 取舍 | 结论 |
|---|---|---|---|
| 1. 忠实逐模块直译 | 按 Baritone 的结构与算法逐模块翻译成 TypeScript，只重写贴着 Minecraft 客户端的那一层 | 细节不漏、可逐项对照；代码量与上游相当（主线 + API 约 4.4 万行 Java，含大量解释性注释）；适配层有真实摩擦力 | **选中** |
| 2. 按 Mineflayer 重设计 | 只借 Baritone 思路，重新设计 TS 库 | 更轻、无 LGPL；但把「人类能去哪都能去」背后的海量细节重新踩坑，周期与风险最大 | 否决 |
| 3. 在现有移植上继续 | fork miner-org/mineflayer-baritone 或 nuxdie/baritone-ts | 前者是重写的移动集合（约 1 万行，无 process 层）；后者约 10 万行、AGPL、结构与 Baritone 不对应、质量未验证。改造到完整功能的成本不低于直译，还背上别人的设计债 | 否决（仅作参考） |
| 4. JVM 桥接/嵌入 | 把 Baritone 算法抽成 Java 库/独立进程，Node 经 IPC 调用 | Baritone 深度依赖 Minecraft 客户端类，剥离本身是大工程；每 tick 跨进程；部署要带 JVM，与 npm 库定位冲突 | 否决 |

## 5. 总体架构

### 5.1 代码布局

目录对应 Baritone 的包结构，类名保持可对照；新增 `mineflayer/`（适配层）与 `worker/`（后台线程）。

```
src/
  index.ts                插件入口与全部公开导出
  api/                    对应 baritone.api：IBaritone、BaritoneProvider、Goals、Settings、
                          事件类型、process 接口、IPlayerContext/IPlayerController、Rotation、
                          BetterBlockPos、BlockOptionalMeta、PathingCommand 等
  core/                   Baritone 实现类（IBaritone 实现）、BaritoneProvider
  event/                  GameEventHandler 与事件总线
  behavior/               PathingBehavior、LookBehavior、InventoryBehavior、WaypointBehavior
  pathing/
    calc/                 AStarPathFinder、AbstractNodeCostSearch、PathNode、Path、openset/
    movement/             Movement、MovementHelper、CalculationContext、Moves、MovementState、
                          movements/（8 种）、precompute/
    path/                 PathExecutor、SplicedPath、CutoffPath、SprintJump
  cache/                  CachedWorld、CachedRegion、CachedChunk、ChunkPacker、CacheFiles、
                          WorldProvider、WorldData、WorldScanner、FasterWorldScanner、
                          WaypointCollection
  process/                10 个 process；elytra/（ElytraBehavior、NetherPathfinderContext、
                          pathfinder/ 纯 Java 下界寻路的移植）
  command/                CommandManager、argparser、argument、datatypes、exceptions、defaults/
  selection/              SelectionManager、Selection
  schematic/              IStaticSchematic、各类 Mask/变换/替换包装、
                          format/（MCEdit、Sponge、Litematica）
  utils/                  BlockStateInterface、BlockBreakHelper、BlockPlaceHelper、
                          InputOverrideHandler、PathingControlManager、ToolSet、RotationUtils、
                          RayTraceUtils、VecUtils、BetterWorldBorder、Favoring、favoring 等
  mineflayer/             适配层：plugin、MineflayerPlayerContext、MineflayerPlayerController、
                          MineflayerBlockState（方块语义）、WorldBridge（mineflayer 世界/事件）、
                          控制与视角输出、数据目录、日志
  worker/                  pathWorker、packerWorker、协议类型、目标序列化
```

`reference/` 存放克隆的参考仓库（baritone、mineflayer-pathfinder、mineflayer、prismarine-physics、prior-art），加入 `.gitignore`，不提交、不打包。

### 5.2 插件入口与公开接口

- 插件函数符合 Mineflayer 约定：`bot.loadPlugin(baritone)`（`(bot, botOptions) => void`）。
- 带配置的工厂：`createBaritonePlugin(options)` 返回插件函数；选项包括 `dataDir`、`logger`、`chatControl` 等。
- 加载后 `bot.baritone` 实现 Baritone 的 `IBaritone` 方法面：
  `getPathingBehavior()`、`getLookBehavior()`、`getFollowProcess()`、`getMineProcess()`、`getBuilderProcess()`、`getExploreProcess()`、`getFarmProcess()`、`getCustomGoalProcess()`、`getGetToBlockProcess()`、`getElytraProcess()`、`getWorldProvider()`、`getPathingControlManager()`、`getInputOverrideHandler()`、`getPlayerContext()`、`getGameEventHandler()`、`getSelectionManager()`、`getCommandManager()`，以及实现类上的 `getInventoryBehavior()`、`getWaypointBehavior()`、`settings()`。
- 导出所有 Goal 类、Schematic 相关类、进程/行为类型与 `BaritoneAPI` 等价物 `getBaritone(bot)`。
- 进程 API 与 Baritone 一致，例如：
  - `getCustomGoalProcess().setGoalAndPath(new GoalBlock(x, y, z))`
  - `getMineProcess().mine("diamond_ore", ...)`
  - `getBuilderProcess().build(...)`、`getFollowProcess().follow(...)`
- 命令：`bot.baritone.getCommandManager().execute("goto 100 64 200")`，与上游同样接受完整命令串（含别名、坐标相对写法、`mine diamond_ore` 等 datatype）。
- 退出：`bot.once('end')`/`kicked` 时保存缓存与设置、关闭 worker。

### 5.3 事件与 tick 桥

Mineflayer 只有 `physicsTick` 这一个每 tick 且在物理模拟之后、位置包发送之前触发的回调点；适配层把 Baritone 的客户端事件映射到它：

| 来源 | Baritone 事件 | 映射方式 |
|---|---|---|
| `physicsTick` | `TickEvent` IN/OUT、`PlayerUpdateEvent` PRE/POST | 在同一个处理函数内按固定顺序触发（见下） |
| `blockUpdate(oldBlock, newBlock)` | `BlockChangeEvent` | 按方块位置得 chunk 坐标，带上 old/new 对 |
| `chunkColumnLoad(point)` / `chunkColumnUnload(point)` | `ChunkEvent` LOAD/UNLOAD | point → chunk 坐标 |
| `death` | `onPlayerDeath` | 直接转发 |
| 维度切换（`bot.game.dimension` 变化）、`spawn`、`end` | `WorldEvent` | 关闭旧世界数据、初始化新世界数据 |
| `heldItemChanged` | `syncHeldItem` | 更新当前手持物品状态 |
| `chat` | `ChatEvent` | 仅当启用可选聊天控制时 |
| 位置包纠正/传送 | 由执行层每 tick 检查当前位置与当前移动的起点是否一致（上游已有逻辑） | 保留 |
| `world_border_*` 包 | 世界边界数据 | 适配层直接监听协议包维护边界状态（mineflayer 未暴露） |

**每个 `physicsTick` 内的固定顺序**（对应上游 `GameEventHandler.onTick` 的监听器注册顺序）：

1. `TickEvent(IN)`：刷新主线程的 BlockStateInterface。
2. 派发来自后台 worker 的路径结果与路径事件。
3. `PathingControlManager.preTick()`：按优先级让 process 产生 `PathingCommand`。
4. `PathingBehavior.onTick()`：执行当前移动、拼接/暂停/回溯判定、按需发起下一段计算。
5. 其余 Behavior 的 `onTick`（Look、Inventory、InputOverride、Waypoint）。
6. `PathingControlManager.postTick()`（上游在 `TickEvent(IN)` 的末尾监听器里调用，顺序相同）。
7. `TickEvent(OUT)`：清空 BlockStateInterface。

输出（强制输入 → `controlState`、视角 → 旋转、点击 → 控制器动作）在对应的 Behavior 逻辑之后、本 tick 的位置包发送之前生效。`PlayerUpdateEvent` 的 PRE/POST 在端口里合并为“本 tick 的视角覆写与恢复”一次处理（Mineflayer 只有一个旋转通道，没有可见的本地相机）。

## 6. 关键设计决策

### 6.1 包、导出与每 bot 实例

- TypeScript strict；Node ≥ 22；构建产出 CJS + ESM + `.d.ts`（`tsup` 多入口：主入口与 worker 入口分别打包）；测试用 `vitest`。
- 包名 `baritone-mf`；许可证 LGPL-3.0，保留 Baritone 版权声明与来源说明（含 LICENSE 原文）。
- Baritone Java 的设置是 JVM 静态全局对象。移植版按 bot 实例持有 `Settings`：`bot.baritone.settings()`。设置名、默认值、描述、类型与上游 `Settings.java` 一一对应；`Setting<T>` 提供 `.value`（setter 触发 validator 与可选 consumer）、`.defaultValue`、`getName()`、`isJavaOnly()`、遍历 `allSettings`。
- `settings.txt` 沿用上游文本格式（`name value`、只写改过的设置、`#`/`//` 注释、名称小写匹配）；block/item 列表用注册名，枚举用上游字符串值。
- 纯客户端设置（渲染模式、通知、GUI 相关等）保留字段与默认值以保证设置面完整一致，但在本移植中无效，在描述或文档里注明。

### 6.2 适配层：玩家上下文与执行输出

这是整个移植里唯一没有现成对照物的部分，也是最大的适配工作量。

**玩家上下文（MineflayerPlayerContext）**：实现 `IPlayerContext` 语义——玩家位置/速度/onGround/在水中/游泳/潜行/鞘翅飞行/生命/饥饿/氧气/药水效果、眼睛高度、朝向、所在维度与高度范围、游戏模式、实体列表、屏幕中心射线检测结果（自己按 Baritone 的 RayTraceUtils 实现方块射线检测）、当前选中方块、玩家脚所在方块（含上游对台阶的特殊处理）。mineflayer 未直接提供的值（如某些状态标志）从实体/协议数据补齐，不猜测。

**方块与物品语义（MineflayerBlockState）**：用 stateId + 属性表示方块状态。Baritone 通过 Java 的方块类与 BlockState 属性做判断（约 20 多种 `instanceof` 方块类、51 处属性读取、208 种方块引用），统一改写成语义谓词层，实现于 minecraft-data / prismarine-block 的属性、形状、碰撞箱、挖掘时间、工具适配之上（`getProperties()`、`shapes`、`boundingBox`、`digTime()`、`canHarvest()`）。语义谓词覆盖：可站立/可穿过/透明/实心、台阶（上/下/双）、楼梯、门/活板门/栅栏门、梯子/藤蔓、水/熔岩/含水方块、气泡柱、水logged、雪层、地毯、蜂蜜/黏液块、下落方块、危险方块（火、岩浆块、仙人掌、甜浆果、细雪等）、可替换方块、可放置面、挖掘时间与工具集合。所有谓词都有单元测试对照 1.21.4 的方块数据。

**输入与动作输出**：

- `Input` 的 9 个值（MOVE_FORWARD/BACK/LEFT/RIGHT、JUMP、SNEAK、SPRINT、CLICK_LEFT、CLICK_RIGHT）映射到 Mineflayer 的 `controlState` 与动作层。
- `InputOverrideHandler` 的语义保留：只在 Baritone 接管控制（pathing 或强制输入）时写 `controlState`；停止时只清自己设过的键，不踩其他插件/用户设置的状态。
- **玩家控制器（MineflayerPlayerController）**：替代 Minecraft 的客户端 `MultiPlayerGameMode`，实现 `IPlayerController` 的方法——`clickBlock` / `onPlayerDamageBlock` / `hasBrokenBlock` / `resetBlockRemoving` / `setHittingBlock` / `syncHeldItem` / `processRightClickBlock` / `processRightClick` / `windowClick` / `getGameType` / `getBlockReachDistance`。用 minecraft-protocol 的 1.21.4 包（`block_dig`、`use_item_on`、`use_item`、`window_click`、`held_item_slot`/`set_carried_item` 等）实现原版 `MultiPlayerGameMode` 的逐步挖掘、延迟与目标切换语义；挖掘进度计算复用 prismarine-block 的 `digTime()`/`canHarvest()`。拦截包逻辑以 1.21.4 协议为准。`objectMouseOver` 用我们自己的射线检测（含方块与实体），不用服务器包。
- **视角（LookBehavior）**：完整移植 AimProcessor（0.15° 灵敏度网格、每 tick 随机偏移、smoothLook 缓冲、pitch 归中），以及 CLIENT / SERVER（静默）/ NONE 三种模式与 `freeLook`、`blockFreeLook`、`elytraFreeLook`、`antiCheatCompatibility`、`smoothLook` 的原始语义。Mineflayer 只有一个旋转通道（`bot.entity.yaw/pitch` 既决定物理移动方向，又是发给服务端的旋转），所以分两处实现：
  - **移动方向**：在物理模拟层接管——包装 `bot.physics.simulatePlayer`，模拟前把 `PlayerState` 的 yaw/pitch 设为该 tick 的 Baritone 目标旋转（等价上游的 RotationMoveEvent 覆写；`PlayerState` 在构造时复制 yaw/pitch，所以必须改 state 上的值）。这样即使 NONE/静默模式不改实体或发包旋转，移动方向也朝向目标。
  - **服务端与实体看到的旋转**：CLIENT 模式把实体的 yaw/pitch 设为目标旋转（带 force 的写法，避开 Mineflayer `updatePosition` 每 tick 的旋转增量限速），随本 tick 的位置包发出；SERVER 模式同样把目标旋转随包发出，但在包发出后用微任务把 `bot.entity` 的旋转恢复为原值（模拟上游“服务端收到目标旋转、本地相机恢复”；`getEffectiveRotation()` 返回我们实际发出的 serverRotation）；NONE 模式不碰实体旋转。`smoothLook`/`elytraSmoothLook` 在包发出后把实体旋转设为平滑缓冲的平均值（对应上游相机平滑，并影响下一 tick 的起始旋转）。
  - 不修改 Mineflayer 的收发包语义；出站包通过只读包装 `_client.write` 派发 `PacketEvent`（供 `LookBehavior` 记录实际发出的 serverRotation、供 Elytra 观察位置包 setback 计时），入站包通过 `_client` 的 `packet` 事件派发 `PacketEvent`。任何挖掘/放置/交互动作包必须在该 tick 的旋转包之后发出（真实服务器上校准并加回归测试）。
- **物理**：直接使用 Mineflayer 内置的物理循环与 prismarine-physics（不另起一套模拟器，不关掉 `bot.physicsEnabled`）。Baritone 移动里的纯数学预测（例如 SprintJump 的逐 tick 弹道模拟）按原常量移植，并与 prismarine-physics 的模拟结果做一致性测试。
  - **已确认的缺口与决策（用户选 A）**：prismarine-physics 1.11 没有实现游泳状态（冲刺游泳姿态、碰撞箱/眼高、水线控制），mineflayer 实体也无相应字段，而 Baritone 1.21.4 的 `allowSwimming`/水线控制/游泳出水依赖它。做法：baritone-mf 在加载时安装**运行时物理扩展层**——包装 `bot.physics.simulatePlayer` 并补全 `bot.entity`/`PlayerState` 的状态字段，把 Baritone 依赖的客户端 Mixin 行为（游泳状态、冲刺状态等）以运行时方式补进物理；不 fork、不要求 npm overrides，原版 mineflayer 开箱即用。该扩展作用于整个 bot 的物理（该 bot 的其他插件同样可见，等价客户端装了 Baritone）；用户现有机器人没有需要避开的物理补丁。发现的通用修正另行提给上游，不改变契约；绝不用近似替代。
- **tick 相位**：我们唯一的回调点在物理模拟之后、位置包发送之前，所以本 tick 计算的输入作用于下一 tick 的物理模拟，而视角包随本 tick 的位置包发出。实现时以真实服务端行为为准校准动作包/视角包顺序，并把这些时序固定为回归测试。

### 6.3 世界层与缓存

- 主线程：`BlockStateInterface` 对应物——每次 tick 新建；先读已加载区块（来自 mineflayer 的世界数据，经快速 getter 直接取 stateId，不逐次构造 prismarine-block 对象），未加载时回退到 `CachedWorld` 的 2-bit 缓存；提供 `worldContainsLoadedChunk`、`isLoaded`。
- `CachedWorld`/`CachedRegion`/`CachedChunk`/`ChunkPacker`/`CacheFiles`/`WorldData`/`WorldProvider` 按上游的二进制格式和目录结构逐模块移植：
  - 2-bit 方块类型（AIR/SOLID/WATER/AVOID）+ 高度图 + 需持续跟踪的方块索引；
  - 数据目录：`<dataDir>/<服务器 host:port>/<维度命名空间>/<维度名>_<逻辑高度>/{cache,waypoints}/`，`<dataDir>/settings.txt`；
  - 原子写入（临时文件 + rename）。
- 方块变化（`blockUpdate`）会更新加载区块并在需要时重打包缓存（对应 `repackOnAnyBlockChange` 与 BLOCKS_TO_KEEP_TRACK_OF）。
- 区块加载/卸载事件驱动缓存打包队列；打包（每个区块约 10 万格的 2-bit 映射 + 高度图）在 packer worker 完成，结果回传主线程进入内存 `CachedWorld`，磁盘写入异步进行。

### 6.4 后台计算：worker 与世界镜像

Baritone 的 A* 跑在独立线程，一边执行当前路径段一边计算下一段。Node 单线程不能照搬线程，但必须保留该行为（否则长距离寻路会卡住 20 TPS 和网络包）。

- **path worker**（每个 Baritone 实例一个，常驻）：运行移植的 `AStarPathFinder`/`AbstractNodeCostSearch`＋移动代价计算。它持有一份**世界镜像**：
  - 已加载区块：主线程收到区块加载时把整列 stateId 打包成 `Uint16Array` 一次发给 worker（transferable），区块更新发增量，卸载发通知；
  - 2-bit 缓存：主线程把每个打包完成的区块（约 8KB）同步给 worker；
  - **快照语义**：worker 计算期间收到的世界更新先排队，下一次搜索开始时再应用——等价于上游每次搜索在主线程复制一份区块视图，保证单次搜索看到稳定的世界；
  - 计算请求包含：起点、目标（序列化）、`CalculationContext` 快照（当前设置中影响代价的项、工具集、可放置方块/水桶/冲刺资格等，全部为主线程算出后传入）、上一段路径（用于回溯代价优待）、超时参数；
  - worker 向主线程传回：完成/失败/取消结果、路径段、以及搜索中最佳的“目前最好路径”用于回溯检测与暂停（按需节流发送）；
  - 取消通过消息；目标简化（`simplifyUnloadedYCoord` 时对未加载目标降级为 GoalXZ）在主线程做，因为主线程知道哪些区块已加载。
- **目标序列化与自定义 Goal**：所有内置 Goal 实现 `toJSON()` 与按类型注册的 `fromJSON()`；组合、反转、逃离、方向等嵌套 Goal 递归序列化；worker 侧用同一份 Goal 实现重建。上游允许用户实现自定义 Goal（`Goal` 是接口，是正常扩展点），本移植保留该扩展点：公开 `registerGoalCodec(type, fromJSON)`；因为路径计算在 worker 线程，用户的 codec 也必须在 worker 注册，所以插件选项提供 `workerSetupModule`（模块路径/说明符，worker 启动时 import，在其中调用同样的注册）。未注册的类型在 worker 侧明确报错（不静默降级为近似目标）。自定义 Goal 的序列化往返有单元测试。
- **packer worker**：把主要线程收到的区块列打包成 2-bit 缓存并异步落盘；结果回传主线程（保持内存缓存单一真源在主线程）。
- **扫描器**：`WorldScanner`/`FasterWorldScanner` 按上游算法在主线程执行（与上游一样同步调用，利用已加载区块数据与 2-bit 缓存）；若测量显示会卡 tick，再把它整体移到 worker，不改变语义。
- **Elytra 计算**（下界寻路/地形生成）同样放在 worker 中，见 6.7。

### 6.5 Process、命令与设置

- `PathingControlManager` 与 10 个 process 逐模块移植，保持优先级、临时/非临时过程、`PathingCommand` 类型（SET_GOAL_AND_PATH、CANCEL_AND_SET_GOAL、REVALIDATE、FORCE_REVALIDATE、REQUEST_PAUSE、DEFER、SET_GOAL_AND_PAUSE）与交互语义。
- 命令系统：`CommandManager`、参数消费器、所有 datatype（相对坐标、目标、方块、物品、文件、方向、玩家等）、命令异常与提示文本、36 个默认命令与别名全部移植。语法与 Baritone 1.21.4 一致。`render` 命令在没有渲染环境时明确说明不适用。
- **命令入口适配**：Baritone 拦截本地玩家发出的以 `prefix`（默认 `#`）开头的聊天。Mineflayer 没有本地聊天输入，所以主入口是程序调用 `getCommandManager().execute(text)`；可选的聊天控制只作为接线回调（例如用户把自己的 whisper/控制台接到命令执行），默认不自动监听聊天、不替用户发聊天消息。
- **输出**：`logDirect`/`logNotification`/`logDebug` 改为在 `bot.baritone` 上发 `log` 事件（带级别与文本），可配 logger 钩子；命令返回值同上游。不再走客户端聊天栏。
- **InventoryBehavior**：工具选择（autoTool）、hotbar 切换、可丢弃方块统计与选取、窗口点击移动物品（`windowClick` 的 ClickType → 协议/`bot.clickWindow`），按上游逻辑移植；`allowInventory` 默认 false 等默认值不变。
- **WaypointBehavior / WaypointCollection**：按服务器+维度目录保存，格式与命令（`waypoints`、`home`、`save`/`load`）对照上游。

### 6.6 Builder、Schematic 与选区

- 移植 `api/schematic` 与 `utils/schematic` 全部抽象与包装：`StaticSchematic`、`FillSchematic`、`CompositeSchematic`、`MaskSchematic` 及 Cylinder/Sphere/Static/PreComputed 掩码、`RotatedSchematic`、`MirroredSchematic`、`ReplaceSchematic`、`SubstituteSchematic`、`ShellSchematic`、`WallsSchematic`、`SelectionSchematic`、`MapArtSchematic`。
- 三种文件格式用 `prismarine-nbt` 解析：MCEdit `.schematic`、Sponge `.schem`（v2/v3）、Litematica `.litematic`；与 Baritone 的读取语义一致（调色板、方块状态→我方 stateId、尺寸/原点、缺块处理）。
- `BuilderProcess` 逐模块移植（放置优先级、重力方块、流体、回填 BackfillProcess、进度报告、`#build`/`#litematica`/`#schematica` 命令）。mod 集成命令改为**文件路径**参数（Litematica/Schematica 客户端选区不可得）。
- `SelectionManager` 与 `#sel` 系列命令移植；`#tunnel`/`#surface` 依赖的掩码 schematic 一并可用。

### 6.7 Elytra

- 移植 Baritone 1.21.4 里的纯 Java 下界寻路实现（`process/elytra/pathfinder/`：NetherPathfinder、ChunkGeneratorHell、Raytracer、PathFinder、Chunk、BaritoneRegion、BinaryHeapOpenSet、NoiseGenerator 等）与 `NetherPathfinderContext`、`ElytraBehavior`、`ElytraProcess`，包括出生点/种子设置、`elytraPredictTerrain` 地形预测、区域缓存文件格式与读取、路径分段/落地/自动起飞等行为。
- 计算量大，放 worker（与 path worker 分开或共用其协议，实现时定）；主线程只做每 tick 行为与发输入/视角（升力、烟花、俯仰控制）。
- 依赖与设置（鞘翅、烟花、`elytraNetherSeed` 默认值、`elytraNetherCache` 路径）照上游。

### 6.8 持久化与数据目录

- `dataDir` 选项（默认 `<cwd>/baritone`）；结构、命名、文件格式镜像上游（见 6.3）。
- 世界身份：服务器 `host:port` + 维度（命名空间/名称/逻辑高度）；维度切换、退出时关闭并写盘，重连后读回。
- 设置保存沿用上游规则（只存改动项）与 `#save`/`#load`/`#reloadall` 命令。

## 7. 验证方案

分层，缺一不可：

1. **移植的上游单元测试**（JUnit → vitest）：缓存区域/打包、Goal 启发式、`ActionCostsTest`、`WaterloggedSolidTopTest`、OpenSets、`SprintJumpTest`、Elytra（ChunkGeneratorTest、RaytraceTest、PathFindTest、BaritoneRegionTest、ChunkTest、ElytraHitboxTest 等）、WaypointTest、BlockOptionalMetaLookupTest、BetterBlockPosTest、BetterWorldBorderTest、PathingBlockTypeTest、Settings 解析/保存。
2. **适配层与语义层单元测试**：方块谓词对 1.21.4 全方块状态快照测试；Look AimProcessor 数学；InputOverride→controlState 映射；目标序列化往返；命令解析；配置/缓存文件格式。
3. **真实服务器端到端**：脚本下载并启动原版 1.21.4 服务端（Java 21、离线模式、flat/自定义测试场地、控制台命令铺设地形），mineflayer bot 连入并执行场景：
   - 每种移动：平地/上下坡/对角/柱子/下落（安全高度、水桶）/跑酷（1–3 格、跑酷放置）/游泳与出水/梯子与藤蔓/门与栅栏门/台阶/楼梯/挖穿/垫脚；
   - 长距离 `goto`（跨未加载区块、分段计算、拼接、缓存命中）；
   - `getToBlock`、`mine`、`explore`、`follow`、`farm`、`backfill`、`inventoryPauser`；
   - `builder`（三种 schematic 文件）、选区命令、`#tunnel`/`#surface`；
   - 鞘翅下界飞行；
   - 设置/命令/航点持久化。
   断言：到达目标、方块变化符合预期、不卡死、时间上限。
4. **连续性**：每次实现新移动/process 时同步补对应 E2E 场景；阶段验收以真实服务器结果为准。

## 8. 分期与验收

每个阶段都要求：该阶段功能在真实 1.21.4 服务端通过对应 E2E 场景，单元测试全绿。

1. **地基**：工程脚手架（构建/测试/服务器测试环境）、插件入口与生命周期、事件与 tick 桥、玩家上下文/控制器、方块语义层、世界层与缓存、设置、Look/Input/Inventory/Break/Place 基础行为、worker 协议与世界镜像。
2. **寻路内核**：Goal 全套、A*（分段/代价回退/回溯优待/重传播阈值）、8 种 Movement、MovementHelper、CalculationContext、PathExecutor、PathingBehavior、PathingControlManager、CustomGoalProcess，以及 goto/goal/path/eta/pause/resume/cancel/forcecancel/help/set 等命令。
3. **Process 与外围**：GetToBlock、Mine、Explore、Follow、Farm、Backfill、InventoryPauser；`mine`/`explore`/`follow`/`farm`/`come`/`thisway`/`find`/`pickup`/`blacklist`/`proc`/`waypoints`/`home`/`save`/`load`/`reloadall`/`gc`/`repack`/`version`/`click`/`invert`/`axis`/`goal` 等命令；选区管理器。
4. **Builder 与 Schematic**：Schematic 文件、全部包装类与掩码、BuilderProcess、`build`/`litematica`/`schematica`/`sel`/`tunnel`/`surface` 命令。
5. **Elytra**：下界寻路纯 TS 移植 + ElytraBehavior/Process + `elytra` 命令 + 缓存/种子设置。
6. **收尾**：剩余命令（`render` 说明、`come`、`explorefilter`、`executionControl` 等）、完整回归、文档、许可证与来源说明。

## 9. 风险与未知

- **prismarine-physics 与 1.21.4 原版的偏差**：冲刺跳距离、游泳姿态（Baritone 新版专门调过水线控制）、潜行、梯子速度、鞘翅等。偏差会让代价判定与服务端实际行为不一致。对策：一致性测试 + 真实服务器 E2E，发现问题修上游/本地补丁，不做近似。
- **Mineflayer 控制面时序**：视角限速（`updatePosition` 的每 tick 旋转增量）、动作包与视角包次序、`block_dig`/`use_item_on` 序列与挖掘进度、窗口点击模式、传送纠正。对策：适配层对照 minecraft-protocol 1.21.4 与真实服务器校准，写成回归测试。
- **worker 世界镜像的一致性与性能**：快照语义、增量更新、内存（每区块列约 190KB × 加载区块数）。对策：紧凑 typed array、按需传输、基准测试。
- **JS 性能**：A* 节点扩展与 Memory/MovementHelper 的大量方块读取（上游为 Java，有预计算表与 64k 缓存）。对策：状态用整数/typed array、预计算查表、基准测试（对照上游测试的节点数/耗时量级）。
- **Elytra 下界寻路**：Terrain 生成与 A* 在 JS 中的性能；放 worker 并基准测试。
- **许可证合规**：LGPL-3.0 与来源声明。

## 10. 留给实现者的部分

- 具体文件/函数签名与内部辅助函数划分；
- 各阶段内任务拆分与顺序（由 writing-plans 产出）；
- 测试服务端下载/启动脚本细节、测试场地铺设方式；
- 构建/打包工具的具体配置；
- 适配层各 Mineflayer API 的具体调用方式（在不违背本文时序与语义的前提下）。

## 附：本设计中的关键判断（可复查）

1. 每 bot 一个 `Settings` 实例（上游是全局静态）——为多 bot 场景。
2. 路径计算、缓存打包用 `worker_threads`，主线程只做 tick 与行为——保留上游“边执行边算下一段”。
3. worker 持有已加载区块 + 2-bit 缓存的世界镜像，搜索期间的世界更新排队到下次搜索——等价上游每次搜索的快照语义。
4. 复用 Mineflayer 内置物理循环，不自建模拟器。
5. 视角的三种模式与 `freeLook`/`antiCheatCompatibility`/`smoothLook` 按上游语义保留：移动方向在物理模拟层接管（包装 `simulatePlayer` 设置 state 的 yaw/pitch）；实体/发包旋转按模式处理（CLIENT、SERVER 发包，SERVER 包后恢复，NONE 不碰）；不拦包、不把设置变空。
6. 命令主入口是程序调用，聊天控制为可选接线；日志走 `log` 事件。
7. 模组选集类命令（litematica/schematica）改为文件路径参数。
8. 纯客户端设置保留但无效，纯客户端命令给出明确说明。
9. 物理缺口用 baritone-mf 的运行时扩展层补齐（用户选 A），不 fork、不要求 npm overrides；扩展作用于整个 bot 的物理。
10. 忠实度原则：忠于原 Baritone 1.21.4，适配层只做映射、不改语义。
