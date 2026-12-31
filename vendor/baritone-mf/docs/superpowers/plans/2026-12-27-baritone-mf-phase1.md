# baritone-mf Phase 1（地基 + 寻路内核）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 Mineflayer 上跑通第一条垂直切片——Baritone 1.21.4 的寻路内核（Goal → 分段 A* → 8 种 Movement → PathExecutor → `#goto`）在真实 1.21.4 服务端上完成行走/跑酷/游泳/挖放；同时建好后续 Phase 的地基（适配层、缓存、worker、设置、事件、命令系统、E2E 台架）。

**Architecture:** 按 Baritone 1.21.4 的包结构逐模块直译成 TypeScript（`src/api`、`pathing/`、`cache/`、`command/`、`behavior/`、`utils/`）；新增 `src/mineflayer/` 适配层（玩家/控制器/方块语义/世界桥/视角/输入/物理扩展/插件入口）和 `src/worker/`（路径计算 + 区块打包 worker，世界镜像在 worker 内）。主线程由 `physicsTick` 驱动一个固定顺序的 tick 循环；A* 在常驻 worker 里跑，worker 持有「已加载区块 + 2-bit 缓存」镜像（搜索期间世界更新排队到下次搜索）。

**Tech Stack:** TypeScript 5.x（strict）、Node ≥ 22、mineflayer 4.39.x（stock，不做 fork/overrides）、minecraft-data 3.114（1.21.4）、prismarine-registry 1.10、prismarine-block 1.22、prismarine-nbt、vec3、vitest、tsup、`node:worker_threads`、本地原版 1.21.4 服务端（Java 21）做 E2E。

**Spec:** `docs/superpowers/specs/2026-12-27-baritone-mf-design.md`

**参考源码（只读，均已在 `reference/`）：**
- `reference/baritone` = cabaletta/baritone 1.21.4 分支，提交 `1119b73`（Java 原文，移植的唯一真源）
- `reference/mineflayer`（4.39.1）、`reference/prismarine-physics`（1.11.1）
- `reference/prior-art/*`（仅作参考，不照搬）

## Global Constraints

- **忠于原 Baritone 1.21.4**：模块、类名、方法名、设置名、命令语法、默认值、注释里记录的实测理由一律对照 `reference/baritone/src`；不重命名、不简化、不“改良”；适配层只做映射。上游怪癖保留。
- **TS strict**；Node ≥ 22；`package.json` 的 `engines.node >=22`。
- **构建**：`tsup` 产出主入口 CJS + ESM + `.d.ts`（`dist/index.cjs`、`dist/index.js`、`dist/index.d.ts`）；worker 入口单独打包为 ESM `.mjs`（`dist/worker/pathWorker.mjs`、`dist/worker/packerWorker.mjs`），由 `resolveWorkerEntry(name)` 按当前模块类型解析。
- **运行时不 import mineflayer**（bot 由参数传入；类型用 `import type`）；`mineflayer` 是 `peerDependency`（`>=4.39.0 <5`），devDependency 用于测试。
- **目标版本 1.21.4 only**；方块/物品数据来自 `prismarine-registry('1.21.4')` + `prismarine-block`，不依赖 bot 的 registry 做静态表（worker/测试同理）。
- **物理**：复用 mineflayer 内置物理循环（不关 `bot.physicsEnabled`）；缺失的 1.21.4 物理（游泳状态等）由 `src/mineflayer/physicsExtension.ts` 运行时包装 `bot.physics.simulatePlayer` 补齐。
- **不得引入未授权限额/截断/降级**（AGENTS.md）；上游的 `primaryTimeoutMS`、`failureTimeoutMS`、`maxNodes` 等既有设置照搬。
- **许可**：LGPL-3.0（复制 `reference/baritone/LICENSE`，加 NOTICE 注明来源）。
- **`reference/` 不入 git、不打包**；`.gitignore` 忽略 `node_modules/`、`dist/`、`reference/`、`e2e/.runtime/`、`*.log`。
- **子代理规则**：实施与审查子代理一律 Sonnet、effort max；每个并行子代理在自己的 git worktree 里工作（`isolation: "worktree"`），不共享工作树；依赖已装好时可 `ln -s <repo>/node_modules <worktree>/node_modules` 省时间。合并由主线程做。
- **验证**：每个 Task 自带单测；行为以真实 1.21.4 服务端 E2E 为准（上游 AGENTS.md 的教训）。
- **时间**：用户要求尽量并行、节约时间；能并行且文件不相交的任务同时开。

## Review Focus

（规范隐含、但没有具体任务测试覆盖、最容易让使用者踩坑的输入/条件，按可能性排序；每条都已在其所属 Task 里加了测试。）

1. **真实服务端的包时序**：视角/位置包必须先于同一 tick 的 `block_dig`/`use_item_on`/`use_item_air` 包，否则服务端按旧朝向处理或者拒绝；传送/纠正后执行状态要能恢复。→ Task 16 的 tick 输出单测 + Task 19 的挖/放 E2E 场景。
2. **游泳与水面物理**（prismarine-physics 1.11 没有游泳状态）：`allowSwimming` 路径、水线保持、从水里爬上岸在真实服务端必须成立。→ Task 16 物理扩展单测 + Task 19 水域 E2E 场景。
3. **未加载区块边界与长距离分段**：目标在未加载区块时目标降级/分段计算、走完一段后继续下一段、缓存回退读取、跨段拼接与回溯暂停。→ Task 7 缓存单测 + Task 18 快照语义单测 + Task 19 长距离场景。
4. **搜索进行中的世界变化、目标变更与取消**：worker 排队世界更新到下个搜索；`setGoal`/`cancel`/`forceCancel`/`pause` 在搜索中或执行中都必须立即正确；`inProgress` 清理不残留。→ Task 12/13 单测 + Task 18 协议测试 + Task 19 场景。
5. **冲刺跳/跑酷的 1.21.4 精确距离与安全落地**（`SprintJump` 与 `ActionCosts` 常量、`MovementParkour` 的 1–4 格判定）：与 `prismarine-physics` 实际弹道一致，真实服务端能跳过去且不摔伤。→ Task 11 的 `ActionCostsTest`、Task 14 的 `SprintJumpTest` 移植 + Task 19 跑酷 E2E。

## 后续 Phase（另行编写计划文档，本计划只含 Phase 1）

- **Phase 2（`2026-12-28-...-phase2.md`）**：GetToBlock/Mine/Explore/Follow/Farm/Backfill/InventoryPauser 七个 process；WorldScanner/FasterWorldScanner；WaypointBehavior + `waypoints`/`home`/`save`/`load`/`reloadall`/`gc`/`repack`/`mine`/`explore`/`follow`/`farm`/`come`/`thisway`/`find`/`pickup`/`blacklist`/`proc`/`click`/`invert`/`axis`/`explorefilter`/`executionControl` 等命令；SelectionManager + `sel`。
- **Phase 3（`...-phase3.md`）**：Schematic 体系（`.schematic`/`.schem`/`.litematic` + 掩码/包装）、BuilderProcess、`build`/`litematica`/`schematica`/`tunnel`/`surface`。
- **Phase 4（`...-phase4.md`）**：Elytra（把 Phase 1 移植好的下界寻路接入 worker + `NetherPathfinderContext`、`ElytraBehavior`、`ElytraProcess`、`elytra` 命令）、收尾与全量回归。

## 并行批次总览

| 批次 | 任务 | 依赖 | 文件所有权（互不重叠） |
|---|---|---|---|
| **Batch 0**（主线程串行） | T1 脚手架 / T2 基础类型+事件 / T3 设置 / T4 方块状态层 / T5 世界视图与 BSI 接口 | 无 | 见各 Task |
| **Batch 1**（并行） | T6 Goals / T7 Cache+BSI / T8 Elytra 寻路算法 / T9 E2E 台架 / T10 命令系统 | T1–T5 | 见各 Task |
| **Batch 2**（并行，T11 起可先于 Batch 1 部分任务） | T11 移动基础（MovementHelper/CalcContext/Movement/Moves）/ T12 A* calc / T13 八种移动 / T14 PathExecutor+SprintJump / T15 适配 A / T16 适配 B / T17 适配 C | T2–T5；T12–T14 以 T11 的契约为准 | 见各 Task |
| **Batch 3**（集成） | T18 PathingBehavior+worker 编排 / T19 Phase 1 E2E 验收与收尾 | T6–T17 | 主线程 + 定向代理 |

**跨任务契约（Batch 0 结束后冻结；后续任务不得改签名）：**

