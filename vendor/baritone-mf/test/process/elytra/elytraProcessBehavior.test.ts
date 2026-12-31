import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import { Settings } from '../../../src/api/Settings'
import { BetterBlockPos } from '../../../src/api/utils/BetterBlockPos'
import { BlockPos } from '../../../src/api/utils/BlockPos'
import { GoalBlock } from '../../../src/api/pathing/goals/GoalBlock'
import { GoalXZ } from '../../../src/api/pathing/goals/GoalXZ'
import { GoalNear } from '../../../src/api/pathing/goals/GoalNear'
import { GoalYLevel } from '../../../src/api/pathing/goals/GoalYLevel'
import { PathingCommandType } from '../../../src/api/process/PathingCommandType'
import { COST_INF } from '../../../src/api/pathing/movement/ActionCosts'
import { State } from '../../../src/process/elytra/ElytraState'
import { ElytraBehavior } from '../../../src/process/elytra/ElytraBehavior'
import { ElytraProcess } from '../../../src/process/ElytraProcess'
import { PathingCommandContext } from '../../../src/utils/PathingCommandContext'
import { TickEvent, TickType } from '../../../src/api/event/events/TickEvent'
import { EventState } from '../../../src/api/event/events/type/EventState'
import type { IElytraProcess } from '../../../src/api/process/IElytraProcess'
import type { EntityLike } from '../../../src/api/utils/EntityLike'
import type { PathingCommand } from '../../../src/api/process/PathingCommand'
import type { IPathExecutor } from '../../../src/api/pathing/path/IPathExecutor'
import type { IPath } from '../../../src/api/pathing/calc/IPath'
import type { IMovement } from '../../../src/api/pathing/movement/IMovement'
import type { Goal } from '../../../src/api/pathing/goals/Goal'
import { MovementFall } from '../../../src/pathing/movement/movements/MovementFall'
import { Movement } from '../../../src/pathing/movement/Movement'
import { makeHarness, createProcessIn, makeItem, EMPTY_ITEM, NETHERRACK, waitFor } from './fakeElytraHarness'
import { createFakeElytraWorkerFactory } from './fakeElytraWorker'

function syntheticWorker () {
  return createFakeElytraWorkerFactory((_data, emit) => message => {
    if (message.type !== 'pathFind') return
    const blocks: [number, number, number][] = [[message.x1, message.y1, message.z1]]
    if (message.x2 !== message.x1 || message.y2 !== message.y1 || message.z2 !== message.z1) {
      blocks.push([message.x2, message.y2, message.z2])
    }
    emit({
      type: 'pathFindResult',
      id: message.id,
      segment: { finished: true, blocks }
    })
  })
}

