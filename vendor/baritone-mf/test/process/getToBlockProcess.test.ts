import { describe, expect, it, vi } from 'vitest'
import { Vec3 } from 'vec3'
import { GetToBlockProcess } from '../../src/process/GetToBlockProcess'
import { Settings } from '../../src/api/Settings'
import { BlockOptionalMeta } from '../../src/api/utils/BlockOptionalMeta'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { Direction } from '../../src/api/utils/Direction'
import { BlockHitResult } from '../../src/api/utils/HitResult'
import { Input } from '../../src/api/utils/input/Input'
import { PathingCommandType } from '../../src/api/process/PathingCommandType'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import { GoalComposite } from '../../src/api/pathing/goals/GoalComposite'
import { GoalGetToBlock } from '../../src/api/pathing/goals/GoalGetToBlock'
import { GoalRunAwayNoGoal } from '../../src/api/pathing/goals/GoalRunAwayNoGoal'
import { goalFromJSON } from '../../src/api/pathing/goals/goalSupport'
import { GoalTwoBlocks } from '../../src/api/pathing/goals/GoalTwoBlocks'
import { BlockState } from '../../src/utils/BlockState'
import { IWorldData } from '../../src/api/cache/IWorldData'
import type { ICachedWorld } from '../../src/api/cache/ICachedWorld'
import type { IWaypointCollection } from '../../src/api/cache/IWaypointCollection'
import type { IBaritone } from '../../src/api/IBaritone'
import type { IPathingBehavior } from '../../src/api/behavior/IPathingBehavior'
import type { ILookBehavior } from '../../src/api/behavior/ILookBehavior'
import type { IInputOverrideHandler } from '../../src/api/utils/IInputOverrideHandler'
import type { Rotation } from '../../src/api/utils/Rotation'
import type { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import type { PathScanOutcome, PathScanRequest } from '../../src/worker/pathWorkerClient'
import type { ScanFilterEntry } from '../../src/worker/protocol'
import { TestContext, TestPlayer, TestWorld } from '../pathing/movement/helpers'

const STONE = BlockState.fromName('stone')
const AIR = BlockState.fromName('air')

class LoadedChunkWorld extends TestWorld {
  private readonly loadedChunks = new Set<string>()

  constructor (minY = 0, height = 32) {
    super({ minY, height })
  }

  loadChunk (chunkX: number, chunkZ: number): this {
    this.loadedChunks.add(`${chunkX},${chunkZ}`)
    return this
  }

  override hasChunk (chunkX: number, chunkZ: number): boolean {
    return this.loadedChunks.has(`${chunkX},${chunkZ}`)
  }

  override isLoaded (x: number, z: number): boolean {
    return this.hasChunk(x >> 4, z >> 4)
  }

  override getState (x: number, y: number, z: number): BlockState | null {
    if (!this.hasChunk(x >> 4, z >> 4)) return null
    return super.getState(x, y, z)
  }
}

function makeWorldData (cached: Partial<ICachedWorld> = {}): IWorldData {
  const cachedWorld: ICachedWorld = {
    getRegion: () => null,
    queueForPacking: () => {},
    isCached: () => false,
    getLocationsOf: () => [],
    reloadAllFromDisk: () => {},
    save: () => {},
    ...cached
  }
  const waypoints: IWaypointCollection = {
    addWaypoint: () => {},
    removeWaypoint: () => {},
    getMostRecentByTag: () => null,
    getByTag: () => new Set(),
    getAllWaypoints: () => new Set()
  }
  return {
    getCachedWorld: () => cachedWorld,
    getWaypoints: () => waypoints,
    dimension: { name: 'overworld', logicalHeight: 384, minY: -64 }
  } as unknown as IWorldData
}

interface SetupOptions {
  world?: LoadedChunkWorld
  settings?: Settings
  playerPos?: { x: number; y: number; z: number }
  cached?: Partial<ICachedWorld>
  pathStart?: BetterBlockPos
  scanWorker?: { scan(request: PathScanRequest): Promise<PathScanOutcome> }
}

function setup (opts: SetupOptions = {}) {
  const settings = opts.settings ?? new Settings()
  if (opts.settings === undefined) {
    // Keep periodic scans opt-in per test.
    settings.mineGoalUpdateInterval.value = 0
  }
  const world = opts.world ?? new LoadedChunkWorld().loadChunk(0, 0)
  const pos = opts.playerPos ?? { x: 0.5, y: 5, z: 0.5 }
  const player = new TestPlayer({ pos })
  const worldData = makeWorldData(opts.cached)
  const ctx = new TestContext({ world, player, settings, worldData })
  const pathStart: BetterBlockPos = opts.pathStart ?? ctx.playerFeet()
  const pathingBehavior = {
    pathStart: () => pathStart
  } as unknown as IPathingBehavior
  const lookTargets: Array<{ rotation: Rotation; blockInteract: boolean }> = []
  const lookBehavior = {
    updateTarget: (rotation: Rotation, blockInteract: boolean) => lookTargets.push({ rotation, blockInteract })
  } as unknown as ILookBehavior
  const forcedInputs = new Map<Input, boolean>()
  const inputOverrideHandler = {
    clearAllKeys: () => forcedInputs.clear(),
    setInputForceState: (input: Input, forced: boolean) => forcedInputs.set(input, forced),
    isInputForcedDown: (input: Input) => forcedInputs.get(input) ?? false
  } as unknown as IInputOverrideHandler
  const logs = { direct: [] as string[], debug: [] as string[], notification: [] as string[] }
  const baritoneObject: Record<string, unknown> = {
    settings: () => settings,
    getPlayerContext: () => ctx,
    getPathingBehavior: () => pathingBehavior,
    getLookBehavior: () => lookBehavior,
    getInputOverrideHandler: () => inputOverrideHandler,
    logDirect: (message: string) => logs.direct.push(message),
    logNotification: (message: string) => logs.notification.push(message),
    logDebug: (message: string) => logs.debug.push(message)
  }
  if (opts.scanWorker !== undefined) {
    baritoneObject.pathWorker = opts.scanWorker
  }
  const baritone = baritoneObject as unknown as IBaritone
  const process = new GetToBlockProcess(baritone)
  return { process, settings, world, ctx, player, lookTargets, forcedInputs, logs, baritone }
}

describe('GetToBlockProcess', () => {
  it('starts inactive and uses the upstream BaritoneProcessHelper defaults', () => {
    const { process } = setup()
    expect(process.isActive()).toBe(false)
    expect(process.isTemporary()).toBe(false)
    expect(process.priority()).toBe(-1)
    expect(process.displayName()).toBe('INACTIVE')
  })

  it('getToBlock scans loaded chunks and returns a REVALIDATE command for the GoalGetToBlock composite', () => {
    const world = new LoadedChunkWorld().loadChunk(0, 0).set(5, 5, 5, STONE)
    const { process } = setup({ world })
    process.getToBlock(new BlockOptionalMeta('stone'))
    expect(process.isActive()).toBe(true)
    expect(process.displayName0()).toBe(
      'Get To BlockOptionalMeta{block=Block{minecraft:stone},properties={}}, 1 known locations'
    )
    const cmd = process.onTick(false, true)!
    expect(cmd.commandType).toBe(PathingCommandType.REVALIDATE_GOAL_AND_PATH)
    expect(cmd.goal).toBeInstanceOf(GoalComposite)
    const goals = (cmd.goal as GoalComposite).goals()
    expect(goals).toHaveLength(1)
    expect(goals[0]).toBeInstanceOf(GoalGetToBlock)
    expect(goals[0]!.isInGoal(6, 5, 5)).toBe(true)
    expect(goals[0]!.isInGoal(10, 5, 10)).toBe(false)
  })

  it('explores with a serializable GoalRunAwayNoGoal when no locations are known', () => {
    const world = new LoadedChunkWorld().loadChunk(0, 0)
    const { process } = setup({ world })
    process.getToBlock(new BlockOptionalMeta('stone'))
    expect(process.displayName0()).toBe(
      'Exploring randomly to find BlockOptionalMeta{block=Block{minecraft:stone},properties={}}, no known locations'
    )
    const cmd = process.onTick(false, true)!
    expect(cmd.commandType).toBe(PathingCommandType.FORCE_REVALIDATE_GOAL_AND_PATH)
    expect(cmd.goal).toBeInstanceOf(GoalRunAwayNoGoal)
    expect(cmd.goal!.isInGoal(0, 5, 0)).toBe(false)
    expect(cmd.goal!.heuristicAtGoal?.()).toBe(Number.NEGATIVE_INFINITY)
    // the 3-arg heap heuristic stays the real distance heuristic so worker A* can make progress
    expect(Number.isFinite(cmd.goal!.heuristic(10, 5, 0))).toBe(true)
    expect(cmd.goal!.heuristic(10, 5, 0)).toBeLessThan(0)
    // survives the worker JSON codec with overrides intact
    const restored = goalFromJSON(cmd.goal!.toJSON())!
    expect(restored).toBeInstanceOf(GoalRunAwayNoGoal)
    expect(restored.isInGoal(0, 5, 0)).toBe(false)
    expect(restored.heuristicAtGoal?.()).toBe(Number.NEGATIVE_INFINITY)
    expect(restored.heuristic(10, 5, 0)).toBe(cmd.goal!.heuristic(10, 5, 0))
    expect(process.isActive()).toBe(true)
  })

  it('cancels when no locations are known and exploreForBlocks is false', () => {
    const world = new LoadedChunkWorld().loadChunk(0, 0)
    const settings = new Settings()
    settings.mineGoalUpdateInterval.value = 0
    settings.exploreForBlocks.value = false
    const { process, logs } = setup({ world, settings })
    process.getToBlock(new BlockOptionalMeta('stone'))
    const cmd = process.onTick(false, true)!
    expect(cmd.commandType).toBe(PathingCommandType.CANCEL_AND_SET_GOAL)
    expect(cmd.goal).toBeNull()
    expect(process.isActive()).toBe(false)
    expect(logs.direct).toContain(
      'No known locations of BlockOptionalMeta{block=Block{minecraft:stone},properties={}}, canceling GetToBlock'
    )

    // unsafe to cancel: stays active
    const second = setup({ world, settings })
    second.process.getToBlock(new BlockOptionalMeta('stone'))
    second.process.onTick(false, false)
    expect(second.process.isActive()).toBe(true)
  })

  it('uses cached locations for tracked blocks and only scans the world when extendCacheOnThreshold triggers', () => {
    const world = new LoadedChunkWorld().loadChunk(0, 0)
      .set(5, 5, 5, BlockState.fromName('chest'))
      .set(6, 5, 6, BlockState.fromName('chest'))
    const calls: Array<{ block: string; maximum: number; centerX: number; centerZ: number; maxRegionDistanceSq: number }> = []
    const cached = {
      getLocationsOf: (block: string, maximum: number, centerX: number, centerZ: number, maxRegionDistanceSq: number) => {
        calls.push({ block, maximum, centerX, centerZ, maxRegionDistanceSq })
        return [new BlockPos(5, 5, 5)]
      }
    }
    const { process } = setup({ world, cached })
    process.getToBlock(new BlockOptionalMeta('chest'))
    expect(calls).toEqual([{
      block: 'chest',
      maximum: 10,
      centerX: 0,
      centerZ: 0,
      maxRegionDistanceSq: 2
    }])
    expect(process.displayName0()).toBe(
      'Get To BlockOptionalMeta{block=Block{minecraft:chest},properties={}}, 1 known locations'
    )

    const settings = new Settings()
    settings.mineGoalUpdateInterval.value = 0
    settings.extendCacheOnThreshold.value = true
    const second = setup({ world, cached, settings })
    second.process.getToBlock(new BlockOptionalMeta('chest'))
    expect(second.process.displayName0()).toBe(
      'Get To BlockOptionalMeta{block=Block{minecraft:chest},properties={}}, 2 known locations'
    )
  })

  it('prunes cached locations that are inside a loaded chunk but are not the target block', () => {
    const world = new LoadedChunkWorld().loadChunk(0, 0).set(5, 5, 5, STONE)
    const settings = new Settings()
    settings.mineGoalUpdateInterval.value = 0
    settings.exploreForBlocks.value = false
    const { process } = setup({
      world,
      settings,
      cached: { getLocationsOf: () => [new BlockPos(5, 5, 5)] }
    })
    process.getToBlock(new BlockOptionalMeta('chest'))
    expect(process.onTick(false, true)!.commandType).toBe(PathingCommandType.CANCEL_AND_SET_GOAL)
  })

  it('creates GoalBlock above chests with a normal cube on top and GoalTwoBlocks for portals', () => {
    const world = new LoadedChunkWorld().loadChunk(0, 0)
      .set(5, 5, 5, BlockState.fromName('chest'))
      .set(5, 6, 5, STONE)
      .set(10, 5, 10, BlockState.fromName('nether_portal'))
    const cached = {
      getLocationsOf: (block: string) => {
        if (block === 'chest') return [new BlockPos(5, 5, 5)]
        if (block === 'nether_portal') return [new BlockPos(10, 5, 10)]
        return []
      }
    }
    const { process } = setup({ world, cached })
    process.getToBlock(new BlockOptionalMeta('chest'))
    const chestGoal = (process.onTick(false, true)!.goal as GoalComposite).goals()[0]!
    expect(chestGoal).toBeInstanceOf(GoalBlock)
    expect((chestGoal as GoalBlock).x).toBe(5)
    expect((chestGoal as GoalBlock).y).toBe(6)
    expect((chestGoal as GoalBlock).z).toBe(5)

    process.getToBlock(new BlockOptionalMeta('nether_portal'))
    const portalGoal = (process.onTick(false, true)!.goal as GoalComposite).goals()[0]!
    expect(portalGoal).toBeInstanceOf(GoalTwoBlocks)

    const settings = new Settings()
    settings.mineGoalUpdateInterval.value = 0
    settings.enterPortal.value = false
    const second = setup({ world, cached, settings })
    second.process.getToBlock(new BlockOptionalMeta('nether_portal'))
    const portalGoal2 = (second.process.onTick(false, true)!.goal as GoalComposite).goals()[0]!
    expect(portalGoal2).toBeInstanceOf(GoalGetToBlock)

    const noRC = new Settings()
    noRC.mineGoalUpdateInterval.value = 0
    noRC.rightClickContainerOnArrival.value = false
    const third = setup({ world, cached, settings: noRC })
    third.process.getToBlock(new BlockOptionalMeta('chest'))
    const chestGoal2 = (third.process.onTick(false, true)!.goal as GoalComposite).goals()[0]!
    expect(chestGoal2).toBeInstanceOf(GoalGetToBlock)
  })

  it('blacklists the closest location and adjacent connected locations on failure', () => {
    const world = new LoadedChunkWorld().loadChunk(0, 0)
      .set(5, 5, 5, STONE)
      .set(6, 5, 5, STONE)
      .set(5, 5, 6, STONE)
      .set(10, 5, 10, STONE)
    const { process, logs } = setup({ world })
    process.getToBlock(new BlockOptionalMeta('stone'))
    expect(process.displayName0()).toContain('4 known locations')

    const cmd = process.onTick(true, true)!
    expect(logs.direct).toContain(
      'Unable to find any path to BlockOptionalMeta{block=Block{minecraft:stone},properties={}}, blacklisting presumably unreachable closest instances...'
    )
    expect(logs.debug).toContain(
      'Blacklisting unreachable locations [BlockPos{x=5, y=5, z=5}, BlockPos{x=6, y=5, z=5}, BlockPos{x=5, y=5, z=6}]'
    )
    expect(cmd.commandType).toBe(PathingCommandType.REVALIDATE_GOAL_AND_PATH)
    const remaining = (cmd.goal as GoalComposite).goals()[0]!
    expect(remaining.isInGoal(10, 5, 10)).toBe(true)
    expect(process.displayName0()).toContain('1 known locations')
  })

  it('blacklistClosest returns false when there is nothing left to blacklist', () => {
    const world = new LoadedChunkWorld().loadChunk(0, 0).set(5, 5, 5, STONE)
    const { process } = setup({ world })
    process.getToBlock(new BlockOptionalMeta('stone'))
    expect(process.blacklistClosest()).toBe(true)
    expect(process.displayName0()).toContain('no known locations')
    expect(process.blacklistClosest()).toBe(false)
  })

  it('calcFailed with blacklistClosestOnFailure=false cancels and loses control when safe', () => {
    const world = new LoadedChunkWorld().loadChunk(0, 0).set(5, 5, 5, STONE)
    const settings = new Settings()
    settings.mineGoalUpdateInterval.value = 0
    settings.blacklistClosestOnFailure.value = false
    const { process, logs } = setup({ world, settings })
    process.getToBlock(new BlockOptionalMeta('stone'))
    const cmd = process.onTick(true, true)!
    expect(cmd.commandType).toBe(PathingCommandType.CANCEL_AND_SET_GOAL)
    expect(cmd.goal).not.toBeNull()
    expect(process.isActive()).toBe(false)
    expect(logs.direct).toContain(
      'Unable to find any path to BlockOptionalMeta{block=Block{minecraft:stone},properties={}}, canceling GetToBlock'
    )

    const unsafe = setup({ world, settings })
    unsafe.process.getToBlock(new BlockOptionalMeta('stone'))
    unsafe.process.onTick(true, false)
    expect(unsafe.process.isActive()).toBe(true)
  })

  it('periodically rescans via a microtask when mineGoalUpdateInterval fires', async () => {
    const world = new LoadedChunkWorld().loadChunk(0, 0).set(5, 5, 5, STONE)
    const settings = new Settings()
    settings.mineGoalUpdateInterval.value = 1
    const { process } = setup({ world, settings })
    process.getToBlock(new BlockOptionalMeta('stone'))
    expect(process.displayName0()).toContain('1 known locations')

    world.set(7, 5, 7, STONE)
    process.onTick(false, true)
    expect(process.displayName0()).toContain('1 known locations')
    await Promise.resolve()
    expect(process.displayName0()).toContain('2 known locations')
  })

  it('loses control and clears inputs on arrival when no right click is needed', () => {
    const world = new LoadedChunkWorld().loadChunk(0, 0).set(5, 5, 5, STONE)
    const { process, forcedInputs } = setup({ world, playerPos: { x: 6.5, y: 5, z: 5.5 } })
    forcedInputs.set(Input.CLICK_LEFT, true)
    process.getToBlock(new BlockOptionalMeta('stone'))
    const cmd = process.onTick(false, true)!
    expect(cmd.commandType).toBe(PathingCommandType.CANCEL_AND_SET_GOAL)
    expect(cmd.goal).toBeNull()
    expect(process.isActive()).toBe(false)
    expect(forcedInputs.size).toBe(0)
  })

  it('right-clicks container blocks on arrival, awaiting the container menu then completing', () => {
    const world = new LoadedChunkWorld().loadChunk(0, 0).set(5, 5, 5, BlockState.fromName('chest'))
    const cached = { getLocationsOf: () => [new BlockPos(5, 5, 5)] }
    const { process, ctx, player, lookTargets, forcedInputs } = setup({
      world,
      playerPos: { x: 6.5, y: 5, z: 5.5 },
      cached
    })
    ctx.objectLook = new BlockHitResult(new Vec3(5.5, 5.5, 5.5), Direction.UP, new BlockPos(5, 5, 5))
    process.getToBlock(new BlockOptionalMeta('chest'))

    const first = process.onTick(false, true)!
    expect(first.commandType).toBe(PathingCommandType.REVALIDATE_GOAL_AND_PATH)
    expect(lookTargets).toHaveLength(1)
    expect(forcedInputs.get(Input.CLICK_RIGHT)).toBe(true)
    expect(process.isActive()).toBe(true)

    player.containerMenu = { containerId: 1 }
    const second = process.onTick(false, true)!
    expect(second.commandType).toBe(PathingCommandType.CANCEL_AND_SET_GOAL)
    expect(second.goal).toBeNull()
    expect(process.isActive()).toBe(false)
    expect(forcedInputs.size).toBe(0)
  })

  it('logs a right click timeout after 20 ticks', () => {
    const world = new LoadedChunkWorld().loadChunk(0, 0).set(5, 5, 5, BlockState.fromName('chest'))
    const cached = { getLocationsOf: () => [new BlockPos(5, 5, 5)] }
    const { process, logs } = setup({
      world,
      playerPos: { x: 6.5, y: 5, z: 5.5 },
      cached
    })
    process.getToBlock(new BlockOptionalMeta('chest'))
    for (let i = 0; i < 21; i++) {
      expect(process.onTick(false, true)!.commandType).toBe(PathingCommandType.REVALIDATE_GOAL_AND_PATH)
    }
    const final = process.onTick(false, true)!
    expect(final.commandType).toBe(PathingCommandType.CANCEL_AND_SET_GOAL)
    expect(logs.direct).toContain('Right click timed out')
    expect(process.isActive()).toBe(false)
  })

  it('onLostControl resets state and clears all keys', () => {
    const world = new LoadedChunkWorld().loadChunk(0, 0).set(5, 5, 5, STONE)
    const { process, forcedInputs } = setup({ world })
    forcedInputs.set(Input.JUMP, true)
    process.getToBlock(new BlockOptionalMeta('stone'))
    process.onLostControl()
    expect(process.isActive()).toBe(false)
    expect(forcedInputs.size).toBe(0)
    expect(process.displayName()).toBe('INACTIVE')
  })

  it('offloads getToBlock rescans to the async worker and pauses while the initial scan is pending', async () => {
    const world = new LoadedChunkWorld().loadChunk(0, 0).set(5, 5, 5, STONE)
    const worker = new FakeAsyncScanWorker()
    const { process } = setup({ world, scanWorker: worker })
    process.getToBlock(new BlockOptionalMeta('stone'))
    expect(process.isActive()).toBe(true)
    expect(worker.requests).toHaveLength(1)
    const request = worker.requests[0]!
    expect(request.max).toBe(64)
    expect(request.breakCostMultiplier).toBe(1)
    expect(request.alreadyKnown).toEqual([])
    expect(request.blacklist).toEqual([])
    expect(request.dropped).toEqual([])
    expect((request.filter as ScanFilterEntry[]).map(e => e.block)).toEqual(['stone'])
    expect(request.context.player.position).toEqual([0.5, 5, 0.5])
    expect(process.displayName0()).toContain('no known locations')

    const waiting = process.onTick(false, true)!
    expect(waiting.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(process.isActive()).toBe(true)
    expect(worker.requests).toHaveLength(1)

    worker.resolve(0, { locations: [new BlockPos(5, 5, 5)], dropped: [] })
    await new Promise(resolve => setImmediate(resolve))
    expect(process.displayName0()).toContain('1 known locations')
    const cmd = process.onTick(false, true)!
    expect(cmd.commandType).toBe(PathingCommandType.REVALIDATE_GOAL_AND_PATH)
    expect(cmd.goal!.isInGoal(6, 5, 5)).toBe(true)
  })

  it('keeps last known locations while a rescan is in flight and coalesces re-requests', async () => {
    const world = new LoadedChunkWorld().loadChunk(0, 0).set(5, 5, 5, STONE)
    const worker = new FakeAsyncScanWorker()
    const settings = new Settings()
    settings.mineGoalUpdateInterval.value = 1
    const { process } = setup({ world, settings, scanWorker: worker })
    process.getToBlock(new BlockOptionalMeta('stone'))
    worker.resolve(0, { locations: [new BlockPos(5, 5, 5)], dropped: [] })
    await new Promise(resolve => setImmediate(resolve))

    const first = process.onTick(false, true)!
    expect(first.goal!.isInGoal(6, 5, 5)).toBe(true)
    await new Promise(resolve => setImmediate(resolve))
    expect(worker.requests).toHaveLength(2)
    expect(worker.requests[1]!.alreadyKnown).toEqual([{ x: 5, y: 5, z: 5 }])

    const second = process.onTick(false, true)!
    expect(second.goal!.isInGoal(6, 5, 5)).toBe(true)
    const third = process.onTick(false, true)!
    expect(third.goal!.isInGoal(6, 5, 5)).toBe(true)
    expect(worker.requests).toHaveLength(2)

    worker.resolve(1, { locations: [new BlockPos(10, 5, 10)], dropped: [] })
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    expect(worker.requests).toHaveLength(3)
    expect(worker.requests[2]!.alreadyKnown).toEqual([{ x: 5, y: 5, z: 5 }])
    worker.resolve(2, { locations: [new BlockPos(10, 5, 10)], dropped: [] })
    await new Promise(resolve => setImmediate(resolve))
    expect(process.displayName0()).toContain('1 known locations')
    expect(process.onTick(false, true)!.goal!.isInGoal(11, 5, 10)).toBe(true)
    expect(worker.requests).toHaveLength(3)
  })

  it('ignores stale target results when getToBlock changes target mid-scan', async () => {
    const world = new LoadedChunkWorld().loadChunk(0, 0)
      .set(5, 5, 5, STONE)
      .set(7, 5, 7, BlockState.fromName('chest'))
    const worker = new FakeAsyncScanWorker()
    const { process } = setup({ world, scanWorker: worker })
    process.getToBlock(new BlockOptionalMeta('stone'))
    process.getToBlock(new BlockOptionalMeta('chest'))
    expect(worker.requests).toHaveLength(1)
    worker.resolve(0, { locations: [new BlockPos(5, 5, 5)], dropped: [] })
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    expect(worker.requests).toHaveLength(2)
    expect((worker.requests[1]!.filter as ScanFilterEntry[]).map(e => e.block)).toEqual(['chest'])
    expect(process.displayName0()).toContain('no known locations')
    worker.resolve(1, { locations: [new BlockPos(7, 5, 7)], dropped: [] })
    await new Promise(resolve => setImmediate(resolve))
    expect(process.displayName0()).toContain('1 known locations')
    const cmd = process.onTick(false, true)!
    expect(cmd.goal!.isInGoal(8, 5, 7)).toBe(true)
    expect(cmd.goal!.isInGoal(5, 5, 5)).toBe(false)
  })

  it('filters worker scan results against the current blacklist and sends it in rescans', async () => {
    const world = new LoadedChunkWorld().loadChunk(0, 0).set(5, 5, 5, STONE).set(10, 5, 10, STONE)
    const settings = new Settings()
    settings.mineGoalUpdateInterval.value = 1
    const worker = new FakeAsyncScanWorker()
    const { process } = setup({ world, settings, scanWorker: worker })
    process.getToBlock(new BlockOptionalMeta('stone'))
    worker.resolve(0, {
      locations: [new BlockPos(5, 5, 5), new BlockPos(10, 5, 10)],
      dropped: []
    })
    await new Promise(resolve => setImmediate(resolve))
    expect(process.displayName0()).toContain('2 known locations')
    expect(process.blacklistClosest()).toBe(true)
    expect(process.displayName0()).toContain('1 known locations')

    process.onTick(false, true)
    await new Promise(resolve => setImmediate(resolve))
    expect(worker.requests).toHaveLength(2)
    expect(worker.requests[1]!.blacklist).toEqual([{ x: 5, y: 5, z: 5 }])
    // Worker returns the blacklisted location again; the current blacklist filters it on apply.
    worker.resolve(1, {
      locations: [new BlockPos(5, 5, 5), new BlockPos(10, 5, 10)],
      dropped: []
    })
    await new Promise(resolve => setImmediate(resolve))
    expect(process.displayName0()).toContain('1 known locations')
    const cmd = process.onTick(false, true)!
    expect(cmd.goal!.isInGoal(11, 5, 10)).toBe(true)
    expect(cmd.goal!.isInGoal(6, 5, 5)).toBe(false)
  })

  it('falls back to a main-thread scan on worker failure, logs once, and recovers when the worker returns', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const world = new LoadedChunkWorld().loadChunk(0, 0).set(5, 5, 5, STONE)
      const worker = new FakeAsyncScanWorker()
      const { process, logs } = setup({ world, scanWorker: worker })
      process.getToBlock(new BlockOptionalMeta('stone'))
      worker.reject(0, new Error('get scan boom'))
      await new Promise(resolve => setImmediate(resolve))
      await new Promise(resolve => setImmediate(resolve))
      expect(errorSpy).not.toHaveBeenCalled()
      expect(logs.debug.filter(m => m.includes('worker scan failed'))).toHaveLength(1)
      expect(process.isActive()).toBe(true)
      expect(process.displayName0()).toContain('1 known locations')
      const cmd = process.onTick(false, true)!
      expect(cmd.commandType).toBe(PathingCommandType.REVALIDATE_GOAL_AND_PATH)
      expect(cmd.goal!.isInGoal(6, 5, 5)).toBe(true)

      // Worker recovers: successful result resets the failure state.
      process.getToBlock(new BlockOptionalMeta('stone'))
      expect(worker.requests).toHaveLength(2)
      worker.resolve(1, { locations: [new BlockPos(5, 5, 5)], dropped: [] })
      await new Promise(resolve => setImmediate(resolve))
      expect(process.displayName0()).toContain('1 known locations')

      // A later failure logs once for the new failure state.
      process.getToBlock(new BlockOptionalMeta('stone'))
      worker.reject(2, new Error('later failure'))
      await new Promise(resolve => setImmediate(resolve))
      await new Promise(resolve => setImmediate(resolve))
      expect(process.displayName0()).toContain('1 known locations')
      expect(logs.debug.filter(m => m.includes('worker scan failed'))).toHaveLength(2)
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