```ts
// src/api/utils/Direction.ts
export class Direction {
  static readonly DOWN: Direction; static readonly UP: Direction; static readonly NORTH: Direction
  static readonly SOUTH: Direction; static readonly EAST: Direction; static readonly WEST: Direction
  readonly name: string
  getStepX(): number; getStepY(): number; getStepZ(): number; getOpposite(): Direction
}

// src/api/utils/BlockPos.ts
export class BlockPos {
  constructor(x: number, y: number, z: number)
  readonly x: number; readonly y: number; readonly z: number
  static fromVec3(v: Vec3): BlockPos
  getX(): number; getY(): number; getZ(): number
  above(n?: number): BlockPos; below(n?: number): BlockPos; north(n?: number): BlockPos
  south(n?: number): BlockPos; east(n?: number): BlockPos; west(n?: number): BlockPos
  offset(dx: number, dy: number, dz: number): BlockPos; relative(dir: Direction, n?: number): BlockPos
  equals(o: BlockPos): boolean; asLong(): bigint; toString(): string
}
export class BetterBlockPos extends BlockPos { /* 同上游 API：subtract(other): BlockPos 等 */ }

// src/api/utils/Rotation.ts
export class Rotation {
  constructor(yaw: number, pitch: number)
  getYaw(): number; getPitch(): number; withYaw(yaw: number): Rotation; withPitch(pitch: number): Rotation
  isReallyCloseTo(other: Rotation): boolean; clamp(): Rotation; equals(o: Rotation): boolean
}

// src/api/Settings.ts
export class Setting<T> {
  value: T; readonly defaultValue: T; readonly description: string
  constructor(value: T, description?: string, opts?: { validator?: (v: T) => boolean; consumer?: (v: T) => void; javaOnly?: boolean })
  getName(): string; isJavaOnly(): boolean
}
export class Settings { readonly allSettings: Setting<unknown>[]; /* 253 个同名字段 */ }

// src/utils/BlockState.ts
export interface BlockDef { readonly id: number; readonly name: string }
export class BlockState {
  readonly stateId: number
  static fromStateId(stateId: number): BlockState
  static fromName(name: string, properties?: Record<string, string | number | boolean>): BlockState
  getName(): string; getBlock(): BlockDef; is(block: BlockDef): boolean
  isAir(): boolean; isLiquid(): boolean; isWaterlogged(): boolean
  getValue(prop: string): string | number | boolean | undefined; hasProperty(prop: string): boolean
  getFluidState(): { isEmpty(): boolean; isWater(): boolean; isLava(): boolean }
  getShapes(): number[][]; getBoundingBox(): string; getHardness(): number; isDiggable(): boolean
}
export const Blocks: Record<string, BlockDef>       // 覆盖 Baritone 用到的 208 个 Blocks.* 名
export function blockByName(name: string): BlockDef

// src/utils/WorldView.ts
export interface ChunkSnapshot {
  chunkX: number; chunkZ: number; minY: number; height: number
  states: Uint16Array // index = ((y - minY) * 256) + (z * 16) + x，local x,z ∈ [0,15]
}
export interface LoadedChunkSource {
  readonly minY: number; readonly height: number
  getState(x: number, y: number, z: number): BlockState | null // 未加载返回 null
  hasChunk(chunkX: number, chunkZ: number): boolean
}

// src/utils/BlockStateInterface.ts
export class BlockStateInterface {
  constructor(loaded: LoadedChunkSource, worldData: IWorldData | null, opts?: { useTheRealWorld?: boolean })
  get0(x: number, y: number, z: number): BlockState
  worldContainsLoadedChunk(x: number, z: number): boolean
  isLoaded(x: number, z: number): boolean
  static get(ctx: IPlayerContext, pos: BlockPos): BlockState
  static getBlock(ctx: IPlayerContext, pos: BlockPos): BlockDef
}

// src/api/pathing/goals/Goal.ts
export interface Goal {
  isInGoal(x: number, y: number, z: number): boolean
  heuristic(x: number, y: number, z: number): number
  heuristicAtGoal?(): number          // 对应 Java heuristic()，默认 0
  toString(): string
  toJSON(): GoalJSON                  // { type: string, ... }；嵌套递归
}
export interface GoalJSON { type: string; [k: string]: unknown }
export function registerGoalCodec(type: string, fromJSON: (json: GoalJSON) => Goal): void
export function goalFromJSON(json: GoalJSON): Goal
```
（`Goal` 在 TS 里用接口 + 内置类；`isInGoal(pos: BlockPos)` 等便捷重载由各实现类提供。）

---

## Batch 0（主线程串行）

### Task 1: 工程脚手架、许可证与构建/测试冒烟

**Files:**
- Create: `package.json`, `tsconfig.json`, `tsup.config.ts`, `vitest.config.ts`, `.gitignore`, `LICENSE`, `NOTICE`, `README.md`, `src/index.ts`, `test/smoke.test.ts`

**Interfaces:**
- Produces: `npm test`（vitest）、`npm run build`（tsup：`dist/index.cjs`、`dist/index.js`、`dist/index.d.ts`、`dist/worker/pathWorker.mjs`、`dist/worker/packerWorker.mjs`——worker 入口在 Task 18 创建前可先放占位文件）、`npm run typecheck`。
- Produces: `resolveWorkerEntry(name: 'pathWorker' | 'packerWorker'): URL`（`src/worker/resolve.ts`；按当前模块是 CJS/ESM 选 `.cjs`/`.mjs` 还是统一 `.mjs`——统一打成 `.mjs`，主入口双格式，CJS 侧用 `pathToFileURL(join(__dirname, 'worker', name + '.mjs'))`，ESM 侧用 `new URL('./worker/...', import.meta.url)`）。

- [ ] **Step 1:** `git init`；写 `.gitignore`（`node_modules/ dist/ reference/ e2e/.runtime/ *.log coverage/`）。
- [ ] **Step 2:** 写 `package.json`：`name: "baritone-mf"`、`version: "0.1.0"`、`license: "LGPL-3.0-only"`、`engines.node: ">=22"`、`main: dist/index.cjs`、`module: dist/index.js`、`types: dist/index.d.ts`、`exports`（import/require/types）、scripts：`build: tsup`、`test: vitest run`、`typecheck: tsc --noEmit`。dependencies：`minecraft-data@^3.114.0`、`prismarine-block@^1.22.0`、`prismarine-nbt@^2.2.1`、`prismarine-registry@^1.10.0`、`vec3@^0.1.7`。devDependencies：`mineflayer@^4.39.1`、`prismarine-physics@^1.11.1`、`typescript@^5.7.0`、`tsup@^8.3.0`、`vitest@^3.0.0`、`@types/node@^22.10.0`。peerDependencies：`mineflayer: ">=4.39.0 <5"`。`type: "module"`（主入口双格式由 tsup 产出）。
- [ ] **Step 3:** 复制 `reference/baritone/LICENSE` → `LICENSE`；写 `NOTICE`（Baritone by Leijurv et al., LGPL-3.0, 来源 URL 与提交 1119b73）；`README.md` 占位说明。
- [ ] **Step 4:** 写 `tsconfig.json`（strict、target ES2022、module ESNext、moduleResolution Bundler、isolatedModules、noUncheckedIndexedAccess、skipLibCheck）、`tsup.config.ts`（entry：`src/index.ts` formats `['cjs','esm']` dts；另起一个 build 或配置把 worker 入口以 format esm、outExtension `.mjs` 输出到 `dist/worker/`）、`vitest.config.ts`（test.include `test/**/*.test.ts`）。
- [ ] **Step 5:** 写最小 `src/index.ts`（导出 `VERSION` 常量）与 `test/smoke.test.ts`（断言 `VERSION` 存在、`npm run build` 产物存在）。
- [ ] **Step 6:** `npm install`；跑 `npm run typecheck && npm test && npm run build`，Expected：全部通过且 dist 产物存在。
- [ ] **Step 7:** `git add -A && git commit -m "chore: scaffold baritone-mf (ts, build, test, license)"`。

### Task 2: 基础类型（Direction/BlockPos/BetterBlockPos/Rotation）+ 事件系统

**Files:**
- Create: `src/api/utils/Direction.ts`, `src/api/utils/BlockPos.ts`, `src/api/utils/BetterBlockPos.ts`, `src/api/utils/Rotation.ts`
- Create: `src/api/event/events/TickEvent.ts`, `PlayerUpdateEvent.ts`, `ChunkEvent.ts`, `BlockChangeEvent.ts`, `WorldEvent.ts`, `ChatEvent.ts`, `PathEvent.ts`, `BlockInteractEvent.ts`, `RotationMoveEvent.ts`, `SprintStateEvent.ts`, `type/EventState.ts`
- Create: `src/api/event/listener/IGameEventListener.ts`, `AbstractGameEventListener.ts`, `IEventBus.ts`
- Create: `src/event/GameEventHandler.ts`
- Test: `test/api/utils/BetterBlockPos.test.ts`, `test/api/utils/Rotation.test.ts`, `test/event/GameEventHandler.test.ts`

**Interfaces:**
- Consumes: 无（Batch 0）。
- Produces: 上面「跨任务契约」里的 `Direction`/`BlockPos`/`BetterBlockPos`/`Rotation` 签名；`EventState`（PRE/POST）、`TickType`（IN/OUT）、`PathEvent`（照 `reference/baritone/src/api/java/baritone/api/event/events/PathEvent.java` 全部枚举值）、`IGameEventListener`（可选方法：`onTick`、`onPostTick`、`onPlayerUpdate`、`onSendChatMessage`、`onChunkEvent`、`onBlockChange`、`onWorldEvent`、`onPathEvent`、`onPlayerDeath`、`onBlockInteract`、`onPlayerRotationMove`、`onPlayerSprintState`、`onSendPacket`、`onReceivePacket`）、`AbstractGameEventListener`（空实现）、`GameEventHandler`（构造 `(baritone: IBaritone)`，方法 `onTick/onPostTick/onPlayerUpdate/onChunkEvent/onBlockChange/onWorldEvent/onPathEvent/onPlayerDeath/...` + `registerEventListener`；`onTick(IN)` 时把 `baritone.bsi = new BlockStateInterface(...)`、`OUT` 置 null 的语义留给 Task 18 接 `IBaritone` 接口——Task 2 里定义一个最小 `IBaritoneLike { bsi: unknown; getPlayerContext(): unknown; getWorldProvider(): { ifWorldLoaded(cb: (wd: IWorldData) => void): void }; settings(): Settings }` 供 `GameEventHandler` 构造用，Task 18 换真实类型）。

- [ ] **Step 1:** 写失败测试：`test/api/utils/BetterBlockPos.test.ts` 移植 `reference/baritone/src/test/java/baritone/utils/pathing/BetterBlockPosTest.java` 的断言（改为 TS 断言）；`Rotation.test.ts` 覆盖 `isReallyCloseTo`、`clamp`、`withYaw/withPitch`；`test/event/GameEventHandler.test.ts` 断言：注册顺序回调、tick IN/OUT 触发、未提供的方法（AbstractGameEventListener 默认）不报错。
- [ ] **Step 2:** 跑 `npx vitest run test/api test/event`，Expected：FAIL（模块不存在）。
- [ ] **Step 3:** 按 `reference/baritone/src/main/java/baritone/utils/pathing/BetterBlockPos.java` 与 `src/api/java/baritone/api/utils/Rotation.java` 实现四个类型；按 `src/api/java/baritone/api/event/events/*.java` 与 `src/api/java/baritone/api/event/listener/*.java` 实现事件类与监听接口（只移植 Task 用到的那些事件，签名照抄）；按 `src/main/java/baritone/event/GameEventHandler.java` 实现 `GameEventHandler`（`onChunkEvent` 里的 queueForPacking、`onBlockChange` 的 repack 逻辑保留，调用 `baritone.getWorldProvider()`）。
- [ ] **Step 4:** 跑 `npx vitest run test/api test/event` 与 `npm run typecheck`，Expected：PASS。
- [ ] **Step 5:** Commit：`git add -A && git commit -m "feat: port Direction/BlockPos/Rotation and event bus"`。

