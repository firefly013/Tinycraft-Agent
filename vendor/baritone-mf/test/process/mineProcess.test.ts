import { describe, expect, it, vi } from 'vitest'
import { Vec3 } from 'vec3'
import { MineProcess } from '../../src/process/MineProcess'
import { BlockOptionalMeta } from '../../src/api/utils/BlockOptionalMeta'
import { BlockOptionalMetaLookup } from '../../src/api/utils/BlockOptionalMetaLookup'
import { BlockUtils } from '../../src/api/utils/BlockUtils'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { Blocks } from '../../src/utils/Blocks'
import { BlockState } from '../../src/utils/BlockState'
import { Settings } from '../../src/api/Settings'
import { PathingCommandType } from '../../src/api/process/PathingCommandType'
import { Input } from '../../src/api/utils/input/Input'
import { HitResultType, BlockHitResult } from '../../src/api/utils/HitResult'
import { Direction } from '../../src/api/utils/Direction'
import { GoalComposite, GoalThreeBlocks, GoalRunAwayNoGoal, goalFromJSON } from '../../src/api/pathing/goals'
import { CalculationContext } from '../../src/pathing/movement/CalculationContext'
import { OVERWORLD } from '../../src/cache/DimensionInfo'
import type { IBaritone } from '../../src/api/IBaritone'
import type { IWorldData } from '../../src/api/cache/IWorldData'
import type { ICachedWorld } from '../../src/api/cache/ICachedWorld'
import type { IWorldScanner } from '../../src/api/cache/IWorldScanner'
import type { IWaypointCollection } from '../../src/api/cache/IWaypointCollection'
import type { EntityLike } from '../../src/api/utils/EntityLike'
import type { ItemLike } from '../../src/api/utils/PlayerLike'
import type { WorldBorderLike } from '../../src/api/utils/WorldBorderLike'
import type { Rotation } from '../../src/api/utils/Rotation'
import type { IInputOverrideHandler } from '../../src/api/utils/IInputOverrideHandler'
import type { ILookBehavior } from '../../src/api/behavior/ILookBehavior'
import type { PathingCommand } from '../../src/api/process/PathingCommand'
import type { PathScanOutcome, PathScanRequest } from '../../src/worker/pathWorkerClient'
import type { ScanFilterEntry } from '../../src/worker/protocol'
import { TestContext, TestPlayer, TestWorld, item } from '../pathing/movement/helpers'

const AIR = BlockState.fromName('air')
const DIAMOND_FILTER =
  'BlockOptionalMetaLookup{[BlockOptionalMeta{block=Block{minecraft:diamond_ore},properties={}}]}'

const WORLD_BORDER: WorldBorderLike = {
  getMinX: () => -29_999_984,
  getMaxX: () => 29_999_984,
  getMinZ: () => -29_999_984,
  getMaxZ: () => 29_999_984
}

class LoadedWorld extends TestWorld {
  private readonly loadedChunks = new Set<string>()

  constructor () {
    super()
  }

  markChunk (chunkX: number, chunkZ: number): this {
    this.loadedChunks.add(`${chunkX},${chunkZ}`)
    return this
  }

  setLoaded (x: number, y: number, z: number, state: string | BlockState): this {
    this.markChunk(x >> 4, z >> 4)
    return this.set(x, y, z, state)
  }

  override hasChunk (chunkX: number, chunkZ: number): boolean {
    return this.loadedChunks.has(`${chunkX},${chunkZ}`)
  }

  override getState (x: number, y: number, z: number): BlockState | null {
    if (y < this.minY || y >= this.minY + this.height) {
      return null
    }
    if (!this.hasChunk(x >> 4, z >> 4)) {
      return null
    }
    return super.getState(x, y, z)
  }

  override isLoaded (x: number, z: number): boolean {
    return this.hasChunk(x >> 4, z >> 4)
  }
}

class FakeCachedWorld implements ICachedWorld {
  readonly directory = '/fake/cache'
  getDirectory (): string { return this.directory }
  readonly locations = new Map<string, BlockPos[]>()
  readonly calls: Array<{
    block: string
    maximum: number
    centerX: number
    centerZ: number
    maxRegionDistanceSq: number
  }> = []
  readonly queued: unknown[] = []

  getRegion (): null {
    return null
  }

  queueForPacking (chunk: unknown): void {
    this.queued.push(chunk)
  }

  isCached (): boolean {
    return false
  }

  getLocationsOf (
    block: string,
    maximum: number,
    centerX: number,
    centerZ: number,
    maxRegionDistanceSq: number
  ): BlockPos[] {
    this.calls.push({ block, maximum, centerX, centerZ, maxRegionDistanceSq })
    return (this.locations.get(block) ?? []).slice(0, maximum)
  }

  reloadAllFromDisk (): void {}

  save (): void {}
}

const WAYPOINTS_STUB: IWaypointCollection = {
  addWaypoint: () => {},
  removeWaypoint: () => {},
  getMostRecentByTag: () => null,
  getByTag: () => new Set(),
  getAllWaypoints: () => new Set()
}

function makeWorldData (cached: ICachedWorld): IWorldData & { dimension: typeof OVERWORLD } {
  return {
    getCachedWorld: () => cached,
    getWaypoints: () => WAYPOINTS_STUB,
    dimension: OVERWORLD
  }
}

class MineTestContext extends TestContext {
  entityList: EntityLike[] = []

  constructor (opts: ConstructorParameters<typeof TestContext>[0]) {
    super(opts)
  }

  override entities (): Iterable<EntityLike> {
    return this.entityList
  }
}