describe('ElytraProcess', () => {
  it('starts inactive with upstream state descriptions and pathTo computes a path', async () => {
    const harness = makeHarness()
    const { world, player, look, input } = harness
    world.loadChunk(0, 0)
    world.setBlock(0, 0, 0, NETHERRACK) // keep the chunk non-empty for repack
    const worker = syntheticWorker()
    const process = createProcessIn(harness, { createWorker: worker.createWorker })

    expect(process.isActive()).toBe(false)
    expect(process.displayName()).toBe('INACTIVE')
    expect(process.displayName0()).toBe('Elytra - Begin flying')
    expect(process.priority()).toBe(0)
    expect(process.isLoaded()).toBe(true)
    expect(process.isSafeToCancel()).toBe(true)
    expect(process.currentDestination()).toBeNull()
    expect(process.getPath()).toEqual([])

    process.pathTo(new GoalBlock(10, 64, 0))
    expect(process.isActive()).toBe(true)
    expect(process.isTemporary()).toBe(false)
    expect(process.currentDestination()).toEqual(new BlockPos(10, 64, 0))
    expect(process.isSafeToCancel()).toBe(false)
    await waitFor(() => process.getPath().length > 0)
    expect(process.getPath()).toEqual([new BetterBlockPos(0, 64, 0), new BetterBlockPos(10, 64, 0)])
    expect(process.displayName0()).toBe('Elytra - Begin flying')

    // Repack queued and processed non-empty loaded chunk before the path search barrier.
    const packed = worker.posted.filter(m => m.type === 'chunkPacked')
    expect(packed).toHaveLength(1)
    expect(packed[0]).toMatchObject({ type: 'chunkPacked', chunkX: 0, chunkZ: 0 })

    // GoalXZ uses y=64.
    process.pathTo(new GoalXZ(20, 30))
    await waitFor(() => process.getPath().length > 0 && process.getPath().at(-1)!.x === 20)
    expect(process.currentDestination()).toEqual(new BlockPos(20, 64, 30))
    expect(process.getPath().at(-1)).toEqual(new BetterBlockPos(20, 64, 30))

    // Unsupported goal type.
    expect(() => process.pathTo(new GoalNear(0, 64, 0, 2))).toThrow('The goal must be a GoalXZ or GoalBlock')

    // Fall-flying tick steers the look target and returns CANCEL_AND_SET_GOAL.
    player.fallFlying = true
    player.onGroundFlag = false
    look.targets.length = 0
    input.clearCalls = 0
    const cmd = process.onTick(false, true)!
    expect(cmd.commandType).toBe(PathingCommandType.CANCEL_AND_SET_GOAL)
    expect(input.clearCalls).toBeGreaterThan(0)
    expect(look.targets.length).toBeGreaterThan(0)
  })

  it('validates destination and player bounds, including nether roof settings', async () => {
    const harness = makeHarness()
    const { world, player, settings } = harness
    world.loadChunk(0, 0)
    world.setBlock(0, 0, 0, NETHERRACK)
    const process = createProcessIn(harness, { createWorker: syntheticWorker().createWorker })

    // Nether roof disallowed by default: maxY is exclusive 127.
    expect(() => process.pathTo(new BlockPos(0, 127, 0))).toThrow('The goal must be within bounds to use elytra flight.')
    expect(() => process.pathTo(new BlockPos(0, -1, 0))).toThrow('The goal must be within bounds to use elytra flight.')

    player.pos = new Vec3(0.5, 130, 0.5)
    expect(() => process.pathTo(new BlockPos(0, 64, 0))).toThrow('The player must be within bounds to use elytra flight.')
    player.pos = new Vec3(0.5, 64, 0.5)

    process.pathTo(new BlockPos(0, 126, 0))
    await waitFor(() => process.getPath().length > 0)
    expect(process.currentDestination()).toEqual(new BlockPos(0, 126, 0))
    process.onLostControl()
    expect(process.isActive()).toBe(false)

    settings.elytraAllowAboveRoof.value = true
    process.pathTo(new BlockPos(0, 130, 0))
    expect(process.isActive()).toBe(true)
    expect(process.currentDestination()).toEqual(new BlockPos(0, 130, 0))
    process.onLostControl()
  })

  it('resets and recalculates when the nether seed setting changes', async () => {
    const harness = makeHarness()
    const { world, settings, host } = harness
    world.loadChunk(0, 0)
    world.setBlock(0, 0, 0, NETHERRACK)
    const process = createProcessIn(harness, { createWorker: syntheticWorker().createWorker })
    process.pathTo(new GoalBlock(10, 64, 0))
    await waitFor(() => process.getPath().length > 0)
    const oldBehavior = process.behavior
    const oldSeed = oldBehavior!.npfContext.getSeed()
    expect(oldSeed).toBe(146008555100680n)

    settings.elytraNetherSeed.value = 12345
    const cmd = process.onTick(false, true) as PathingCommand
    expect(cmd.commandType).toBe(PathingCommandType.CANCEL_AND_SET_GOAL)
    expect(host.logs.some(l => l.message === 'Nether seed changed, recalculating path')).toBe(true)
    expect(process.behavior).not.toBe(oldBehavior)
    expect(process.behavior!.npfContext.getSeed()).toBe(12345n)
    await waitFor(() => process.getPath().length > 0)
    expect(process.currentDestination()).toEqual(new BlockPos(10, 64, 0))
  })

  it('skips empty chunks when repacking', async () => {
    const harness = makeHarness()
    const { world } = harness
    world.loadChunk(0, 0)
    world.setBlock(3, 0, 3, NETHERRACK)
    world.loadChunk(1, 0) // empty
    world.loadChunk(2, 0)
    world.setBlock(32, 0, 0, NETHERRACK)
    const worker = syntheticWorker()
    const process = createProcessIn(harness, { createWorker: worker.createWorker })
    process.pathTo(new GoalBlock(10, 64, 0))
    await waitFor(() => process.getPath().length > 0)
    const packedChunks = worker.posted
      .filter(m => m.type === 'chunkPacked')
      .map(m => (m as { chunkX: number; chunkZ: number }))
    expect(packedChunks.map(c => [c.chunkX, c.chunkZ])).toEqual(expect.arrayContaining([[0, 0], [2, 0]]))
    expect(packedChunks.some(c => c.chunkX === 1 && c.chunkZ === 0)).toBe(false)
  })

  it('reports safety landing conditions from elytra durability and firework counts', () => {
    const harness = makeHarness()
    const { player, settings } = harness
    const process = createProcessIn(harness)
    settings.elytraMinFireworksBeforeLanding.value = 5
    settings.elytraMinimumDurability.value = 5
    const rockets = (count: number) => makeItem('firework_rocket', {
      count,
      component: { flightDuration: 1, explosions: [] }
    })
    player.chest = makeItem('elytra', { maxDamage: 432, damage: 0 })
    player.items[0] = rockets(6)
    expect(process.shouldLandForSafety()).toBe(false)

    player.items[0] = rockets(5)
    expect(process.shouldLandForSafety()).toBe(true)

    player.items[0] = rockets(6)
    player.chest = makeItem('elytra', { maxDamage: 432, damage: 428 }) // remaining 4 < 5
    expect(process.shouldLandForSafety()).toBe(true)
    player.chest = makeItem('elytra', { maxDamage: 432, damage: 427 }) // remaining 5
    expect(process.shouldLandForSafety()).toBe(false)

    // Explosive fireworks do not count.
    player.items[0] = makeItem('firework_rocket', {
      count: 6,
      component: { flightDuration: 1, explosions: [{}] }
    })
    expect(process.shouldLandForSafety()).toBe(true)

    // No chest elytra: unsafe.
    player.items[0] = rockets(20)
    player.chest = EMPTY_ITEM
    expect(process.shouldLandForSafety()).toBe(true)
  })

  it('finds a safe landing spot, hands off the approach path and marks bad spots', async () => {
    const harness = makeHarness()
    const { world, player, host } = harness
    world.loadChunk(0, 0)
    world.fillFloor(64, NETHERRACK)
    player.pos = new Vec3(8.5, 100, 8.5)
    const process = createProcessIn(harness, { createWorker: syntheticWorker().createWorker })
    process.pathTo(new BlockPos(8, 64, 8))
    await waitFor(() => process.getPath().length > 0)

    const start = new BetterBlockPos(8, 100, 8)
    const spot = process.findSafeLandingSpot(start)
    expect(spot).toEqual(new BetterBlockPos(8, 79, 8))
    expect(process.landingColumnHeight).toBe(15)

    process.approachLandingSpot(spot!)
    expect(process.landingApproach).not.toBeNull()
    await waitFor(() => process.landingApproach !== null && !process.landingApproach.pathManager.getPath().isEmpty())
    process.onTick(false, true)
    expect(host.logs.some(l => l.message === 'Found potential landing spot.')).toBe(true)
    expect(process.landingApproach).toBeNull()
    expect(process.landingSpot).toEqual(spot)
    expect(process.goingToLandingSpot).toBe(true)
    expect(process.reachedGoal).toBe(false)
    expect(process.behavior!.destination).toEqual(spot)

    process.state = State.LANDING
    process.landingSpotIsBad(spot!)
    expect(process.state).toBe(State.FLYING)
    expect(process.landingSpot).toBeNull()
    expect(process.goingToLandingSpot).toBe(false)
    expect(process.isNearBadLandingSpot(new BetterBlockPos(spot!.x + 2, spot!.y, spot!.z))).toBe(true)
    expect(process.isNearBadLandingSpot(new BetterBlockPos(spot!.x + 20, spot!.y, spot!.z))).toBe(false)
  })

  it('solves exactly once per flying tick and onPostTick only refreshes the nearest node when in control', async () => {
    const harness = makeHarness()
    const { world, player, control } = harness
    world.loadChunk(0, 0)
    world.setBlock(0, 0, 0, NETHERRACK)
    const process = createProcessIn(harness, { createWorker: syntheticWorker().createWorker })
    process.pathTo(new GoalBlock(10, 64, 0))
    await waitFor(() => process.getPath().length > 0)
    const behavior = process.behavior!
    let solveCalls = 0
    const behaviorAny = behavior as unknown as { solveAngles(ctx: unknown): unknown }
    const actualSolve = behaviorAny.solveAngles.bind(behavior)
    behaviorAny.solveAngles = (ctx: unknown) => {
      solveCalls++
      return actualSolve(ctx)
    }

    player.fallFlying = true
    player.pos = new Vec3(0.5, 64, 0.5)
    process.onTick(false, true)
    expect(solveCalls).toBe(1)

    // onPostTick dispatches only while in control and only updates playerNear; no extra solve.
    player.pos = new Vec3(10.5, 64, 0.5)
    behavior.pathManager.playerNear = 0
    control.inControl = null
    process.onPostTick(new TickEvent(EventState.POST, TickType.IN, 0))
    expect(behavior.pathManager.getNear()).toBe(0)
    control.inControl = process
    process.onPostTick(new TickEvent(EventState.POST, TickType.IN, 0))
    expect(behavior.pathManager.getNear()).toBe(1)
    expect(solveCalls).toBe(1)

    // The next flying tick solves once, synchronously (no deferred double solve).
    process.onTick(false, true)
    expect(solveCalls).toBe(2)
  })

  it('auto jumps using WalkOffCalculationContext when locating a fall', async () => {
    const harness = makeHarness()
    const { world, player, pathing, settings } = harness
    world.loadChunk(0, 0)
    world.setBlock(0, 0, 0, NETHERRACK)
    settings.elytraAllowAboveRoof.value = false
    const process = createProcessIn(harness, { createWorker: syntheticWorker().createWorker })
    process.pathTo(new GoalBlock(10, 64, 0))
    await waitFor(() => process.getPath().length > 0)
    player.fallFlying = false
    player.onGroundFlag = true
    settings.elytraAutoJump.value = true
    player.chest = makeItem('elytra', { maxDamage: 432, damage: 0 })
    player.items[0] = makeItem('firework_rocket', {
      count: 20,
      component: { flightDuration: 1, explosions: [] }
    })

    // First tick moves START_FLYING -> LOCATE_JUMP, sets the GoalYLevel(31) goal and requests pause with context.
    const first = process.onTick(false, true) as PathingCommandContext
    expect(first).toBeInstanceOf(PathingCommandContext)
    expect(first.commandType).toBe(PathingCommandType.SET_GOAL_AND_PAUSE)
    expect(first.goal).toBeInstanceOf(GoalYLevel)
    expect((first.goal as GoalYLevel).level).toBe(31)
    expect((first.desiredCalcContext as unknown as { allowFallIntoLava: boolean }).allowFallIntoLava).toBe(true)
    expect((first.desiredCalcContext as unknown as { minFallHeight: number }).minFallHeight).toBe(8)
    expect((first.desiredCalcContext as unknown as { maxFallHeightNoWater: number }).maxFallHeightNoWater).toBe(10000)
    expect(first.desiredCalcContext.costOfPlacingAt(0, 0, 0, undefined as never)).toBe(COST_INF)
    expect(first.desiredCalcContext.breakCostMultiplierAt(0, 0, 0, undefined as never)).toBe(COST_INF)
    expect(first.desiredCalcContext.placeBucketCost()).toBe(COST_INF)

    // Simulate a pathing executor whose goal matches and contains a MovementFall.
    const fall = new MovementFall(harness.baritone, new BetterBlockPos(2, 70, 0), new BetterBlockPos(3, 60, 0))
    const path = {
      getGoal: () => first.goal,
      movements: () => [fall as unknown as IMovement],
      positions: () => [new BetterBlockPos(2, 70, 0), new BetterBlockPos(3, 60, 0)],
      length: () => 1
    } as unknown as IPath
    const executor: IPathExecutor = { getPath: () => path, getPosition: () => 0 }
    pathing.current = executor
    const originalPathTo = process.behavior!.pathManager.pathToDestination.bind(process.behavior!.pathManager)
    let fromArg: BlockPos | null = null
    process.behavior!.pathManager.pathToDestination = (from?: BlockPos) => {
      if (from !== undefined) fromArg = from
      return from === undefined ? originalPathTo() : originalPathTo(from)
    }
    const second = process.onTick(false, true)!
    expect(process.state).toBe(State.PAUSE)
    expect(fromArg).toEqual(new BetterBlockPos(2, 65, 0)) // integer midpoint (70+60)/2
    expect(second.commandType).toBe(PathingCommandType.SET_GOAL_AND_PAUSE)
    const paused = process.onTick(false, true)!
    expect(paused.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    await waitFor(() => process.state === State.GET_TO_JUMP)

    // GET_TO_JUMP waits unless falling fast while unsafe to cancel on a fall movement.
    player.onGroundFlag = false
    player.vel = new Vec3(0, -0.5, 0)
    const waiting = process.onTick(false, true)!
    expect(waiting.commandType).toBe(PathingCommandType.SET_GOAL_AND_PATH)
    const startFlying = process.onTick(false, false)!
    expect(startFlying.commandType).toBe(PathingCommandType.CANCEL_AND_SET_GOAL)
    expect(process.state).toBe(State.START_FLYING)
    // START_FLYING branch calls secretInternalSegmentCancel and forces jump when falling.
    const cancelBefore = pathing.segmentCancelCalls
    process.state = State.START_FLYING
    process.onTick(false, false)
    expect(pathing.segmentCancelCalls).toBe(cancelBefore + 1)
  })

  it('auto swap queues three window clicks over ticks and uses fireworks', async () => {
    const harness = makeHarness()
    const { world, player, controller, host } = harness
    world.loadChunk(0, 0)
    world.setBlock(0, 0, 0, NETHERRACK)
    const process = createProcessIn(harness, { createWorker: syntheticWorker().createWorker })
    process.pathTo(new GoalBlock(10, 64, 0))
    await waitFor(() => process.getPath().length > 0)
    const behavior = process.behavior!

    player.chest = makeItem('elytra', { maxDamage: 432, damage: 430 }) // remaining 2 <= 5
    player.items[10] = makeItem('elytra', { maxDamage: 432, damage: 0 })
    behavior.tick()
    expect(behavior.invTransactionQueue.length).toBe(3)
    const tick0 = (): void => { (behavior as unknown as { onTick0(): void }).onTick0() }
    tick0()
    expect(controller.windowClicks).toHaveLength(1)
    tick0()
    tick0()
    expect(controller.windowClicks).toEqual([
      { windowId: 0, slotId: 10, button: 0, clickType: 'PICKUP' },
      { windowId: 0, slotId: 6, button: 0, clickType: 'PICKUP' },
      { windowId: 0, slotId: 10, button: 0, clickType: 'PICKUP' }
    ])

    // Firework use via the private tickUseFireworks helper (forced use).
    player.items[0] = makeItem('firework_rocket', {
      component: { flightDuration: 2, explosions: [] }
    })
    ;(behavior as unknown as { tickUseFireworks(...args: unknown[]): void })
      .tickUseFireworks(new Vec3(0.5, 64, 0.5), new Vec3(5, 64, 0), false, true)
    expect(host.throwaways).toEqual(['firework_rocket'])
    expect(controller.rightClicks).toEqual([{ hand: 'main_hand' }])
    expect(behavior.remainingFireworkTicks).toBe(10)
    expect((behavior as unknown as { minimumBoostTicks: number }).minimumBoostTicks).toBe(30)
  })

  it('detects attached fireworks and tracks their tick count', async () => {
    const harness = makeHarness()
    const { world, entityList, player } = harness
    world.loadChunk(0, 0)
    world.setBlock(0, 0, 0, NETHERRACK)
    const process = createProcessIn(harness, { createWorker: syntheticWorker().createWorker })
    process.pathTo(new GoalBlock(10, 64, 0))
    await waitFor(() => process.getPath().length > 0)
    const behavior = process.behavior!

    let tick = 0
    const rocket = {
      getId: () => 99,
      getName: () => 'firework_rocket',
      getAttachedToTargetId: () => player.getId(),
      getTickCount: () => tick,
      position: new Vec3(0, 64, 0)
    } as unknown as EntityLike
    const unattached = {
      getId: () => 100,
      getName: () => 'firework_rocket',
      getAttachedToTargetId: () => null,
      getTickCount: () => null,
      position: new Vec3(0, 64, 0)
    } as unknown as EntityLike
    entityList.push(unattached)
    expect(behavior.getAttachedFirework()).toBeNull()
    entityList.push(rocket)
    expect(behavior.getAttachedFirework()).toEqual({ tickCount: 0 })
    tick = 4
    expect(behavior.getAttachedFirework()).toEqual({ tickCount: 4 })

    // With no adapter tickCount, onTick0 tracks age per firework entity.
    const tracked = {
      getId: () => 101,
      getName: () => 'firework_rocket',
      getAttachedToTargetId: () => player.getId(),
      getTickCount: () => null,
      position: new Vec3(0, 64, 0)
    } as unknown as EntityLike
    entityList.length = 0
    entityList.push(tracked)
    const tick0 = (): void => { (behavior as unknown as { onTick0(): void }).onTick0() }
    tick0()
    expect(behavior.getAttachedFirework()).toEqual({ tickCount: 0 })
    tick0()
    expect(behavior.getAttachedFirework()).toEqual({ tickCount: 1 })
  })

  it('classifies firework items from components and legacy NBT', () => {
    const componentRocket = makeItem('firework_rocket', {
      component: { flightDuration: 3, explosions: [] }
    })
    expect(ElytraBehavior.isFireworks(componentRocket)).toBe(true)
    expect(ElytraBehavior.isBoostingFireworks(componentRocket)).toBe(true)
    expect(ElytraBehavior.getFireworkBoost(componentRocket)).toBe(3)

    const explosive = makeItem('firework_rocket', {
      component: { flightDuration: 1, explosions: [{ type: 'ball' }] }
    })
    expect(ElytraBehavior.isFireworks(explosive)).toBe(false)
    expect(ElytraBehavior.isBoostingFireworks(explosive)).toBe(false)
    expect(ElytraBehavior.getFireworkBoost(explosive)).toBeNull()

    const defaultRocket = makeItem('firework_rocket')
    expect(ElytraBehavior.isFireworks(defaultRocket)).toBe(true)
    expect(ElytraBehavior.getFireworkBoost(defaultRocket)).toBe(1)

    const nbtRocket = {
      ...makeItem('firework_rocket'),
      nbt: { value: { Fireworks: { value: { Flight: { value: 2 }, Explosions: { value: [] } } } } }
    }
    // Remove getComponent so the NBT path is exercised.
    delete (nbtRocket as { getComponent?: unknown }).getComponent
    expect(ElytraBehavior.isFireworks(nbtRocket)).toBe(true)
    expect(ElytraBehavior.getFireworkBoost(nbtRocket)).toBe(2)

    const stone = makeItem('stone', { component: { flightDuration: 1, explosions: [] } })
    expect(ElytraBehavior.isFireworks(stone)).toBe(false)
    expect(ElytraBehavior.getFireworkBoost(stone)).toBe(1)
  })

  it('registers a game-event listener adapter that does not feed TickEvent into onTick(calcFailed, safe)', async () => {
    const harness = makeHarness()
    const { world, eventBus, control, host, player } = harness
    world.loadChunk(0, 0)
    world.setBlock(0, 0, 0, NETHERRACK)
    const process = createProcessIn(harness, { createWorker: syntheticWorker().createWorker })
    process.pathTo(new GoalBlock(10, 64, 0))
    await waitFor(() => process.getPath().length > 0)

    expect(eventBus.listeners).toHaveLength(1)
    const listener = eventBus.listeners[0]!
    expect(listener).not.toBe(process)
    expect(listener.onTick).toBeUndefined()
    // Upstream ElytraProcess inherits the no-op IGameEventListener#onTick(TickEvent) default
    // alongside its process onTick(boolean, boolean). Before the adapter, the registered
    // listener was the process itself, so a TickEvent object arrived as the truthy calcFailed
    // argument and immediately lost control with the auto-jump failure message.
    listener.onTick?.(new TickEvent(EventState.PRE, TickType.IN, 0))
    expect(process.isActive()).toBe(true)
    expect(process.behavior).not.toBeNull()
    expect(host.logs.some(log => log.message === ElytraProcess.AUTO_JUMP_FAILURE_MSG)).toBe(false)

    // The adapter still forwards events ElytraProcess does override: onPostTick refreshes the
    // nearest path node only while this process is in control.
    const behavior = process.behavior!
    player.pos = new Vec3(10.5, 64, 0.5)
    behavior.pathManager.playerNear = 0
    control.inControl = null
    listener.onPostTick?.(new TickEvent(EventState.POST, TickType.IN, 0))
    expect(behavior.pathManager.getNear()).toBe(0)
    control.inControl = process
    behavior.pathManager.playerNear = 0
    listener.onPostTick?.(new TickEvent(EventState.POST, TickType.IN, 0))
    expect(behavior.pathManager.getNear()).toBe(1)
    process.onLostControl()
  })
})