### Task 3: 设置系统（Setting / Settings 253 项 / SettingsUtil）

**Files:**
- Create: `src/api/Settings.ts`, `src/api/utils/SettingsUtil.ts`
- Test: `test/api/settings.test.ts`, `test/api/settingsUtil.test.ts`

**Interfaces:**
- Produces: 契约里的 `Setting<T>` / `Settings`；`SettingsUtil.readAndApply(settings, filePath, log)`、`SettingsUtil.save(settings, filePath)`、`SettingsUtil.modifiedSettings(settings)`；`Settings` 必须有 `allSettings` 数组（含全部 253 个字段）。
- 类型约定：设置中 `Block`/`Item` 值统一用 mineflayer 风格注册名（如 `"dirt"`、`"diamond_pickaxe"`，不带 `minecraft:` 前缀）；`BlockOptionalMeta` 类型在 Task 6 之前先用 `string`（如 `"minecraft:diamond_ore"`，命令层 Task 10 再换成结构化类型——若 Task 10 已完成，用 `BlockOptionalMeta` 接口并写 `import type`）。

- [ ] **Step 1:** 写失败测试 `test/api/settings.test.ts`：`new Settings().allSettings.length === 253`；抽查与 `Settings.java` 一致的默认值：`allowBreak=true`、`allowSprint=true`、`allowPlace=true`、`allowSwimming=true`、`allowParkour=true`、`allowParkourPlace=false`、`allowInventory=false`、`maxFallHeightNoWater=3`、`blockPlacementPenalty=1.0`、`primaryTimeoutMS=500`、`failureTimeoutMS=2000`、`planAheadPrimaryTimeoutMS=4000`、`planAheadFailureTimeoutMS=5000`（以 `Settings.java` 实际值为准，抄写前逐项核对）；`test/api/settingsUtil.test.ts`：`save` 只写改过的项、`readAndApply` 大小写不敏感、`#`/`//` 注释、非法行调用 log 且不抛、块/列表/枚举/数字/布尔的解析往返。
- [ ] **Step 2:** 跑 `npx vitest run test/api/settings*.test.ts`，Expected：FAIL。
- [ ] **Step 3:** 逐个移植 `reference/baritone/src/api/java/baritone/api/Settings.java` 的全部 253 个 `Setting` 字段（名字、类型、默认值、描述照抄；validator/consumer 对照原文件）；移植 `SettingsUtil.java` 的 `readAndApply`/`save`/`modifiedSettings`/`settingToString`/`parseValue`（设置文件路径由调用方传入，不用 Minecraft 的 gameDirectory）。Java-only 设置保留 `javaOnly` 标记（`SettingsUtil.save` 跳过）。
- [ ] **Step 4:** 跑测试 + typecheck，Expected：PASS。
- [ ] **Step 5:** Commit：`git add -A && git commit -m "feat: port Settings (253 settings) and SettingsUtil"`。

### Task 4: 方块状态层（BlockRegistry / BlockState / Blocks / 基础语义）

**Files:**
- Create: `src/utils/BlockRegistry.ts`, `src/utils/BlockState.ts`, `src/utils/Blocks.ts`, `src/utils/BlockSemantics.ts`, `src/pathing/PathingBlockType.ts`
- Test: `test/utils/blockState.test.ts`, `test/utils/blockSemantics.test.ts`

**Interfaces:**
- Produces: 契约里的 `BlockDef`/`BlockState`/`Blocks`/`blockByName`；`PathingBlockType`（`AIR=0, SOLID=1, WATER=2, AVOID=3`，照 `reference/baritone/src/main/java/baritone/utils/pathing/PathingBlockType.java`）；`BlockSemantics` 提供 `ChunkPacker` 需要的分类函数：`getPathingBlockType(state: BlockState): PathingBlockType`（照 `reference/baritone/src/main/java/baritone/cache/ChunkPacker.java` 的 `convert`/`getPathingBlockType` 规则）与 `MovementHelper` 会用到的静态谓词最小集（`isWater(state)`、`isLava(state)`、`isAir(state)`、`isBlockNormalCube(state)`、`fullyPassable(state)`、`canWalkOn(state)`、`canWalkThrough(state)`、`avoidWalkingInto(state)`）——**正式实现仍由 Task 11 在 `MovementHelper` 内按上游逐条移植；Task 4 的 `BlockSemantics` 只放 `getPathingBlockType` 与这 7 个最小谓词（供 ChunkPacker 与早期测试使用），Task 11 会以 MovementHelper 为准并删掉重复实现**。
- `BlockRegistry`：用 `prismarine-registry('1.21.4')` + `prismarine-block(registry)` 构造离线注册表；`BlockState.fromStateId` 走按 stateId 的惰性缓存；属性解码与 `shapes`/`boundingBox`/`hardness`/`diggable` 直接取 `prismarine-block` 的值（构造一次 Block 并缓存），不重复实现。
- `Blocks`：显式列出 `reference/baritone` 中出现的 208 个 `Blocks.*` 引用并映射到 1.21.4 方块注册名（测试断言每个都存在）；`BlockDef` 为每方块单例，`state.getBlock() === Blocks.WATER` 成立。

- [ ] **Step 1:** 写失败测试：`blockState.test.ts`：`BlockState.fromName('stone_slab', { type: 'top', waterlogged: true })` 的 `getValue('type')==='top'`、`isWaterlogged()===true`、`getBlock()===Blocks.STONE_SLAB`、`getShapes()` 非空；`Blocks` 全量可解析；`blockSemantics.test.ts`：移植 `reference/baritone/src/test/java/baritone/pathing/movement/WaterloggedSolidTopTest.java` 的四个断言（`isWater(quartz_slab top waterlogged)`、`isWaterloggedSolidTop` 真值表）；`getPathingBlockType` 对石头/空气/水/岩浆/火/水草 的期望值。
- [ ] **Step 2:** 跑测试，Expected：FAIL。
- [ ] **Step 3:** 实现 BlockRegistry/BlockState/Blocks/PathingBlockType/BlockSemantics（读 `ChunkPacker.java` 与 `MovementHelper.java` 对应方法逐条翻译）。
- [ ] **Step 4:** 跑测试 + typecheck，Expected：PASS。
- [ ] **Step 5:** Commit：`git add -A && git commit -m "feat: add 1.21.4 block state layer and pathing block types"`。

### Task 5: 世界视图与 BlockStateInterface

**Files:**
- Create: `src/api/cache/ICachedWorld.ts`, `ICachedRegion.ts`, `IWorldData.ts`, `ICachedChunkAccess.ts`（从 `reference/baritone/src/api/java/baritone/api/cache/*.java` 移植接口）
- Create: `src/utils/WorldView.ts`, `src/utils/BlockStateInterface.ts`
- Test: `test/utils/blockStateInterface.test.ts`

**Interfaces:**
- Consumes: 契约里的 `BlockState`、`LoadedChunkSource`、`ChunkSnapshot`；`ICachedWorld`/`ICachedRegion`（Task 7 会实现）。
- Produces: 契约里的 `BlockStateInterface`；`WorldView` 工具：`snapshotState(snapshot: ChunkSnapshot, x, y, z): BlockState`、`stateIndex(minY: number, x: number, y: number, z: number): number`（`((y-minY)*256)+(z*16)+x`，local x/z 用 `& 15`）。

- [ ] **Step 1:** 写失败测试 `test/utils/blockStateInterface.test.ts`：用内存 `LoadedChunkSource` + 假 `IWorldData`（提供返回 null 或固定区块的假 `ICachedWorld`）：已加载区块优先于缓存；未加载时回退缓存；越界 Y 返回 AIR；`worldContainsLoadedChunk`/`isLoaded` 语义；`claimCache`/`releaseCache` 后查同一方块结果不变（移植上游的 64k 缓存逻辑——实现为普通 `Map<bigint, BlockState>` 缓存即可，释放时清空）。
- [ ] **Step 2:** 跑测试，Expected：FAIL。
- [ ] **Step 3:** 移植 `reference/baritone/src/main/java/baritone/utils/BlockStateInterface.java` 与 `src/api/java/baritone/api/cache/*.java` 接口（把 `ClientChunkCache` 换成 `LoadedChunkSource`，`CachedRegion.getBlock` 换成 TS 接口方法）。
- [ ] **Step 4:** 跑测试 + typecheck，Expected：PASS。
- [ ] **Step 5:** Commit：`git add -A && git commit -m "feat: add world view contract and BlockStateInterface"`。

---

## Batch 1（并行）

### Task 6: Goals（11 个 Goal + 序列化 codec）

**Files:**
- Create: `src/api/pathing/goals/Goal.ts`, `GoalBlock.ts`, `GoalTwoBlocks.ts`, `GoalXZ.ts`, `GoalYLevel.ts`, `GoalNear.ts`, `GoalAxis.ts`, `GoalGetToBlock.ts`, `GoalComposite.ts`, `GoalInverted.ts`, `GoalRunAway.ts`, `GoalStrictDirection.ts`, `src/api/pathing/goals/index.ts`
- Test: `test/api/goals/goalNear.test.ts`, `goalGetToBlock.test.ts`, `goalRoundtrip.test.ts`

**Interfaces:**
- Produces: 契约里的 `Goal`/`GoalJSON`/`registerGoalCodec`/`goalFromJSON`；11 个 Goal 类，构造函数与 `reference/baritone/src/api/java/baritone/api/pathing/goals/*.java` 一一对应（Java `BlockPos pos` → 我们的 `BlockPos` 或 `(x,y,z)`；`GoalFill`? 不存在——只有这 11 个）；每个类实现 `toJSON()` 并用 `registerGoalCodec(type, fromJSON)` 注册（type 用类名，如 `"GoalBlock"`）；`GoalComposite`/`GoalInverted` 递归序列化；`GoalRunAway` 的 `BlockOptionalMeta`/Block 数组与 `GoalStrictDirection` 的 `Direction` 一并按上游类型序列化。
- Consumes: `BlockPos`/`BetterBlockPos`/`Direction`（Task 2）。