function itemEntity (pos: BlockPos, stack: ItemLike): EntityLike {
  return {
    position: new Vec3(pos.x + 0.5, pos.y, pos.z + 0.5),
    getX: () => pos.x + 0.5,
    getY: () => pos.y,
    getZ: () => pos.z + 0.5,
    blockPosition: () => new BlockPos(pos.x, pos.y, pos.z),
    getEyePosition: () => new Vec3(pos.x + 0.5, pos.y + 0.25, pos.z + 0.5),
    getEyeHeight: () => 0.25,
    getBoundingBox: () => ({
      minX: pos.x,
      minY: pos.y,
      minZ: pos.z,
      maxX: pos.x + 1,
      maxY: pos.y + 1,
      maxZ: pos.z + 1
    }) as never,
    getName: () => 'item',
    getItem: () => stack
  }
}

interface HarnessOptions {
  world?: LoadedWorld
  player?: TestPlayer
  settings?: Settings
  items?: ItemLike[]
  entities?: EntityLike[]
  scanner?: IWorldScanner
  provideExecutor?: boolean
  scanWorker?: { scan(request: PathScanRequest): Promise<PathScanOutcome> }
}

interface Harness {
  world: LoadedWorld
  player: TestPlayer
  ctx: MineTestContext
  settings: Settings
  cached: FakeCachedWorld
  baritone: IBaritone
  process: MineProcess
  logs: {
    direct: string[]
    notifications: Array<{ message: string; error: boolean }>
    debug: string[]
  }
  clearAllKeysCalls: () => number
  forcedInputs: Map<Input, boolean>
  lookTargets: Array<{ rotation: Rotation; blockInteract: boolean }>
  tasks: Array<() => void>
}

function makeHarness (opts: HarnessOptions = {}): Harness {
  const settings = opts.settings ?? new Settings()
  // Keep tick-driven rescans deterministic unless a test opts into the periodic path.
  settings.mineGoalUpdateInterval.value = 0
  const world = opts.world ?? new LoadedWorld()
  const player = opts.player ?? new TestPlayer({
    pos: { x: 0.5, y: 64, z: 0.5 },
    items: opts.items ?? []
  })
  const cached = new FakeCachedWorld()
  const ctx = new MineTestContext({
    world,
    player,
    settings,
    worldData: makeWorldData(cached)
  })
  ctx.entityList = opts.entities ?? []

  let clearAllKeysCalls = 0
  const forcedInputs = new Map<Input, boolean>()
  const inputHandler = {
    isInputForcedDown: (input: Input) => forcedInputs.get(input) ?? false,
    setInputForceState: (input: Input, forced: boolean) => { forcedInputs.set(input, forced) },
    clearAllKeys: () => {
      clearAllKeysCalls++
      forcedInputs.clear()
    }
  } as unknown as IInputOverrideHandler

  const lookTargets: Array<{ rotation: Rotation; blockInteract: boolean }> = []
  const lookBehavior = {
    updateTarget: (rotation: Rotation, blockInteract: boolean) => {
      lookTargets.push({ rotation, blockInteract })
    },
    getAimProcessor: () => ({
      peekRotation: (rotation: Rotation) => rotation,
      fork: () => ({
        peekRotation: (rotation: Rotation) => rotation,
        tick: () => {},
        advance: () => {},
        nextRotation: (rotation: Rotation) => rotation,
        fork: () => null
      })
    })
  } as unknown as ILookBehavior

  const logs = {
    direct: [] as string[],
    notifications: [] as Array<{ message: string; error: boolean }>,
    debug: [] as string[]
  }
  const tasks: Array<() => void> = []
  const baritoneObject: Record<string, unknown> = {
    settings: () => settings,
    getPlayerContext: () => ctx,
    getInputOverrideHandler: () => inputHandler,
    getLookBehavior: () => lookBehavior,
    logDirect: (message: string) => { logs.direct.push(message) },
    logNotification: (message: string, error = false) => {
      logs.notifications.push({ message, error })
    },
    logDebug: (message: string) => { logs.debug.push(message) }
  }
  if (opts.scanner !== undefined) {
    baritoneObject.getWorldScanner = () => opts.scanner
  }
  if (opts.provideExecutor === true) {
    baritoneObject.getExecutor = () => ({
      execute: (task: () => void) => { tasks.push(task) }
    })
  }
  if (opts.scanWorker !== undefined) {
    baritoneObject.pathWorker = opts.scanWorker
  }
  const baritone = baritoneObject as unknown as IBaritone
  const process = new MineProcess(baritone)
  baritoneObject.getMineProcess = () => process
  return {
    world,
    player,
    ctx,
    settings,
    cached,
    baritone,
    process,
    logs,
    clearAllKeysCalls: () => clearAllKeysCalls,
    forcedInputs,
    lookTargets,
    tasks
  }
}

function posOf (x: number, y: number, z: number): BlockPos {
  return new BlockPos(x, y, z)
}

function expectInGoal (goal: PathingCommand['goal'], x: number, y: number, z: number): void {
  expect(goal).not.toBeNull()
  expect(goal!.isInGoal(x, y, z)).toBe(true)
}