- [ ] **Step 1:** 写失败测试：移植 `GoalNearTest`（含 65536 溢出用例）与 `GoalGetToBlockTest`；`goalRoundtrip.test.ts` 对 11 个 Goal 做 `goalFromJSON(g.toJSON())` 往返并断言 `isInGoal`/`heuristic` 结果一致（含嵌套 `GoalComposite`、`GoalInverted`、`GoalRunAway`）。
- [ ] **Step 2:** 跑测试，Expected：FAIL。
- [ ] **Step 3:** 逐个移植 Java 实现（`heuristic`/`isInGoal` 公式与类型宽度语义一致——JS 没有 int 溢出，GoalNear 的 `isInGoal` 用 double 运算即可满足溢出测试的意图（远点时返回 false），断言值照上游测试）。
- [ ] **Step 4:** 跑测试 + typecheck，Expected：PASS。
- [ ] **Step 5:** Commit：`git add -A && git commit -m "feat: port Baritone goals with worker-safe codecs"`。

### Task 7: 缓存模块 + WorldData/WorldProvider（2-bit 区块、区域文件、航点集合）

**Files:**
- Create: `src/cache/CachedChunk.ts`, `CachedRegion.ts`, `CachedWorld.ts`, `ChunkPacker.ts`, `CacheFiles.ts`, `WorldData.ts`, `WorldProvider.ts`, `WaypointCollection.ts`, `src/api/cache/Waypoint.ts`, `IWaypoint.ts`, `IWaypointCollection.ts`
- Test: `test/cache/cachedRegion.test.ts`, `cachedChunkHeightMap.test.ts`, `cacheFiles.test.ts`, `waypoint.test.ts`, `chunkPacker.test.ts`（移植 `reference/baritone/src/test/java/baritone/cache/*.java` 与 `api/cache/WaypointTest.java`）

**Interfaces:**
- Consumes: `BlockState`/`Blocks`/`BlockSemantics.getPathingBlockType`（Task 4）、`LoadedChunkSource`/`ChunkSnapshot`（Task 5）、`ICachedWorld`/`IWorldData` 接口（Task 5）。
- Produces: 与上游同名的类与 API：`CachedChunk`（2-bit 数组 + 高度图 + `getLocationsOf` 索引数据）、`CachedRegion`（region 文件读写、`getBlock(x,y,z)` 返回我们 `BlockState` 或 null、`isCached`、`getChunk`、`packChunk`）、`CachedWorld`（`queueForPacking(snapshot)`、`getRegion`、`getLocationsOf`、`save`、`getCachedChunk`、`ifWorldLoaded` 由 WorldProvider 负责）、`ChunkPacker.packChunk(snapshot: ChunkSnapshot, dimension: DimensionInfo): CachedChunk`、`CacheFiles.moveIntoPlace`、`WorldData`（`cache` + `waypoints` + `directory`）、`WorldProvider`（`initWorld({ serverKey, dimensionName, dimensionHeight, minY, dataDir })`、`closeWorld()`、`ifWorldLoaded`、`getCurrentWorld`）、`WaypointCollection`（按名字/标签读写文件）。`DimensionInfo` 定义在 `src/cache/DimensionInfo.ts`：`{ name: 'overworld'|'nether'|'end', logicalHeight: number, minY: number }`，目录名按上游：`<dataDir>/<serverKey>/<namespace>/<path>_<logicalHeight>/cache|waypoints`（1.21.4 overworld: `minecraft/overworld_384`）。
- 区块打包输入是 `ChunkSnapshot`（Task 5 契约）——“加载区块 → snapshot”由 Task 15 的世界桥负责，本任务不做 mineflayer 依赖。

- [ ] **Step 1:** 写失败测试：移植 `CachedRegionTest`/`CachedChunkHeightMapTest`/`CacheFilesTest`/`WaypointTest`（block 状态用 `BlockState.fromName` 构造）；`chunkPacker.test.ts` 构造小区域快照断言 2-bit 类型与高度图；`cachedWorld.test.ts` 断言 `queueForPacking` 后 `getLocationsOf` 能查到跟踪方块（放一个 chest）。
- [ ] **Step 2:** 跑测试，Expected：FAIL。
- [ ] **Step 3:** 移植 `reference/baritone/src/main/java/baritone/cache/*.java` 与 `src/api/java/baritone/api/cache/Waypoint.java`（文件路径参数化，不依赖 Minecraft 目录；`Baritone.getExecutor()` 的异步打包在本任务里先由调用方同步触发 `runPacker()` 或小步定时器，worker 接入在 Task 18）。
- [ ] **Step 4:** 跑测试 + typecheck，Expected：PASS。
- [ ] **Step 5:** Commit：`git add -A && git commit -m "feat: port Baritone chunk/region cache and waypoints"`。

### Task 8: Elytra 下界寻路纯算法移植（独立，提前并行）

**Files:**
- Create: `src/process/elytra/pathfinder/`（`NetherPathfinder.ts`, `ChunkGeneratorHell.ts`, `Raytracer.ts`, `PathFinder.ts`, `Chunk.ts`, `BaritoneRegion.ts`, `BinaryHeapOpenSet.ts`, `PathNode.ts`, `PathSegment.ts`, `NodePos.ts`, `Size.ts`, `NoiseGeneratorImproved.ts`, `NoiseGeneratorOctaves.ts`, `BaritoneRegion.ts`, `package-info` 注释不移植）
- Test: `test/process/elytra/pathfinder/`（移植 `reference/baritone/src/test/java/baritone/process/elytra/pathfinder/` 的 `ChunkTest`、`RaytraceTest`、`ChunkGeneratorTest`、`PathFindTest`、`BaritoneRegionTest`、`DegenerateRaysTest`、`CancelTest`、`OpenSets` 等；`Oracle.java`/`Bench.java` 不移植）

**Interfaces:**
- 仅内部接口，无跨任务契约；`NetherPathfinder` 类/方法名照 `reference/baritone/src/main/java/baritone/process/elytra/pathfinder/NetherPathfinder.java`（`NetherPathfinderContext`/`ElytraBehavior` 不在本任务范围，Phase 4 接入）。
- Consumes: 无（可完全独立于 Batch 0 之外，但等 Task 1 的脚手架完成后在 worktree 中开工）。

- [ ] **Step 1:** 写失败测试：把上游测试里的期望数值原样搬过来（这些测试是上游对照原生库得到的 ground truth）。
- [ ] **Step 2:** 跑测试，Expected：FAIL。
- [ ] **Step 3:** 逐个移植 `reference/baritone/src/main/java/baritone/process/elytra/pathfinder/*.java`（纯 Java 算法，无 Minecraft 客户端依赖；Chunk 的字节布局与 hash 保持逐位一致）。
- [ ] **Step 4:** 跑测试 + typecheck，Expected：PASS。
- [ ] **Step 5:** Commit：`git add -A && git commit -m "feat: port nether elytra pathfinder (pure TS)"`。

### Task 9: E2E 台架（本地 1.21.4 服务端 + mineflayer 客户端）

**Files:**
- Create: `e2e/harness/server.ts`、`e2e/harness/bot.ts`、`e2e/harness/scenario.ts`、`e2e/smoke.test.ts`、`e2e/.runtime/`（gitignored）
- Test/验证：`npm run e2e -- e2e/smoke.test.ts` 或 vitest 跑 e2e 配置

**Interfaces:**
- Produces: `ServerHarness.start({ version: '1.21.4', port?: number, levelType?: string, properties?: Record<string,string> }) → { port, sendCommand(cmd: string): void, waitForConsoleLine(re: RegExp): Promise<string>, stop(): Promise<void> }`；`BotHarness.connect({ port, username?, version: '1.21.4' }) → mineflayer.Bot`（离线模式、等待 spawn 与区块加载）；`runScenario(name, fn)`。
- 服务器下载：Mojang version manifest（`https://piston-meta.mojang.com/mc/game/version_manifest_v2.json` → 1.21.4 的 `server.url`）缓存到 `e2e/.runtime/server/1.21.4/server.jar`；自动写 `eula=true`；`server.properties`：`online-mode=false`、`enforce-secure-profile=false`、`level-type=minecraft:flat`（可覆盖）、`spawn-protection=0`、`view-distance=8`、`simulation-distance=8`、`port`、`difficulty=normal`；用 `java -Xms512M -Xmx1G -jar server.jar nogui` 启动；等 `Done (` 行；`sendCommand` 写 stdin；`stop()` 发 `stop` 并等退出。
- 用 `spawn('java', ..., { cwd, stdio: ['pipe','pipe','pipe'] })`；不依赖 RCON。

- [ ] **Step 1:** 写 `e2e/smoke.test.ts`：启动服务器 → mineflayer bot 加入（离线用户名 `BaritoneMFTest`）→ 收到 spawn → `server.sendCommand('setblock 0 100 0 stone')` → 断言 bot 等待区块后在附近看到方块；停止服务器。
- [ ] **Step 2:** 运行，Expected：FAIL（脚本不存在）。
- [ ] **Step 3:** 实现台架（注意：首次下载需网络；服务器进程必须用 `child_process.spawn` 并在 finally 里 stop，避免残留；`process.on('exit')` 兜底 kill）。
- [ ] **Step 4:** 运行，Expected：PASS（能启动、能连上、能发指令）。
- [ ] **Step 5:** Commit：`git add -A && git commit -m "test: add local 1.21.4 server + mineflayer e2e harness"`。

### Task 10: 命令系统核心 + Phase 1 命令

**Files:**
- Create: `src/command/manager/CommandManager.ts`, `src/command/argparser/ArgParser.ts`, `src/command/argument/ArgConsumer.ts`, `src/command/Command.ts`, `src/api/command/ICommand.ts`, `ICommandManager.ts`, `ICommandSystem.ts`, `src/api/command/exception/*.ts`（移植异常类），`src/command/datatypes/`（Phase 1 需要的：Block/RelativeBlockPos/RelativeCoordinate/RelativeGoal/RelativeGoalBlock/RelativeGoalXZ/RelativeGoalYLevel/RelativeFile?/ForDirection 等，按命令实际用到的类型），`src/command/defaults/`（`GotoCommand.ts`、`GoalCommand.ts`、`PathCommand.ts`、`ETACommand.ts`、`ExecutionControlCommands.ts`、`SetCommand.ts`、`HelpCommand.ts`、`VersionCommand.ts`、`ForceCancelCommand.ts`、`ProcCommand.ts`、`CommandAlias.ts`? 别名表照上游），`src/command/registry/Registry.ts`
- Test: `test/command/argParser.test.ts`, `commandManager.test.ts`