describe('BlockOptionalMeta / BlockOptionalMetaLookup helpers', () => {
  it('matches state selectors and item drops including silk touch variants', () => {
    const xLog = new BlockOptionalMeta('oak_log[axis=x]')
    expect(xLog.matches(BlockState.fromName('oak_log', { axis: 'x' }))).toBe(true)
    expect(xLog.matches(BlockState.fromName('oak_log', { axis: 'y' }))).toBe(false)

    const normal = new BlockOptionalMetaLookup(['diamond_ore'])
    expect(normal.has(BlockState.fromName('diamond_ore'))).toBe(true)
    expect(normal.has(BlockState.fromName('deepslate_diamond_ore'))).toBe(false)
    expect(normal.has(item('diamond'))).toBe(true)
    expect(normal.has(item('diamond_ore'))).toBe(false)
    expect(normal.toString()).toBe(DIAMOND_FILTER)

    const silk = new BlockOptionalMetaLookup([new BlockOptionalMeta('diamond_ore')], true)
    expect(silk.has(item('diamond'))).toBe(true)
    expect(silk.has(item('diamond_ore'))).toBe(true)
    expect(silk.blocks()[0]!.stackHashes().size).toBe(2)

    expect(BlockUtils.blockToString(Blocks.CHEST)).toBe('chest')
    expect(BlockUtils.stringToBlockRequired('minecraft:stone')).toEqual(Blocks.STONE)
    expect(() => BlockUtils.stringToBlockRequired('nope')).toThrow(/Invalid block name/)
  })

  it('round trips the mine goal classes through goal JSON', () => {
    const three = new GoalThreeBlocks(5, 64, 5)
    const restoredThree = goalFromJSON(JSON.parse(JSON.stringify(three.toJSON())))
    expect(restoredThree).toBeInstanceOf(GoalThreeBlocks)
    expect(restoredThree.isInGoal(5, 62, 5)).toBe(true)
    expect(restoredThree.isInGoal(5, 61, 5)).toBe(false)
    expect(restoredThree.heuristic(5, 66, 5)).toBe(three.heuristic(5, 66, 5))

    const runaway = new GoalRunAwayNoGoal(1, -59, new BlockPos(0, 64, 0))
    const restoredRunaway = goalFromJSON(JSON.parse(JSON.stringify(runaway.toJSON())))
    expect(restoredRunaway).toBeInstanceOf(GoalRunAwayNoGoal)
    expect(restoredRunaway.isInGoal(100, 100, 100)).toBe(false)
    expect(restoredRunaway.heuristicAtGoal?.()).toBe(Number.NEGATIVE_INFINITY)
  })
})