**Interfaces:**
- Consumes: `Settings`/`SettingsUtil`（Task 3）、`Goal` 类（Task 6）、`IBaritone` 接口的最小集合（本任务定义 `CommandSource`/`IBaritoneCommandHost` 接口，Task 18 的 `Baritone` 实现之；具体用 `getPathingBehavior()`（`getCurrent`, `getGoal`, `isPathing`, `getInProgress`）、`getCustomGoalProcess()`（`setGoalAndPath`, `getGoal`）、`getCommandManager()`、`getPlayerContext()`（`playerFeet`, `playerRotations`）、`settings()`、`logDirect`/`logNotification` 的 logger 接口——按 `reference/baritone/src/api/java/baritone/api/command/*.java` 与各命令源码实际调用面定义）。
- Produces: `CommandManager.execute(input: string): ICommand | null`、`executeArgs(args: string[])`; 命令注册表与 datatype 注册；`ICommand`/`ICommandManager`/异常类型；`ArgParser` 语义（引号、转义、`@` 文件、`$` 变量等照上游）；命令输出走注入的 `logDirect(text)` 回调。
- 只实现 Phase 1 命令；其余 20+ 条在 Phase 2 计划补，但 CommandManager/注册表要支持后续加。

- [ ] **Step 1:** 写失败测试 `argParser.test.ts`（引号/转义/多余参数/缺参数异常消息）与 `commandManager.test.ts`（用假 host：`#goto 1 64 2` 调到 `CustomGoalProcess.setGoalAndPath`，相对坐标 `~ ~ ~` 解析、`set allowParkour true` 改设置并保存、未知命令提示、别名、`help` 列出命令）。
- [ ] **Step 2:** 跑测试，Expected：FAIL。
- [ ] **Step 3:** 移植 `reference/baritone/src/main/java/baritone/command/**` 与 `src/api/java/baritone/api/command/**` 的 Phase 1 部分；命令语法与提示文本照抄；`render` 命令在 Phase 2/收尾，不在本任务。
- [ ] **Step 4:** 跑测试 + typecheck，Expected：PASS。
- [ ] **Step 5:** Commit：`git add -A && git commit -m "feat: port command system and phase-1 commands"`。

---

## Batch 2（并行）

### Task 11: 移动基础层（ActionCosts / MovementHelper / CalculationContext / Movement / MovementState / Moves + 工具集）

**Files:**
- Create: `src/api/pathing/movement/ActionCosts.ts`, `MovementStatus.ts`, `IMovement.ts`, `src/pathing/movement/ActionCosts.ts`?（ActionCosts 在上游位于 `api/.../movement/ActionCosts.java`，放 `src/api/pathing/movement/ActionCosts.ts`）
- Create: `src/pathing/movement/MovementHelper.ts`, `CalculationContext.ts`, `Movement.ts`, `MovementState.ts`, `Moves.ts`, `src/pathing/precompute/PrecomputedData.ts`, `Ternary.ts`
- Create: `src/utils/ToolSet.ts`, `VecUtils.ts`, `RotationUtils.ts`, `RayTraceUtils.ts`, `BetterWorldBorder.ts`, `src/utils/pathing/Favoring.ts`, `MutableMoveResult.ts`, `src/api/utils/Entity.ts`?（若需要，定义 `PlayerLike`/`EntityLike` 接口供上游代码使用——定义在 `src/utils/PlayerLike.ts`，Task 15 实现）
- Create: `src/pathing/movement/movements/` 8 个类的**文件占位由 Task 13 写**；`Moves.ts` 按契约引用 `./movements/MovementXxx.js` 的静态 `cost` 与构造器（Task 13 的接口见下）。
- Test: `test/pathing/movement/actionCosts.test.ts`（移植 `ActionCostsTest`）、`waterloggedSolidTop.test.ts`（移植，改用 `BlockSemantics`/`MovementHelper` 的最终实现）、`test/utils/rotationUtils.test.ts` 等

**Interfaces:**
- Produces（Task 12/13/14/18 依赖，签名照上游）：
  - `ActionCosts` 常量（`WALK_ONE_BLOCK_COST` 等全部，`COST_INF` 等）。
  - `MovementHelper`：全部静态方法按 `MovementHelper.java` 移植（`canWalkThrough(bsi, x,y,z)`、`canWalkOn(bsi, x,y,z, state?)`、`avoidWalkingInto(state)`、`isWater`/`isLava`/`isBlockNormalCube`/`fullyPassable`/`isClimbable`/`isDoor`/`isGate`/`isBottomSlab`/`isWaterloggedSolidTop`... 以及带 `CalculationContext` 的重载）；接收 `BlockState`/`BlockStateInterface`/`CalculationContext`。
  - `CalculationContext`：构造 `(baritone, forUseOnAnotherThread = false)`，快照 settings 到 public 字段（`allowBreak`、`allowPlace`、`allowParkour`、`allowParkourPlace`、`allowSprint`、`canSprint`、`allowDiagonalAscend`、`allowDiagonalDescend`、`allowDownward`、`minFallHeight`、`maxFallHeightNoWater`、`maxFallHeightBucket`、`hasWaterBucket`、`hasThrowaway`、`placeBlockCost`、`breakBlockAdditionalCost`、`backtrackCostFavoringCoefficient`、`jumpPenalty`、`frostWalker`、`waterWalkSpeed`、`allowWalkOnMagmaBlocks`、`minY`、`maxY`、`precomputedData`、`worldBorder`、`bsi`、`toolSet`... 逐项照 `CalculationContext.java` 字段），方法 `get(x,y,z): BlockState`、`getMiningDurationTicks(state, x, y, z, includeFalling): number`、`canPlace`、`hasThrowaway` 等全部照搬；`claimSearchCaches()/releaseSearchCaches()`。
  - `Movement` 抽象基类：`MAIN` 常量、`calculateCost(context): number`、`getCost(context)`、`recalculateCost`、`update(): MovementStatus`、`updateState(state)`、`prepared(state)`、`safeToCancel()`、`reset()`、`resetBlockCache()`、`toBreak(bsi)`/`toPlace(bsi)`/`toWalkInto(bsi)`、`getSrc()/getDest()/getDirection()`、`calculatedWhileLoaded()`、`checkLoadedChunk(context)`；子类必须实现 `calculateCost`、`calculateValidPositions`、`updateState` 等（照上游抽象成员）。
  - `MovementState`：`setStatus`、`getStatus`、`setInput(input, forced)`、`clearKeys`、`setTarget`、`getTarget` 等 + `MovementStatus` 枚举（照上游）。
  - `Moves`：`Moves.values()` 返回 22 个值（顺序照 `Moves.java`）；每项有 `xOffset/yOffset/zOffset/dynamicXZ/dynamicY`、`apply(context,x,y,z,result)`、`apply0(context,src)`、`cost(context,x,y,z)`。
  - `PlayerLike` 接口：`position(): {x,y,z}`、`getDeltaMovement()`、`onGround()`、`isInWater()`、`isInLava()`、`isSwimming()`、`isUnderWater()`、`isFallFlying()`、`isSprinting()`、`setSprinting(b)`、`getEyeHeight()`、`getYRot()/getXRot()/setYRot()/setXRot()`、`getAirSupply()/getMaxAirSupply()`、`getFoodLevel()`、`hasEffect(name)`、`getAttributeValue(name)`、`onClimbable()`、`isInWall()`、`isHandsBusy()`、`swing()`、`getItemInHand()`、`getInventory()`、`getAbilities()`、`getBoundingBox()`（照 `BaritonePlayerContext`/上游调用面补齐；Task 15 用 bot 数据实现）。
  - `ToolSet`：构造 `(player: PlayerLike, registry?: ...)`，`getBestTool(blockState)`、`getToolSet()` 等照 `ToolSet.java`（用 prismarine-block 的 `digTime`/`canHarvest` 计算挖掘时间，附魔/效果处理照上游）。
  - `RotationUtils`：`reachable(ctx, pos, reachDistance)`（返回 `Rotation | null`）、`calcRotationFromVec3d(head, pos, current)`、`rayTrace` 等；`RayTraceUtils`：`rayTraceTowards(ctx, rotation, reachDistance)` 返回方块命中；`VecUtils.getBlockPosCenter`；`BetterWorldBorder`（接口来自 Task 15 的 `worldBorder` 数据）；`Favoring`（回溯代价优待）；`MutableMoveResult`。
- Consumes: Task 2、Task 4、Task 5、Task 3；`IPlayerContext` 接口（`src/api/utils/IPlayerContext.ts`——把上游接口里 Minecraft 类型换成我们的 `PlayerLike`/`LoadedChunkSource`，在 Task 11 定义，Task 15 实现）。

- [ ] **Step 1:** 写失败测试：移植 `ActionCostsTest`（4097 项、容差断言照抄）、`WaterloggedSolidTopTest`、`ToolSet`/挖掘时间抽样、`Favoring` 与 `MutableMoveResult` 的最小测试。
- [ ] **Step 2:** 跑测试，Expected：FAIL。
- [ ] **Step 3:** 按 `reference/baritone/src/main/java/baritone/pathing/movement/*.java` 逐文件移植（`MovementHelper` 的方块判断全部走 `BlockState` 属性/形状谓词；`instanceof XxxBlock` → `BlockSemantics` 对应谓词；`state.getValue(BlockStateProperties.XXX)` → `state.getValue('xxx')`）；`precompute/` 两个文件照搬；`ToolSet` 用 `prismarine-block` 的 `digTime(heldItemType, creative, inWater, notOnGround, enchantments, effects)`。
- [ ] **Step 4:** 跑测试 + typecheck（此时 `Moves.ts` 依赖的 8 个 movement 文件由 Task 13 并行提供；若尚未合并，先让 `Moves.ts` 不在 `tsc` 范围内用 `// @ts-expect-error` 占位是不允许的——与集成者约定在 Task 13 合并后统一 typecheck；本任务测试只运行不依赖 Movements 的部分）。Expected：本任务测试 PASS。
- [ ] **Step 5:** Commit：`git add -A && git commit -m "feat: port movement foundations (helper, calc context, moves, utilities)"`。

### Task 12: A* 路径计算（calc + openset）