describe('MineProcess', () => {
  it('starts inactive, parses mineByName blocks, and exposes the upstream display name', () => {
    const h = makeHarness()
    expect(h.process.isActive()).toBe(false)
    expect(h.process.displayName()).toBe('INACTIVE')
    expect(h.process.displayName0()).toBe('Mine null')
    expect(h.process.isTemporary()).toBe(false)
    expect(h.process.priority()).toBe(-1)

    h.process.mineByName(5, 'diamond_ore')
    expect(h.process.isActive()).toBe(true)
    expect(h.process.displayName()).toBe('Mine ' + DIAMOND_FILTER)
    expect(h.process.displayName0()).toBe('Mine ' + DIAMOND_FILTER)

    h.process.mineByName('oak_log[axis=x]')
    expect(h.process.isActive()).toBe(true)
    expect(h.process.displayName0()).toContain('oak_log')
    expect(() => h.process.mineByName('not_a_block')).toThrow(/Invalid block name/)
  })

  it('supports zero-argument mineByName() and mine() as empty lookups', () => {
    const h = makeHarness()
    h.process.mineByName()
    expect(h.process.isActive()).toBe(true)
    expect(h.process.displayName0()).toBe('Mine BlockOptionalMetaLookup{[]}')
    expect(h.process.onTick(false, true)!.commandType).toBe(PathingCommandType.REVALIDATE_GOAL_AND_PATH)

    const h2 = makeHarness()
    h2.process.mine()
    expect(h2.process.isActive()).toBe(true)
    expect(h2.process.displayName0()).toBe('Mine BlockOptionalMetaLookup{[]}')
    expect(h2.process.onTick(false, true)!.commandType).toBe(PathingCommandType.REVALIDATE_GOAL_AND_PATH)
  })

  it('counts matching inventory items against desiredQuantity and cancels when satisfied', () => {
    const h = makeHarness({ items: [item('diamond', 3), item('stone', 64)] })
    h.process.mineByName(5, 'diamond_ore')
    const cmd = h.process.onTick(false, true)
    expect(cmd).not.toBeNull()
    expect(h.process.isActive()).toBe(true)

    h.player._inventory.items[0] = item('diamond', 5)
    expect(h.process.onTick(false, true)).toBeNull()
    expect(h.process.isActive()).toBe(false)
    expect(h.logs.direct).toContain('Have 5 valid items')
    expect(h.process.displayName()).toBe('INACTIVE')
    expect(h.process.displayName0()).toBe('Mine null')

    // Silk-touch lookups also count the block item itself.
    const h2 = makeHarness({ items: [item('diamond_ore', 2)] })
    const silk = new BlockOptionalMetaLookup([new BlockOptionalMeta('diamond_ore')], true)
    h2.process.mine(2, silk)
    expect(h2.process.onTick(false, true)).toBeNull()
    expect(h2.logs.direct).toContain('Have 2 valid items')
  })

  it('finds target blocks in loaded chunks with FasterWorldScanner and returns a mine goal', () => {
    const world = new LoadedWorld()
    world.setLoaded(5, 64, 5, 'diamond_ore')
    const h = makeHarness({ world })
    h.process.mineByName('diamond_ore')

    const cmd = h.process.onTick(false, true)!
    expect(cmd.commandType).toBe(PathingCommandType.REVALIDATE_GOAL_AND_PATH)
    expect(cmd.goal).toBeInstanceOf(GoalComposite)
    const goals = (cmd.goal as GoalComposite).goals()
    expect(goals).toHaveLength(1)
    expect(goals[0]).toBeInstanceOf(GoalThreeBlocks)
    expect(goals[0]!.toString()).toBe('GoalThreeBlocks{x=5,y=64,z=5}')
    expectInGoal(cmd.goal, 5, 64, 5)
    expectInGoal(cmd.goal, 5, 62, 5)
    expect(cmd.goal!.isInGoal(5, 61, 5)).toBe(false)
    expect(cmd.goal!.isInGoal(4, 64, 5)).toBe(false)
  })

  it('coalesces goals using forceInternalMining / internalMiningAirException and falling blocks', () => {
    const world = new LoadedWorld()
    // Target with solid stone above: upwardGoal false, downwardGoal true -> GoalTwoBlocks(loc.below())
    world.setLoaded(5, 64, 5, 'diamond_ore')
    world.setLoaded(5, 65, 5, 'stone')
    world.setLoaded(5, 63, 5, 'air')
    world.setLoaded(5, 62, 5, 'air')
    const h = makeHarness({ world })
    h.process.mineByName('diamond_ore')
    const cmd = h.process.onTick(false, true)!
    const goal = (cmd.goal as GoalComposite).goals()[0]!
    expect(goal.toString()).toBe('GoalTwoBlocks{x=5,y=63,z=5}')
    expectInGoal(goal, 5, 63, 5)
    expectInGoal(goal, 5, 62, 5)
    expect(goal.isInGoal(5, 64, 5)).toBe(false)

    // Disabling forceInternalMining yields GoalThreeBlocks for a non-falling block.
    h.settings.forceInternalMining.value = false
    const cmd2 = h.process.onTick(false, true)!
    const goal2 = (cmd2.goal as GoalComposite).goals()[0]!
    expect(goal2).toBeInstanceOf(GoalThreeBlocks)
    expectInGoal(goal2, 5, 64, 5)
  })

  it('uses cached world locations for tracked blocks and threads the scanner hook', () => {
    const h = makeHarness()
    h.cached.locations.set('chest', [posOf(25, 64, 25), posOf(20, 64, 20)])
    h.process.mineByName('chest')
    expect(h.cached.calls).toEqual([{
      block: 'chest',
      maximum: h.settings.maxCachedWorldScanCount.value,
      centerX: 0,
      centerZ: 0,
      maxRegionDistanceSq: 2
    }])
    const cmd = h.process.onTick(false, true)!
    expect(cmd.commandType).toBe(PathingCommandType.REVALIDATE_GOAL_AND_PATH)
    expect(cmd.goal).toBeInstanceOf(GoalComposite)
    const goals = (cmd.goal as GoalComposite).goals()
    expect(goals).toHaveLength(2)
    // sorted by distance from the player's block position
    expect(goals[0]!.toString()).toContain('x=20,y=64,z=20')
    expect(goals[1]!.toString()).toContain('x=25,y=64,z=25')
    expectInGoal(cmd.goal, 20, 64, 20)
    expectInGoal(cmd.goal, 25, 64, 25)

    // Untracked blocks do not use the cached world's location index.
    const h2 = makeHarness()
    h2.cached.locations.set('diamond_ore', [posOf(1, 64, 1)])
    h2.process.mineByName('diamond_ore')
    expect(h2.cached.calls).toEqual([])
  })

  it('merges scanner results with cached locations when extendCacheOnThreshold is set', () => {
    const scanner: IWorldScanner = {
      scanChunkRadius: vi.fn(() => [posOf(30, 64, 30)]),
      scanChunk: vi.fn(() => []),
      repack: vi.fn(() => 0)
    }
    const h = makeHarness({ scanner })
    h.settings.extendCacheOnThreshold.value = true
    h.cached.locations.set('chest', [posOf(20, 64, 20)])
    h.process.mineByName('chest')
    expect(scanner.scanChunkRadius).toHaveBeenCalledTimes(1)
    const args = (scanner.scanChunkRadius as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]!
    expect(args[0]).toBe(h.ctx)
    expect(args[1]).toBeInstanceOf(BlockOptionalMetaLookup)
    expect(args.slice(2)).toEqual([h.settings.mineMaxOreLocationsCount.value, 10, 32])
    const cmd = h.process.onTick(false, true)!
    expectInGoal(cmd.goal, 20, 64, 20)
    expectInGoal(cmd.goal, 30, 64, 30)
  })

  it('scans dropped item entities and honors mineScanDroppedItems / silk touch', () => {
    const diamondDrop = itemEntity(posOf(3, 64, 3), item('diamond'))
    const stoneDrop = itemEntity(posOf(4, 64, 4), item('stone'))
    const h = makeHarness({ entities: [diamondDrop, stoneDrop] })
    h.process.mineByName('diamond_ore')
    expect(h.process.droppedItemsScan().map(p => [p.x, p.y, p.z])).toEqual([[3, 64, 3]])

    h.settings.mineScanDroppedItems.value = false
    expect(h.process.droppedItemsScan()).toEqual([])
    h.settings.mineScanDroppedItems.value = true

    // Default mineByName lookup does not match silk-touch drops.
    const h2 = makeHarness({ entities: [itemEntity(posOf(5, 64, 5), item('diamond_ore'))] })
    h2.process.mineByName('diamond_ore')
    expect(h2.process.droppedItemsScan()).toEqual([])
    h2.process.mine(0, new BlockOptionalMetaLookup([new BlockOptionalMeta('diamond_ore')], true))
    expect(h2.process.droppedItemsScan().map(p => [p.x, p.y, p.z])).toEqual([[5, 64, 5]])
  })

  it('anticipates drops under the selected block with the Louca loiter duration', () => {
    const world = new LoadedWorld()
    world.setLoaded(3, 64, 3, 'diamond_ore')
    const h = makeHarness({ world })
    let now = 1000
    const dateSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      h.process.mineByName('diamond_ore')
      h.ctx.objectLook = new BlockHitResult(
        new Vec3(3.5, 64.5, 3.5),
        Direction.UP,
        posOf(3, 64, 3)
      )
      h.process.onTick(false, true)
      expect(h.process.droppedItemsScan().map(p => [p.x, p.y, p.z])).toContainEqual([3, 64, 3])

      now = 1000 + h.settings.mineDropLoiterDurationMSThanksLouca.value + 1
      h.ctx.objectLook = null
      h.process.onTick(false, true)
      expect(h.process.droppedItemsScan()).toEqual([])
    } finally {
      dateSpy.mockRestore()
    }
  })

  it('blacklists the closest instance on calcFailed and cancels when none remain', () => {
    const world = new LoadedWorld()
    world.setLoaded(2, 64, 0, 'diamond_ore')
    world.setLoaded(6, 64, 0, 'diamond_ore')
    const h = makeHarness({ world })
    h.settings.exploreForBlocks.value = false
    h.process.mineByName('diamond_ore')

    const first = h.process.onTick(true, true)!
    const message =
      'Unable to find any path to ' + DIAMOND_FILTER +
      ', blacklisting presumably unreachable closest instance...'
    expect(h.logs.direct).toContain(message)
    expect(h.logs.notifications).toContainEqual({ message, error: true })
    expect(h.process.isActive()).toBe(true)
    expect(first.commandType).toBe(PathingCommandType.REVALIDATE_GOAL_AND_PATH)
    expect(first.goal).not.toBeNull()
    expect(first.goal!.isInGoal(2, 64, 0)).toBe(false)
    expectInGoal(first.goal, 6, 64, 0)

    const second = h.process.onTick(true, true)
    expect(second).toBeNull()
    // the remaining closest instance was blacklisted too; updateGoal then finds nothing and cancels silently
    expect(h.logs.direct.filter(entry => entry === message)).toHaveLength(2)
    expect(h.logs.notifications.filter(entry => entry.message === message && entry.error)).toHaveLength(2)
    expect(h.process.isActive()).toBe(false)
  })

  it('cancels on calcFailed with no known locations and blacklistClosestOnFailure enabled', () => {
    const h = makeHarness()
    h.process.mineByName('diamond_ore')
    expect(h.process.isActive()).toBe(true)
    expect(h.process.onTick(true, true)).toBeNull()
    const message = 'Unable to find any path to ' + DIAMOND_FILTER + ', canceling mine'
    expect(h.logs.direct).toContain(message)
    expect(h.logs.notifications).toContainEqual({ message, error: true })
    expect(h.process.isActive()).toBe(false)
  })

  it('cancels immediately on calcFailed when blacklistClosestOnFailure is false', () => {
    const world = new LoadedWorld()
    world.setLoaded(2, 64, 0, 'diamond_ore')
    const h = makeHarness({ world })
    h.settings.blacklistClosestOnFailure.value = false
    h.process.mineByName('diamond_ore')
    const cmd = h.process.onTick(true, true)
    expect(cmd).toBeNull()
    expect(h.process.isActive()).toBe(false)
    expect(h.logs.direct).toContain(
      'Unable to find any path to ' + DIAMOND_FILTER + ', canceling mine'
    )
  })

  it('cancels and resets on cancel()/onLostControl()', () => {
    const h = makeHarness({ items: [item('diamond', 10)] })
    h.process.mineByName(10, 'diamond_ore')
    expect(h.process.isActive()).toBe(true)
    h.process.cancel()
    expect(h.process.isActive()).toBe(false)
    expect(h.process.displayName()).toBe('INACTIVE')
    expect(h.process.displayName0()).toBe('Mine null')

    // desiredQuantity is reset, so inventory does not immediately satisfy a fresh task.
    h.process.mineByName('diamond_ore')
    expect(h.process.isActive()).toBe(true)
    expect(h.process.onTick(false, true)).not.toBeNull()
    expect(h.process.isActive()).toBe(true)

    h.process.onLostControl()
    expect(h.process.isActive()).toBe(false)
  })

  it('cancels from rescan when no locations are known and exploreForBlocks is false', () => {
    const h = makeHarness()
    h.settings.exploreForBlocks.value = false
    h.process.mineByName('diamond_ore')
    expect(h.process.isActive()).toBe(false)
    const message = 'No locations for ' + DIAMOND_FILTER + ' known, cancelling'
    expect(h.logs.direct).toContain(message)
    expect(h.logs.notifications).toContainEqual({ message, error: true })
  })

  it('offers the branch-point runaway goal when exploring and round-trips it', () => {
    const h = makeHarness()
    h.settings.exploreForBlocks.value = true
    h.process.mineByName('diamond_ore')
    const first = h.process.onTick(false, true)!
    expect(first.commandType).toBe(PathingCommandType.REVALIDATE_GOAL_AND_PATH)
    expect(first.goal).toBeInstanceOf(GoalRunAwayNoGoal)
    expect(first.goal!.isInGoal(0, 64, 0)).toBe(false)
    expect(first.goal!.isInGoal(100, 200, 100)).toBe(false)
    expect(first.goal!.heuristicAtGoal?.()).toBe(Number.NEGATIVE_INFINITY)
    const json = first.goal!.toJSON()
    expect(json.type).toBe('GoalRunAwayNoGoal')
    expect(json.maintainY).toBe(h.settings.legitMineYLevel.value)
    expect(json.from).toEqual([{ x: 0, y: 64, z: 0 }])
    const second = h.process.onTick(false, true)!
    expect(second.goal).toBe(first.goal as never)
  })

  it('legit mine finds nearby reachable ores and otherwise explores at the configured Y', () => {
    const world = new LoadedWorld()
    world.setLoaded(3, 64, 0, 'diamond_ore')
    const h = makeHarness({ world })
    h.settings.legitMine.value = true
    h.process.mineByName('diamond_ore')
    // legit mode skips the initial world scan
    const found = h.process.onTick(false, true)!
    expect(found.commandType).toBe(PathingCommandType.FORCE_REVALIDATE_GOAL_AND_PATH)
    expectInGoal(found.goal, 3, 64, 0)

    const world2 = new LoadedWorld()
    const h2 = makeHarness({ world: world2 })
    h2.settings.legitMine.value = true
    h2.settings.legitMineYLevel.value = -40
    h2.process.mineByName('diamond_ore')
    const exploring = h2.process.onTick(false, true)!
    expect(exploring.commandType).toBe(PathingCommandType.REVALIDATE_GOAL_AND_PATH)
    expect(exploring.goal).toBeInstanceOf(GoalRunAwayNoGoal)
    expect(exploring.goal!.toJSON().maintainY).toBe(-40)
    expect(exploring.goal!.isInGoal(0, -40, 0)).toBe(false)
  })

  it('mines a known block directly above the player via shaft mining and pauses pathing', () => {
    const world = new LoadedWorld()
    world.setLoaded(0, 66, 0, 'diamond_ore')
    const h = makeHarness({ world })
    h.process.mineByName('diamond_ore')

    const first = h.process.onTick(false, true)!
    expect(first.goal).toBeNull()
    expect(first.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(h.clearAllKeysCalls()).toBe(1)
    expect(h.lookTargets).toHaveLength(1)
    expect(h.lookTargets[0]!.blockInteract).toBe(true)
    expect(h.forcedInputs.get(Input.CLICK_LEFT) ?? false).toBe(false)

    h.ctx.objectLook = new BlockHitResult(
      new Vec3(0.5, 66.5, 0.5),
      Direction.DOWN,
      posOf(0, 66, 0)
    )
    const second = h.process.onTick(false, true)!
    expect(second.goal).toBeNull()
    expect(second.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(h.lookTargets).toHaveLength(2)
    expect(h.forcedInputs.get(Input.CLICK_LEFT)).toBe(true)
  })

  it('prunes unloaded/unwanted, implausible, y-range, exposed-only and blacklisted locations', () => {
    const world = new LoadedWorld()
    // exposed ore at (2, 64, 2), encased ore at (8, 64, 8)
    world.setLoaded(2, 64, 2, 'diamond_ore')
    world.setLoaded(8, 64, 8, 'diamond_ore')
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      world.setLoaded(8 + dx!, 64 + dy!, 8 + dz!, 'stone')
    }
    // bedrock-encased ore at (4, 64, 4)
    world.setLoaded(4, 64, 4, 'diamond_ore')
    world.setLoaded(4, 65, 4, 'bedrock')
    world.setLoaded(4, 63, 4, 'bedrock')
    // loaded chunk containing something that is not the target at (5, 64, 5)
    world.setLoaded(5, 64, 5, 'stone')
    const h = makeHarness({ world })
    h.process.mineByName('diamond_ore')
    h.settings.allowOnlyExposedOres.value = true
    const context = new CalculationContext(h.baritone)
    const filter = new BlockOptionalMetaLookup([new BlockOptionalMeta('diamond_ore')])
    let locs = MineProcess.searchWorld(context, filter, 64, [], [], [])
    expect(locs.map(p => [p.x, p.y, p.z])).toEqual([[2, 64, 2]])

    h.settings.allowOnlyExposedOres.value = false
    h.settings.minYLevelWhileMining.value = 200 // + minY(-64) = 136 -> no ore at y=64
    locs = MineProcess.searchWorld(context, filter, 64, [], [], [])
    expect(locs).toEqual([])

    h.settings.minYLevelWhileMining.value = 0
    h.settings.maxYLevelWhileMining.value = 10
    locs = MineProcess.searchWorld(context, filter, 64, [], [], [])
    expect(locs).toEqual([])

    h.settings.maxYLevelWhileMining.value = 2031
    locs = MineProcess.searchWorld(context, filter, 64, [], [posOf(2, 64, 2)], [])
    // (4,64,4) is bedrock-encased; (8,64,8) is only encased in stone so it is still breakable
    expect(locs.map(p => [p.x, p.y, p.z])).toEqual([[8, 64, 8]])
    locs = MineProcess.searchWorld(context, filter, 64, [], [posOf(2, 64, 2), posOf(8, 64, 8)], [])
    expect(locs).toEqual([])
    expect(MineProcess.plausibleToBreak(context, posOf(4, 64, 4))).toBe(false)
    expect(MineProcess.isNextToAir(context, posOf(2, 64, 2))).toBe(true)
    expect(MineProcess.isNextToAir(context, posOf(8, 64, 8))).toBe(false)
  })

  it('honors allowBreak / allowBreakAnyway when filtering the active lookup', () => {
    const h = makeHarness()
    h.settings.allowBreak.value = false
    h.settings.allowBreakAnyway.value = []
    h.process.mineByName('diamond_ore')
    expect(h.process.isActive()).toBe(false)
    expect(h.logs.direct).toContain(
      'Unable to mine when allowBreak is false and target block is not in allowBreakAnyway!'
    )

    const world = new LoadedWorld()
    world.setLoaded(2, 64, 2, 'diamond_ore')
    const h2 = makeHarness({ world })
    h2.settings.allowBreak.value = false
    h2.settings.allowBreakAnyway.value = ['minecraft:diamond_ore']
    h2.process.mineByName('diamond_ore')
    expect(h2.process.isActive()).toBe(true)
    const cmd = h2.process.onTick(false, true)!
    expectInGoal(cmd.goal, 2, 64, 2)

    const h3 = makeHarness()
    h3.settings.allowBreak.value = false
    h3.settings.allowBreakAnyway.value = ['stone']
    h3.process.mineByName('diamond_ore')
    expect(h3.process.isActive()).toBe(false)
  })

  it('schedules periodic rescans through the executor hook and applies their results', () => {
    const world = new LoadedWorld()
    world.setLoaded(2, 64, 2, 'diamond_ore')
    const h = makeHarness({ world, provideExecutor: true })
    h.settings.mineGoalUpdateInterval.value = 2
    h.process.mineByName('diamond_ore')
    const first = h.process.onTick(false, true)!
    expect(first.goal).toBeInstanceOf(GoalComposite)
    expect(h.tasks).toHaveLength(1)

    // Remove the ore, then run the scheduled rescan: the stale known location is pruned.
    world.set(2, 64, 2, 'air')
    const task = h.tasks.shift()!
    task()
    expect(h.process.isActive()).toBe(true)
    const second = h.process.onTick(false, true)!
    expect(second.goal).toBeInstanceOf(GoalRunAwayNoGoal)
    expect(h.tasks).toHaveLength(0)

    const third = h.process.onTick(false, true)!
    expect(third.goal).toBeInstanceOf(GoalRunAwayNoGoal)
    expect(h.tasks).toHaveLength(1)
  })

  it('offloads rescans to the async worker and waits without cancelling while the initial scan is pending', async () => {
    const world = new LoadedWorld().setLoaded(5, 64, 5, 'diamond_ore')
    const worker = new FakeAsyncScanWorker()
    const h = makeHarness({ world, scanWorker: worker })
    h.settings.exploreForBlocks.value = false
    h.process.mineByName('diamond_ore')
    expect(worker.requests).toHaveLength(1)
    const request = worker.requests[0]!
    expect(request.max).toBe(h.settings.mineMaxOreLocationsCount.value)
    expect(request.alreadyKnown).toEqual([])
    expect(request.blacklist).toEqual([])
    expect(request.dropped).toEqual([])
    expect(request.breakCostMultiplier).toBeUndefined()
    const filterEntry = (request.filter as ScanFilterEntry[])[0]!
    expect(filterEntry.block).toBe('diamond_ore')
    expect(filterEntry.stateIds).toContain(BlockState.fromName('diamond_ore').stateId)
    expect(request.context.player.position).toEqual([0.5, 64, 0.5])

    const waiting = h.process.onTick(false, true)!
    expect(waiting.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(h.process.isActive()).toBe(true)

    worker.resolve(0, { locations: [posOf(5, 64, 5)], dropped: [] })
    await new Promise(resolve => setImmediate(resolve))
    const cmd = h.process.onTick(false, true)!
    expect(cmd.commandType).toBe(PathingCommandType.REVALIDATE_GOAL_AND_PATH)
    expectInGoal(cmd.goal, 5, 64, 5)
  })

  it('pauses instead of exploring while the initial worker scan is pending with exploreForBlocks on', async () => {
    const world = new LoadedWorld().setLoaded(5, 64, 5, 'diamond_ore')
    const worker = new FakeAsyncScanWorker()
    const h = makeHarness({ world, scanWorker: worker })
    h.settings.exploreForBlocks.value = true
    h.process.mineByName('diamond_ore')
    const waiting = h.process.onTick(false, true)!
    expect(waiting.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(waiting.goal).toBeNull()
    worker.resolve(0, { locations: [posOf(5, 64, 5)], dropped: [] })
    await new Promise(resolve => setImmediate(resolve))
    const cmd = h.process.onTick(false, true)!
    expect(cmd.commandType).toBe(PathingCommandType.REVALIDATE_GOAL_AND_PATH)
    expectInGoal(cmd.goal, 5, 64, 5)
  })

  it('keeps last known locations while a rescan is in flight and coalesces pending re-requests', async () => {
    const world = new LoadedWorld().setLoaded(2, 64, 2, 'diamond_ore')
    const worker = new FakeAsyncScanWorker()
    const h = makeHarness({ world, scanWorker: worker })
    h.settings.mineGoalUpdateInterval.value = 1
    h.process.mineByName('diamond_ore')
    expect(worker.requests).toHaveLength(1)
    worker.resolve(0, { locations: [posOf(2, 64, 2)], dropped: [] })
    await new Promise(resolve => setImmediate(resolve))

    // First tick schedules a periodic rescan and still returns a goal from the last locations.
    const first = h.process.onTick(false, true)!
    expectInGoal(first.goal, 2, 64, 2)
    await new Promise(resolve => setImmediate(resolve))
    expect(worker.requests).toHaveLength(2)
    expect(worker.requests[1]!.alreadyKnown.map(p => [p.x, p.y, p.z])).toEqual([[2, 64, 2]])

    // Further ticks while the rescan is pending coalesce into a single latest pending request.
    const second = h.process.onTick(false, true)!
    expectInGoal(second.goal, 2, 64, 2)
    const third = h.process.onTick(false, true)!
    expectInGoal(third.goal, 2, 64, 2)
    expect(worker.requests).toHaveLength(2)

    worker.resolve(1, { locations: [posOf(2, 64, 2), posOf(4, 64, 4)], dropped: [] })
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    expect(worker.requests).toHaveLength(3)
    expect(worker.requests[2]!.alreadyKnown.map(p => [p.x, p.y, p.z])).toEqual([[2, 64, 2]])
    worker.resolve(2, { locations: [posOf(4, 64, 4)], dropped: [] })
    await new Promise(resolve => setImmediate(resolve))
    // No lost re-request: only the two coalesced requests ran after the first scan.
    expect(worker.requests).toHaveLength(3)
    world.setLoaded(4, 64, 4, 'diamond_ore')
    const cmd = h.process.onTick(false, true)!
    expectInGoal(cmd.goal, 4, 64, 4)
  })

  it('re-filters in-flight worker scan results against the current blacklist', async () => {
    const world = new LoadedWorld()
      .setLoaded(2, 64, 2, 'diamond_ore')
      .setLoaded(10, 64, 10, 'diamond_ore')
    const worker = new FakeAsyncScanWorker()
    const h = makeHarness({ world, scanWorker: worker })
    h.settings.mineGoalUpdateInterval.value = 1
    h.process.mineByName('diamond_ore')
    worker.resolve(0, { locations: [posOf(2, 64, 2), posOf(10, 64, 10)], dropped: [] })
    await new Promise(resolve => setImmediate(resolve))
    h.process.onTick(false, true)
    await new Promise(resolve => setImmediate(resolve))
    expect(worker.requests).toHaveLength(2)

    // calcFailed blacklists the closest ore while the periodic scan is still in flight.
    const failed = h.process.onTick(true, true)!
    expectInGoal(failed.goal, 10, 64, 10)
    expect(failed.goal!.isInGoal(2, 64, 2)).toBe(false)

    // The stale worker result still contains the now-blacklisted ore; apply filters it out.
    worker.resolve(1, { locations: [posOf(2, 64, 2), posOf(10, 64, 10)], dropped: [] })
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    const cmd = h.process.onTick(false, true)!
    expectInGoal(cmd.goal, 10, 64, 10)
    expect(cmd.goal!.isInGoal(2, 64, 2)).toBe(false)
    if (worker.requests.length > 2) {
      worker.resolve(2, { locations: [posOf(10, 64, 10)], dropped: [] })
      await new Promise(resolve => setImmediate(resolve))
    }
  })

  it('ignores stale scan results after cancel and new mine requests, and appends remaining dropped items', async () => {
    const world = new LoadedWorld().setLoaded(3, 64, 3, 'air')
    const worker = new FakeAsyncScanWorker()
    const h = makeHarness({
      world,
      scanWorker: worker,
      entities: [itemEntity(posOf(3, 64, 3), item('diamond'))]
    })
    h.process.mineByName('diamond_ore')
    expect(worker.requests[0]!.dropped).toEqual([{ x: 3, y: 64, z: 3 }])
    h.process.cancel()
    expect(h.process.isActive()).toBe(false)

    h.process.mineByName('diamond_ore')
    expect(worker.requests).toHaveLength(1)
    worker.resolve(0, { locations: [posOf(5, 64, 5)], dropped: [posOf(3, 64, 3)] })
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    expect(h.process.isActive()).toBe(true)
    expect(worker.requests).toHaveLength(2)
    expect((worker.requests[1]!.filter as ScanFilterEntry[]).map(e => e.block)).toEqual(['diamond_ore'])

    // The stale first result (5,64,5) was ignored; the second worker result's dropped remainder is appended.
    worker.resolve(1, { locations: [], dropped: [posOf(3, 64, 3)] })
    await new Promise(resolve => setImmediate(resolve))
    const cmd = h.process.onTick(false, true)!
    expect(cmd.commandType).toBe(PathingCommandType.REVALIDATE_GOAL_AND_PATH)
    expectInGoal(cmd.goal, 3, 64, 3)
    expect(cmd.goal!.isInGoal(5, 64, 5)).toBe(false)
  })

  it('passes the cache directory to the scan worker without doing a synchronous main-thread preload', async () => {
    const worker = new FakeAsyncScanWorker()
    const h = makeHarness({ scanWorker: worker })
    h.cached.locations.set('chest', [posOf(25, 64, 25)])
    h.process.mineByName('chest')
    expect(h.cached.calls).toEqual([])
    expect(worker.requests).toHaveLength(1)
    expect(worker.requests[0]!.cacheDirectory).toBe('/fake/cache')
    expect((worker.requests[0]!.filter as ScanFilterEntry[]).map(e => e.block)).toEqual(['chest'])
    worker.resolve(0, { locations: [posOf(25, 64, 25)], dropped: [] })
    await new Promise(resolve => setImmediate(resolve))
    expect(h.process.onTick(false, true)!.goal!.isInGoal(25, 64, 25)).toBe(true)
  })

  it('falls back to a main-thread scan on worker failure without cancelling, logs once, and recovers when the worker returns', async () => {
    const world = new LoadedWorld().setLoaded(5, 64, 5, 'diamond_ore')
    const worker = new FakeAsyncScanWorker()
    const h = makeHarness({ world, scanWorker: worker })
    h.settings.exploreForBlocks.value = false
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      h.process.mineByName('diamond_ore')
      worker.reject(0, new Error('scan boom'))
      await new Promise(resolve => setImmediate(resolve))
      await new Promise(resolve => setImmediate(resolve))
      expect(errorSpy).not.toHaveBeenCalled()
      expect(h.logs.debug.filter(m => m.includes('worker scan failed'))).toHaveLength(1)
      expect(h.process.isActive()).toBe(true)
      const cmd = h.process.onTick(false, true)!
      expect(cmd.commandType).toBe(PathingCommandType.REVALIDATE_GOAL_AND_PATH)
      expectInGoal(cmd.goal, 5, 64, 5)

      // A second failure while the worker is still down falls back again but does not spam logs.
      h.process.mineByName('diamond_ore')
      expect(worker.requests).toHaveLength(2)
      worker.reject(1, new Error('still down'))
      await new Promise(resolve => setImmediate(resolve))
      await new Promise(resolve => setImmediate(resolve))
      expect(h.process.isActive()).toBe(true)
      expect(h.logs.debug.filter(m => m.includes('worker scan failed'))).toHaveLength(1)
      expect(errorSpy).not.toHaveBeenCalled()

      // When the worker returns, its result is used and a future failure logs anew.
      h.process.mineByName('diamond_ore')
      expect(worker.requests).toHaveLength(3)
      worker.resolve(2, { locations: [posOf(5, 64, 5)], dropped: [] })
      await new Promise(resolve => setImmediate(resolve))
      expectInGoal(h.process.onTick(false, true)!.goal, 5, 64, 5)
      h.process.mineByName('diamond_ore')
      worker.reject(3, new Error('third failure'))
      await new Promise(resolve => setImmediate(resolve))
      await new Promise(resolve => setImmediate(resolve))
      expect(h.logs.debug.filter(m => m.includes('worker scan failed'))).toHaveLength(2)
    } finally {
      errorSpy.mockRestore()
    }
  })

})

class FakeAsyncScanWorker {
  readonly requests: PathScanRequest[] = []
  private readonly pending: Array<{
    resolve: (outcome: PathScanOutcome) => void
    reject: (error: Error) => void
  }> = []

  scan (request: PathScanRequest): Promise<PathScanOutcome> {
    this.requests.push(request)
    return new Promise<PathScanOutcome>((resolve, reject) => {
      this.pending.push({ resolve, reject })
    })
  }

  resolve (index: number, outcome: PathScanOutcome): void {
    this.pending[index]!.resolve(outcome)
  }

  reject (index: number, error: Error): void {
    this.pending[index]!.reject(error)
  }
}