**Files:**
- Create: `src/pathing/calc/AbstractNodeCostSearch.ts`, `AStarPathFinder.ts`, `PathNode.ts`, `Path.ts`, `IPath.ts`, `IPathFinder.ts`, `src/pathing/calc/openset/IOpenSet.ts`, `BinaryHeapOpenSet.ts`, `LinkedListOpenSet.ts`, `src/utils/pathing/PathingBlockType.ts`?（Task 4 已建）
- Test: `test/pathing/calc/openSets.test.ts`（移植 `OpenSetsTest`）、`astar.test.ts`（用假 `Moves`/`Movement` 的最短路径测试——按 `AbstractNodeCostSearch`/`AStarPathFinder` 的上游行为：分段返回、`bestPathSoFar`、`cancel`、incremental cost backoff）

**Interfaces:**
- Consumes: `Goal`（Task 6 契约）、`Moves`/`Movement`/`CalculationContext`/`MutableMoveResult`/`Favoring`（Task 11 契约）、`PathingBlockType`（Task 4）、`IWorldData`（Task 5）。
- Produces: `IPath`（`positions(): BetterBlockPos[]`、`movements(): IMovement[]`、`getSrc/getDest/getGoal/getNumNodesConsidered/getLength` 等照上游）、`PathNode`（`x,y,z,g,h,combinedCost,parent,isOpen,heapPosition,isClosed,costMalus` 等照上游）、`IOpenSet`、`BinaryHeapOpenSet`、`LinkedListOpenSet`、`AbstractNodeCostSearch`（`calculate(primaryTimeoutMS, failureTimeoutMS): PathCalculationResult`、`bestPathSoFar(): IPath | null`、`cancel()`、`getStart()`、`getGoal()`、`isFinished()`、result 字段等照上游）、`AStarPathFinder`、`PathCalculationResult`（`src/api/utils/PathCalculationResult.ts`，Type：SUCCESS/PARTIAL/FAILURE/CANCELLATION/EXCEPTION，照上游）。

- [ ] **Step 1:** 写失败测试：`openSets.test.ts` 照 `OpenSetsTest` 的随机/参数化断言（插入、decrease-key、removeLowest 与 LinkedListOpenSet 结果一致）；`astar.test.ts` 用内存假 `Moves`（平地成本 1、斜走 √2 之类）验证最优路径、`partial` 分段、超时失败、`cancel()` 立即结束、`bestPathSoFar`。
- [ ] **Step 2:** 跑测试，Expected：FAIL。
- [ ] **Step 3:** 移植 `reference/baritone/src/main/java/baritone/pathing/calc/**`（`AbstractNodeCostSearch` 的 incremental cost backoff、最小改进阈值、`combineBestSoFar`、`bestPathSoFar` 核心逻辑；`AStarPathFinder` 的 22 方向扩展、`COST_INF` 跳过、`canWalk` 前置检查等；`PathNode` 用数值坐标而非 BlockPos 对象以保性能，接口字段名照上游）。
- [ ] **Step 4:** 跑测试 + typecheck（`Moves` 接口来自 Task 11 契约；若 Task 11 尚未合并，可先按契约中的 `Moves` 接口类型写，集成时验证）。Expected：PASS。
- [ ] **Step 5:** Commit：`git add -A && git commit -m "feat: port A* pathfinding calc and open sets"`。

### Task 13: 八种 Movement 类

**Files:**
- Create: `src/pathing/movement/movements/MovementTraverse.ts`, `MovementAscend.ts`, `MovementDescend.ts`, `MovementDiagonal.ts`, `MovementDownward.ts`, `MovementFall.ts`, `MovementParkour.ts`, `MovementPillar.ts`
- Test: `test/pathing/movement/movements/*.test.ts`（用内存 `LoadedChunkSource`/假 `CalculationContext` 构造方块场景，对照上游常量与可走/不可走判定；至少覆盖：平地 traverse、上台阶 ascend、下落 fall 安全/危险、跑酷 2–4 格、pillar 放置、diagonal 斜角判定）

**Interfaces:**
- Consumes: Task 11 的 `Movement`/`MovementHelper`/`CalculationContext`/`MutableMoveResult`/`ActionCosts`/`Moves`（Moves 由 Task 11 写，引用本任务的类名与静态 `cost` 方法：每个类的公开静态 `cost(context, x, y, z, ..., res: MutableMoveResult)` 与构造器签名照对应 Java 文件；`MovementParkour.cost(context, src, dir)` 返回 Movement 的重载照抄）。
- Produces: 8 个类，`calculateCost`、`calculateValidPositions`、`updateState`、`safeToCancel` 等覆盖上游实现；`getDirection()` 等继承自基类。

- [ ] **Step 1:** 写失败测试（每个移动至少一个正例 + 一个负例；对照上游 `cost` 的数值：如平走 4.6328?——以 `ActionCosts.java` 常量为准，测试引用 `ActionCosts.WALK_ONE_BLOCK_COST` 而不是硬编码魔数，跑酷跳跃次数用 `ActionCosts.JUMP_ONE_BLOCK_COST`）。
- [ ] **Step 2:** 跑测试，Expected：FAIL。
- [ ] **Step 3:** 逐文件移植 `reference/baritone/src/main/java/baritone/pathing/movement/movements/*.java`（含 `MovementParkour` 的 `cost` 静态重载、`MovementFall` 的水桶逻辑、`MovementPillar` 的放置位置与 `updateState`）。
- [ ] **Step 4:** 跑测试 + typecheck，Expected：PASS。
- [ ] **Step 5:** Commit：`git add -A && git commit -m "feat: port 8 Baritone movement types"`。

### Task 14: PathExecutor + SprintJump + SplicedPath/CutoffPath

**Files:**
- Create: `src/pathing/path/PathExecutor.ts`, `SplicedPath.ts`, `CutoffPath.ts`, `SprintJump.ts`, `src/api/pathing/path/IPathExecutor.ts`, `src/api/event/events/PathEvent.ts`?（Task 2 已建）
- Test: `test/pathing/path/sprintJump.test.ts`（移植 `SprintJumpTest` 全部断言）、`splicedPath.test.ts`、`pathExecutor.test.ts`（用假 `IPathingBehavior`/动作记录器验证 `onTick` 状态机、失败、完成、`trySplice`、`snipsnapifpossible`）

**Interfaces:**
- Consumes: `IPath`/`Path`（Task 12）、`Movement`/`Moves`/`MovementState`/`MovementStatus`（Task 11、13）、`IPlayerContext`（Task 11 定义、Task 15 实现）、`Input`（`src/api/utils/input/Input.ts`，Task 16 需要；Task 14 用到的 input 常量在 `MovementState` 里）。
- Produces: `PathExecutor` 构造 `(behavior: IPathingBehavior, path: IPath)`；方法 `onTick(): boolean`、`failed()`、`finished()`、`getPath()`、`getPosition()`、`isSprinting()`、`trySplice(next: PathExecutor | null): PathExecutor | null`、`snipsnapifpossible()`、`onTick` 内处理 InputOverrideHandler / LookBehavior / 点击等（照上游 `PathExecutor.java`）；`SprintJump` 类与 `SprintJumpTest` 中引用的 API（`plan(ctx, path, pathPosition)`、`jump(...)`、`safe(...)`、`Landing`）。
- 注意：`PathExecutor` 上游直接调用 `baritone.getPathingBehavior()`、`ctx.player()` 等，本任务通过构造注入的 `IPathingBehavior` 接口（含 `getBaritone()`/`getPath()` 等）访问；接口定义参照上游 `IPathingBehavior`，Task 18 提供实现。

- [ ] **Step 1:** 写失败测试：`SprintJumpTest` 逐条移植（`fullSendOnFlatGround`、`stepsAndHills`、`brakesOntoTheFirstStepOfAHill`、`setsUpTheNextHopToPopAStep`）；`pathExecutor.test.ts` 假世界 + 假 context 验证一个两段路径的执行/完成与失败分支。
- [ ] **Step 2:** 跑测试，Expected：FAIL。
- [ ] **Step 3:** 移植 `reference/baritone/src/main/java/baritone/pathing/path/*.java` 与 `SprintJump.java`（常量逐字照抄：1.21.4 `GROUND_FRICTION` 等）。
- [ ] **Step 4:** 跑测试 + typecheck，Expected：PASS。
- [ ] **Step 5:** Commit：`git add -A && git commit -m "feat: port PathExecutor, SpriteJump and path splicing"`。

### Task 15: 适配层 A——玩家上下文、控制器与世界桥

**Files:**
- Create: `src/mineflayer/player.ts`（`PlayerLike` 的 mineflayer 实现）、`MineflayerPlayerContext.ts`、`MineflayerPlayerController.ts`、`worldBridge.ts`（`ChunkSnapshot` 采集、加载区块 `LoadedChunkSource`、blockUpdate/chunk 事件数据）、`packets.ts`（1.21.4 包辅助）、`src/utils/PlayerLike.ts`?（Task 11 定义接口，本任务实现）
- Test: `test/mineflayer/worldBridge.test.ts`、`test/mineflayer/playerContext.test.ts`、`test/mineflayer/controller.test.ts`（假 bot / mock client 记录发包）

**Interfaces:**
- Consumes: `LoadedChunkSource`/`ChunkSnapshot`（Task 5）、`BlockState`/`BlockStateRegistry`（Task 4）、`IPlayerContext`/`IPlayerController`/`PlayerLike`（见 Task 11 与上游 `IPlayerContext.java`/`IPlayerController.java`）。
- Produces:
  - `MineflayerPlayerContext` 构造 `(baritone)`，实现 `IPlayerContext`：`player()`、`playerController()`、`playerFeet()`（含台阶特判 + `y+0.1251`）、`playerHead()`、`playerMotion()`、`playerRotations()`、`viewerPos()`、`entities()`（`Object.values(bot.entities)`）、`objectMouseOver()`（调用 `RayTraceUtils` 用真实旋转与眼高）、`getSelectedBlock()`、`isLookingAt(pos)`、`world()`/`worldData()` 等价物（`LoadedChunkSource` + `IWorldData`）。
  - `MineflayerPlayerController` 实现 `IPlayerController`：`onPlayerDamageBlock(pos, direction)`/`clickBlock(pos, face)`/`hasBrokenBlock()`/`resetBlockRemoving()`/`setHittingBlock(bool)`/`syncHeldItem()`/`processRightClickBlock(...)`/`processRightClick(...)`/`windowClick(...)`/`getGameType()`/`getBlockReachDistance()`（上游默认 4.5/5.0 与 `blockReachDistance` 设置）——用 `bot._client.write('block_dig'|'use_item_on'|'use_item'|'window_click'|'held_item_slot' ...)` 按 1.21.4 协议字段实现挖/放/交互状态机（移植 vanilla `MultiPlayerGameMode` 的 continueDestroyBlock/startDestroyBlock/stopDestroyBlock/sameDestroyTarget/destroyProgress 等；挖掘时间用 prismarine-block `digTime`）；同时维护 `sequence` 序号与 `predicted` 状态。
  - `worldBridge`：`createLoadedChunkSource(bot): LoadedChunkSource`（从 `bot.world.getColumn(cx,cz)` + `column.getBlockStateId(vec3)` 读，注意 `bot.game.minY`/`bot.game.height`）；`captureChunk(bot, cx, cz): ChunkSnapshot | null`（按契约布局）；`blockUpdateToEvent(oldBlock,newBlock)`、`chunkEvent(point, type)` 等转换函数；`worldBorderTracker` 数据（监听 `bot._client.on('world_border_*')`，供 Task 17/Task 11 `BetterWorldBorder` 用——先提供接口与基本字段）。
  - `packets.ts`：1.21.4 发包封装与协议字段常量。

- [ ] **Step 1:** 写失败测试：用 fake bot（`{ entity, world: { getColumn }, registry, game: { minY:-64, height:384 }, _client: { write: spy } }`）验证 `captureChunk` 布局、`playerFeet` 台阶处理、`objectMouseOver` 命中、控制器发包序列。
- [ ] **Step 2:** 跑测试，Expected：FAIL。
- [ ] **Step 3:** 实现适配层（对照 `reference/baritone/src/main/java/baritone/utils/player/*.java` 与 `reference/mineflayer/lib/plugins/digging.js`、`generic_place.js`、`physics.js` 的包用法；1.21.4 包名以 `minecraft-data` 的 protocol 为准：`block_dig`、`use_item_on`（含 `sequence`/`hit` 字段）、`use_item`、`window_click`、`held_item_slot`）。
- [ ] **Step 4:** 跑测试 + typecheck，Expected：PASS。
- [ ] **Step 5:** Commit：`git add -A && git commit -m "feat: add mineflayer player context, controller and world bridge"`。

### Task 16: 适配层 B——视角、输入、挖掘/放置助手与物理扩展

**Files:**
- Create: `src/utils/InputOverrideHandler.ts`, `IInputOverrideHandler.ts`、`src/api/utils/input/Input.ts`、`src/utils/BlockBreakHelper.ts`, `BlockPlaceHelper.ts`
- Create: `src/behavior/LookBehavior.ts`（含 `AimProcessor`/`AbstractAimProcessor`/`ForkableRandom`）、`src/mineflayer/physicsExtension.ts`、`src/mineflayer/tickDriver.ts`
- Test: `test/behavior/lookBehavior.test.ts`、`test/utils/inputOverrideHandler.test.ts`、`test/mineflayer/physicsExtension.test.ts`

**Interfaces:**
- Consumes: Task 2 事件（`TickEvent`、`PlayerUpdateEvent`、`PlayerRotationMoveEvent`）、Task 3 设置、Task 15 的 `PlayerLike`/`IPlayerController`（`swing`/`onPlayerDamageBlock` 等）、`IPlayerContext`（Task 11 定义）。
- Produces:
  - `Input` 枚举（9 个值照 `Input.java`），`InputOverrideHandler`（`isInputForcedDown`、`setInputForceState`、`clearAllKeys`、`onTick`（在 `TickEvent(IN)` 时调用 `BlockBreakHelper.tick`/`BlockPlaceHelper.tick`；`inControl()` 判断照上游）；它把强制输入应用到 `bot` 的 `controlState` 与视角/动作——具体：`setControlState` 只写 Baritone 拥有的键，`clearAllKeys`/停止时只清自己设过的；`tick` 里仅在 `inControl()` 时驱动控制状态。
  - `LookBehavior` 完整移植（AimProcessor 的鼠标网格数学、`randomLooking`/`randomLooking113` 的 `ForkableRandom`、`smoothLook` 缓冲、`Target.Mode` 解析）：
    - `updateTarget(rotation, blockInteract)`、`getAimProcessor()`、`getEffectiveRotation()`、`onTick`、`onPlayerUpdate`（PRE/POST 合并处理）、`onPlayerRotationMove`（移动方向覆写入口）。
    - `src/mineflayer/physicsExtension.ts`：`installPhysicsExtension(bot, lookTargetProvider)`：包装 `bot.physics.simulatePlayer`，在每次模拟前把 `state.yaw/pitch` 改成当前 tick 的目标旋转（等效 `RotationMoveEvent`），并按 `Target.Mode` 操作 `bot.entity.yaw/pitch`（CLIENT/SERVER 发目标、SERVER 在 `physicsTick` 末尾用 `process.nextTick` 恢复原值、NONE 不动；`smoothLook` 平滑写回）；**游泳状态补齐**：在模拟前/后按 1.21.4 原版规则维护 `bot.entity.isSwimming`（冲刺游泳状态机：水中 + 冲刺 + 前进 → 趴下；眼睛出水/浮上/落地取消等；参照 Baritone Movement.java 里的 `shouldSwim`/水线语义与 vanilla `LivingEntity.updateSwimming`/`Player.updatePlayerPose` 规则）与眼高/姿态（`player.getEyeHeight()` 按姿态 0.4/1.27/1.62），让 Baritone 的游泳逻辑有数据可用；同时暴露 `physicsExtension` 给 `LookBehavior` 注入目标。
  - `tickDriver`：提供 `installTickDriver(baritone, bot)`，按设计文档 6.2 的固定顺序在 `bot.on('physicsTick')` 里驱动事件（`TickEvent IN` → dispatch → `PathingControlManager.preTick` → `PathingBehavior.onTick` → 各 Behavior `onTick` → `PathingControlManager.postTick` → `TickEvent OUT`），把 mineflayer 的物理 tick、视角/输入输出、`physicsUpdated` 连接起来。
  - `BlockBreakHelper`/`BlockPlaceHelper` 按上游移植（调用 `ctx.playerController()` 与 `ctx.objectMouseOver()`）。

- [ ] **Step 1:** 写失败测试：`lookBehavior.test.ts`（AimProcessor 的 0.15° 网格量化：给定 prev/target 断言输出 yaw/pitch；`randomLooking=0` 时确定；`Target.Mode` 解析对 `freeLook`/`antiCheatCompatibility`/`blockFreeLook`/`elytraFreeLook`/游泳/鞘翅的组合）；`inputOverrideHandler.test.ts`（强制输入 → controlState 只在 inControl 时生效；停止只清自己设过的键）；`physicsExtension.test.ts`（用 fake `bot.physics.simulatePlayer` 断言 state.yaw 被改成目标；NONE 模式 `bot.entity.yaw` 不变但 state.yaw 变；SERVER 模式包发出后实体 yaw 恢复；游泳状态：把测试 bot 放进水里 + sprint + forward → `isSwimming` 为 true）。
- [ ] **Step 2:** 跑测试，Expected：FAIL。
- [ ] **Step 3:** 移植/实现（`LookBehavior.java`、`InputOverrideHandler.java`、`BlockBreakHelper.java`、`BlockPlaceHelper.java`、`Input.java`、`ForkableRandom.java`；物理扩展按 1.21.4 规则实现并加注释说明来源）。
- [ ] **Step 4:** 跑测试 + typecheck，Expected：PASS。
- [ ] **Step 5:** Commit：`git add -A && git commit -m "feat: port look/input behaviors and add physics extension"`。

### Task 17: 适配层 C——插件入口、事件桥、InventoryBehavior、WorldBorder

**Files:**
- Create: `src/mineflayer/plugin.ts`, `options.ts`, `events.ts`, `logger.ts`, `worldBorder.ts`、`src/behavior/InventoryBehavior.ts`、`src/core/BaritoneAPI.ts`?（`src/core/` 由 Task 18 负责；本任务只做插件装配与辅助，不定义 `IBaritone` 完整实现）
- Test: `test/mineflayer/plugin.test.ts`、`test/behavior/inventoryBehavior.test.ts`

**Interfaces:**
- Consumes: Task 2 事件/总线、Task 3 设置、Task 15/16 适配层、`WorldProvider`（Task 7）、`Baritone` 核心（Task 18 实现——本任务对 `IBaritone` 用接口，等 Task 18 合并后接上）。
- Produces:
  - `createBaritonePlugin(options?: { dataDir?: string; logger?: (level: string, msg: string) => void; chatControl?: boolean; workerSetupModule?: string }): Plugin` 与默认导出 `baritonePlugin: Plugin`（`(bot, botOptions) => void`，可 `bot.loadPlugin(baritonePlugin)`）；加载后 `bot.baritone`。生命周期：构造 `Baritone` 实例（Task 18）→ 注册 mineflayer 事件（`physicsTick` 由 Task 16 的 tickDriver 接管；`blockUpdate` → `BlockChangeEvent`；`chunkColumnLoad`/`chunkColumnUnload` → `ChunkEvent`；`death` → `onPlayerDeath`；`game`/`spawn`/`forcedMove`/`respawn` 维度变化 → `WorldEvent`；`heldItemChanged` → `syncHeldItem`；`chat` → 可选聊天控制）→ 首次 `spawn` 且维度已知时 `WorldProvider.initWorld`，退出时 `closeWorld` + 关闭 worker。
  - `worldBorder.ts`：监听 `bot._client.on('world_border_*')` 维护 `{ centerX, centerZ, size, ... }`。
  - `InventoryBehavior`：逐条移植 `reference/baritone/src/main/java/baritone/behavior/InventoryBehavior.java`（`hasGenericThrowaway`、`selectThrowawayForLocation`、`bestTool`、`syncHeldItem`、`moveItemsToHotbar` 的窗口点击逻辑——`windowClick` 走 Task 15 的控制器；等待/节流照上游 `ticksBetweenInventoryMoves` 等设置）。
  - `logger`：`logDirect`/`logNotification`/`logDebug` → 事件 `log` 与注入的 `logger`。
  - `events.ts`：mineflayer 事件 → `GameEventHandler` 的转换（含 `chunkColumnLoad(point)` 的坐标、`blockUpdate` 旧/新方块转 `BlockState`）。

- [ ] **Step 1:** 写失败测试：`plugin.test.ts`（fake bot 加载插件后 `bot.baritone` 存在；触发 `physicsTick` 不抛；`end` 后清理）；`inventoryBehavior.test.ts`（假 inventory：可丢弃方块统计、`hasGenericThrowaway` 判定、工具选择与上游 `bestHarvestTool` 一致）。
- [ ] **Step 2:** 跑测试，Expected：FAIL。
- [ ] **Step 3:** 实现上述适配层；与 Task 18 的 `Baritone` 类对齐接口（若 Task 18 尚未合并，用 `IBaritone` 类型占位，合并后接上）。
- [ ] **Step 4:** 跑测试 + typecheck，Expected：PASS（在 Task 18 合并后完成最终接线）。
- [ ] **Step 5:** Commit：`git add -A && git commit -m "feat: add plugin entry, event bridge and inventory behavior"`。

---

## Batch 3（集成）

### Task 18: PathingBehavior / PathingControlManager / CustomGoalProcess / worker 编排

**Files:**
- Create: `src/core/Baritone.ts`, `BaritoneProvider.ts`, `src/api/IBaritone.ts`, `IBaritoneProvider.ts`、`src/behavior/PathingBehavior.ts`、`src/utils/PathingControlManager.ts`、`src/process/CustomGoalProcess.ts`、`src/process/IBaritoneProcess.ts`、`src/api/process/PathingCommand.ts`、`PathingCommandType.ts`、`src/api/utils/player/BaritonePlayerContext`?（Task 15）、`src/worker/protocol.ts`, `pathWorker.ts`, `packerWorker.ts`, `worldMirror.ts`, `goalCodec.ts`；`src/utils/PathingClock.ts`?（不用）
- Test: `test/worker/goalCodec.test.ts`、`test/worker/worldMirror.test.ts`、`test/worker/pathWorker.test.ts`、`test/process/customGoalProcess.test.ts`、`test/behavior/pathingBehavior.test.ts`

**Interfaces:**
- Consumes: 前面所有任务（Goal/cache/calc/movements/PathExecutor/adapters/Look/Input/Inventory/Settings/events）。
- Produces:
  - `Baritone`（实现 `IBaritone`，构造 `(bot, options)`）与 `BaritoneProvider`：注册 behaviors 顺序照上游（Look、Pathing、Inventory、InputOverride、Waypoint（若启用））、processes（Phase 1：CustomGoal）；`settings()`；`getPathingBehavior()` 等 getter；日志通道；`shutdown()`。
  - `PathingBehavior` 逐条移植（`PathingBehavior.java`：`onTick` 调度、`current`/`next`、`findPathInNewThread` → 改成向 pathWorker 发请求、结果回主线程后走同样的 `synchronized pathPlanLock/pathCalcLock` 状态机、`trySplice`、`tickPath`、`pauseRequestedLastTick`、`cancelEverything`、`secretInternalSetGoalAndPath`、`createPathfinder` 的 `GoalXZ` 简化、`estimatedTicksToGoal`、`pathStart` 的 off-edge/坠落处理）。
  - `PathingControlManager` 逐条移植（含 `PathingCommand` 全部类型、`preTick`/`postTick` 的 revalidate/cancel 逻辑、process 优先级）。
  - `CustomGoalProcess` 逐条移植（`setGoal`/`setGoalAndPath`/`getGoal`/`onTick` 返回 `PathingCommand`）。
  - **Worker 协议**：`pathWorker` 常驻；消息类型：`init`（version/registry 静态）、`chunkLoad`（`{cx,cz,minY,height,states: Uint16Array}` transferable）、`chunkUnload`、`blockUpdate`、`cacheChunk`（2-bit 数据）、`search`（`{id, start, goal: GoalJSON, context: CalculationContextSnapshot, previousPath: BetterBlockPos[], timeouts}`）、`cancel`、`setSettingsSnapshot`；回应：`progress`（`{id, bestPath}` 节流）、`result`（`{id, status, path: {positions, movements: movement descriptors} | null, ...}`）、`error`。worker 内实现 `WorldMirror`（loaded chunks + 2-bit 缓存，`LoadedChunkSource` 接口）+ `BlockStateInterface` + `CalculationContext` + `AStarPathFinder`；**搜索期间世界更新排队，下次搜索开始时应用**（快照语义）；路径结果里的 movement 列表用 `{type: 'traverse'|'ascend'|..., src, dest}` 描述，主线程用 `Moves`/构造器重建真正的 `Movement` 实例（与 worker 的 movement 顺序一一对应）；取消立即停止搜索。
  - `packerWorker`：接收 `ChunkSnapshot` → `ChunkPacker.packChunk` → 回传 2-bit 数据；主线程写入 `CachedWorld`/`CachedRegion` 并触发保存（异步）。
  - 世界镜像同步：主线程在 `chunkColumnLoad` 时 `captureChunk` 并 `postMessage`（transferable）；`blockUpdate` 发增量；`chunkColumnUnload` 发卸载；`cache` 打包完成发 `cacheChunk`。
  - 主线程向 worker 发送的 `CalculationContextSnapshot`：`settings` 中影响代价的字段、`ToolSet` 的最佳工具/物品信息（由 `InventoryBehavior` 在主线程算好：`hasThrowaway`、`hasWaterBucket`、`canSprint`、`frostWalker`、`waterSpeedMultiplier`、工具速度映射）、`worldBorder`、`minY/maxY`。
  - `PathingControlManager.preTick()` 等随 `tickDriver` 顺序走。

- [ ] **Step 1:** 写失败测试：`goalCodec.test.ts`（自定义 Goal 通过 `workerSetupModule` 注册后往返）；`worldMirror.test.ts`（chunkLoad/blockUpdate/unload 后读取正确；搜索期间更新排队、下个搜索生效）；`pathWorker.test.ts`（对一个用 `chunkLoad` 构造的平地世界执行 `search`，返回的路径起点/终点/长度符合预期；`cancel` 立即返回取消）；`customGoalProcess.test.ts`（`setGoalAndPath` 在假 PathingBehavior 上产生 `SET_GOAL_AND_PATH` 命令、到达后 `AT_GOAL`、`isActive` 语义照上游）；`pathingBehavior.test.ts`（用假 worker/假 path 验证 `current`/`next` 切换、splice、暂停、取消）。
- [ ] **Step 2:** 跑测试，Expected：FAIL。
- [ ] **Step 3:** 实现（按 `PathingBehavior.java`/`PathingControlManager.java`/`CustomGoalProcess.java` 逐条移植；worker 协议按上面定义；`PathingBehavior` 的 `inProgress` 状态由主线程维护，worker 的 progress/result 消息驱动，等价上游 `AbstractNodeCostSearch` 的 `bestPathSoFar`/`cancel` 语义）。
- [ ] **Step 4:** 跑测试 + typecheck，Expected：PASS。
- [ ] **Step 5:** Commit：`git add -A && git commit -m "feat: wire PathingBehavior, processes and path worker"`。

### Task 19: Phase 1 集成、真实服务器 E2E 验收与收尾

**Files:**
- Create: `e2e/phase1.test.ts`（或按场景拆分）、`test/integration/*.test.ts`、更新 `README.md`
- Modify: 任何集成中暴露的缺陷（逐个修复并在对应单测补回归）

**Interfaces:**
- Consumes: Task 1–18 全部。
- Produces: Phase 1 验收结果（存档在最终汇报里，不新增契约）。

- [ ] **Step 1:** 写 E2E 场景（用 Task 9 台架 + 服务器控制台铺设地形）：`goto` 平地/障碍绕行/上坡/对角/下落/水桶落地；跑酷（用 `setblock` 造 2/3/4 格沟、跑酷放置）；游泳（水池 + 出水）；梯子/藤蔓；`setblock` 造墙 + `allowBreak` 挖穿；`allowPlace` 搭桥；长距离 goto（跨未加载区块，服务器 view-distance 小）；`#goto` 命令入口；`set` 设置与 `settings.txt` 持久化；`cancel`/`forceCancel`/改目标中途重算。
- [ ] **Step 2:** 运行 E2E，Expected：先 FAIL（集成缺口逐个暴露），修到 PASS。
- [ ] **Step 3:** 跑全量 `npm test && npm run typecheck && npm run build`，Expected：PASS；E2E PASS。
- [ ] **Step 4:** 更新 `README.md`（安装、用法示例、`#` 命令入口、设置说明、`reference/` 与许可说明）。
- [ ] **Step 5:** Commit：`git add -A && git commit -m "test: phase 1 e2e acceptance and fixes"`。

---

## 自审记录（写作时核对）

- **Spec 覆盖（Phase 1 范围）**：设计 6.1（包/导出/每 bot Settings）→ T1/T3/T19；6.2（玩家上下文、方块语义、控制器、视角、物理扩展、tick 相位）→ T2/T4/T5/T15/T16/T17/T18；6.3（世界层与缓存）→ T4/T5/T7；6.4（worker/世界镜像/目标序列化/打包）→ T6/T18；6.5（process 中 CustomGoal、命令 Phase 1 子集、设置持久化）→ T10/T18；6.2 Review Focus 1–5 的测试归属见 Review Focus 列表。Phase 2–4 的内容在设计文档中列出，已在上方「后续 Phase」明确由后续计划文档覆盖。
- **步骤扫描**：每个 Task 有失败测试 → 实现 → 验证 → 提交；跨任务只依赖「跨任务契约」与各 Task 的 Interfaces 块。
- **类型一致性**：`BlockStateInterface(ctx, pos)` 静态便捷方法要求 `IPlayerContext`（T11 定义，T15 实现）；`Moves` 的 `apply/apply0` 签名与 T13 的 8 个 movement 类静态 `cost` 对应；`calc` 的 `PathCalculationResult` 类型与 `PathingBehavior` 的处理分支对应；`ChunkSnapshot` 布局在 T5/T7/T9（不涉及）/T15/T18 一致。
- **Review Focus**：五条均已映射到具体 Task 的测试（见上）。
