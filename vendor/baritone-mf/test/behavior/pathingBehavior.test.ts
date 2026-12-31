import { describe, expect, it, vi } from 'vitest'
import { PathingBehavior, RemotePath, type PathWorkerSearchLike } from '../../src/behavior/PathingBehavior'
import type { IBaritone } from '../../src/api/IBaritone'
import type { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import type { IInputOverrideHandler } from '../../src/api/utils/IInputOverrideHandler'
import { Input } from '../../src/api/utils/input/Input'
import type { Rotation } from '../../src/api/utils/Rotation'
import { EventState } from '../../src/api/event/events/type/EventState'
import { TickEvent, TickType } from '../../src/api/event/events/TickEvent'
import { PathEvent } from '../../src/api/event/events/PathEvent'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import { PathingCommand } from '../../src/api/process/PathingCommand'
import { PathingCommandType } from '../../src/api/process/PathingCommandType'
import { Settings } from '../../src/api/Settings'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { BlockPos } from '../../src/api/utils/BlockPos'
import type { EntityLike } from '../../src/api/utils/EntityLike'
import { CalculationContext } from '../../src/pathing/movement/CalculationContext'
import { MovementDescend } from '../../src/pathing/movement/movements/MovementDescend'
import { MovementFall } from '../../src/pathing/movement/movements/MovementFall'
import { MovementTraverse } from '../../src/pathing/movement/movements/MovementTraverse'
import { MovementParkour } from '../../src/pathing/movement/movements/MovementParkour'
import { PathingCommandContext } from '../../src/utils/PathingCommandContext'
import { WalkOffCalculationContext } from '../../src/process/ElytraProcess'
import { handleSearchRequest } from '../../src/worker/pathWorker'
import { PathWorkerClient, type PathWorkerLike } from '../../src/worker/pathWorkerClient'
import type {
  PathSearchHandlers,
  PathSearchRequest,
  SearchOutcome,
  SearchProgress
} from '../../src/worker/pathWorkerClient'
import type { BlockCoord, MainToWorkerMessage, PathStepDescriptor } from '../../src/worker/protocol'
import {
  FLAT_DIMENSION,
  FLAT_HEIGHT,
  FLAT_MIN_Y,
  makeWorkerState
} from '../worker/pathWorkerFixtures'
import { TestContext, TestPlayer, TestWorld, fakeWorldData } from '../pathing/movement/helpers'

class RecordingInputHandler {
  down = new Set<Input>()
  cleared = 0
  stoppedBreaking = 0

  isInputForcedDown (input: Input): boolean {
    return this.down.has(input)
  }

  setInputForceState (input: Input, forced: boolean): void {
    if (forced) this.down.add(input)
    else this.down.delete(input)
  }

  clearAllKeys (): void {
    this.down.clear()
    this.cleared++
  }

  getBlockBreakHelper (): { stopBreakingBlock (): void } {
    return { stopBreakingBlock: () => { this.stoppedBreaking++ } }
  }
}

class FakeWorker implements PathWorkerSearchLike {
  readonly requests: PathSearchRequest[] = []
  readonly handlers: PathSearchHandlers[] = []
  cancelCount = 0
  private readonly pending: Array<{ resolve: (o: SearchOutcome) => void; reject: (e: Error) => void }> = []

  search (request: PathSearchRequest, handlers: PathSearchHandlers = {}): Promise<SearchOutcome> {
    this.requests.push(request)
    this.handlers.push(handlers)
    return new Promise<SearchOutcome>((resolve, reject) => {
      this.pending.push({ resolve, reject })
    })
  }

  cancel (): void {
    this.cancelCount++
  }

  resolve (index: number, outcome: SearchOutcome): void {
    this.pending[index]!.resolve(outcome)
  }

  reject (index: number, error: Error): void {
    this.pending[index]!.reject(error)
  }

  progress (index: number, progress: SearchProgress): void {
    this.handlers[index]!.onProgress?.(progress)
  }
}

const flush = async (): Promise<void> => {
  await new Promise(resolve => setImmediate(resolve))
}

function makeEnv (options: { worker?: PathWorkerSearchLike, settings?: Settings } = {}) {
  const world = new TestWorld()
  world.fill(-4, 63, -4, 14, 63, 4, 'stone')
  const player = new TestPlayer({ pos: { x: 0.5, y: 64, z: 0.5 }, onGround: true })
  const settings = options.settings ?? new Settings()
  const spawnerLocations: BlockPos[] = []
  const entities: EntityLike[] = []
  const baseData = fakeWorldData({ dimension: { name: 'overworld', logicalHeight: 384, minY: -64 } })
  const baseCached = baseData.getCachedWorld()
  const worldData = {
    dimension: { name: 'overworld', logicalHeight: 384, minY: -64 },
    getWaypoints: () => baseData.getWaypoints(),
    getCachedWorld: () => ({
      getRegion: (x: number, z: number) => baseCached.getRegion(x, z),
      queueForPacking: (chunk: Parameters<typeof baseCached.queueForPacking>[0]) => baseCached.queueForPacking(chunk),
      isCached: (x: number, z: number) => baseCached.isCached(x, z),
      getLocationsOf: (block: string) => block === 'spawner' ? [...spawnerLocations] : [],
      reloadAllFromDisk: () => {},
      save: () => {}
    })
  }
  const ctx = new TestContext({ world, player, settings, worldData })
  ;(ctx as unknown as { entities: () => Iterable<EntityLike> }).entities = () => entities
  const inputs = new RecordingInputHandler()
  const worker = new FakeWorker()
  const events: PathEvent[] = []
  const pathEventHooks: Array<(event: PathEvent) => void> = []
  const logs = { direct: [] as string[], debug: [] as string[] }
  const calcFailedAtPreTick: boolean[] = []
  const control = {
    preTick: vi.fn(() => {
      calcFailedAtPreTick.push(behavior.calcFailedLastTick())
    }),
    cancelEverything: vi.fn()
  }
  const lookTargets: Array<{ rotation: Rotation; blockInteract: boolean }> = []
  const aim = {
    peekRotation: (rotation: Rotation) => rotation,
    tick: () => {},
    advance: () => {},
    nextRotation: (rotation: Rotation) => rotation,
    fork: () => aim
  }
  let behavior!: PathingBehavior
  const baritone = {
    settings: () => settings,
    getPlayerContext: () => ctx,
    getInputOverrideHandler: () => inputs as unknown as IInputOverrideHandler,
    getLookBehavior: () => ({
      updateTarget: (rotation: Rotation, blockInteract: boolean) => {
        lookTargets.push({ rotation, blockInteract })
      },
      getAimProcessor: () => aim
    }),
    getPathingBehavior: () => behavior,
    getPathingControlManager: () => control,
    getGameEventHandler: () => ({
      onPathEvent: (event: PathEvent) => {
        events.push(event)
        for (const hook of pathEventHooks) hook(event)
      }
    }),
    getElytraProcess: () => undefined,
    getInventoryBehavior: () => ({ hasGenericThrowaway: () => false }),
    logDirect: (message: string) => logs.direct.push(message),
    logDebug: (message: string) => logs.debug.push(message),
    logNotification: () => {},
    bsi: null
  } as unknown as IBaritone
  behavior = new PathingBehavior(baritone, { worker: options.worker ?? worker })
  return {
    world, player, settings, ctx, inputs, worker, events, logs, control, calcFailedAtPreTick,
    lookTargets, baritone, behavior, spawnerLocations, entities,
    onPathEvent: (hook: (event: PathEvent) => void) => {
      pathEventHooks.push(hook)
    }
  }
}

type Env = ReturnType<typeof makeEnv>

function tick (env: Env, count = 0): void {
  env.behavior.onTick(new TickEvent(EventState.PRE, TickType.IN, count))
}

function startGoal (env: Env, goal: GoalBlock): boolean {
  return env.behavior.secretInternalSetGoalAndPath(
    new PathingCommand(goal, PathingCommandType.SET_GOAL_AND_PATH)
  )
}

function eastStep (x: number, y = 64, z = 0, cost = 1): PathStepDescriptor {
  return { move: 'TRAVERSE_EAST', kind: 'TRAVERSE', src: [x, y, z], dest: [x + 1, y, z], cost, calculatedWhileLoaded: true }
}

function success (positions: BlockCoord[], steps: PathStepDescriptor[], numNodesConsidered = 2): SearchOutcome {
  return { status: 'success', positions, steps, numNodesConsidered }
}

describe('PathingBehavior', () => {
  it('starts a worker search, exposes progress, and turns a successful result into the current path', async () => {
    const env = makeEnv()
    tick(env) // sets expectedSegmentStart
    const goal = new GoalBlock(1, 64, 0)

    expect(startGoal(env, goal)).toBe(true)
    expect(env.worker.requests).toHaveLength(1)
    const request = env.worker.requests[0]!
    expect(request.start).toEqual({ x: 0, y: 64, z: 0 })
    expect(request.realStart).toEqual({ x: 0, y: 64, z: 0 })
    expect(request.goal).toBeInstanceOf(GoalBlock)
    expect(request.previousPath).toBeNull()
    expect(request.primaryTimeoutMS).toBe(env.settings.primaryTimeoutMS.value)
    expect(request.failureTimeoutMS).toBe(env.settings.failureTimeoutMS.value)
    expect(request.context.dimensionName).toBe('overworld')
    expect(env.logs.debug).toContain('Starting to search for path from ' + new BetterBlockPos(0, 64, 0).toString() + ' to ' + goal.toString())
    expect(env.behavior.getInProgress()).not.toBeNull()
    expect(env.behavior.getCurrent()).toBeNull()
    expect(env.behavior.isPathing()).toBe(false)

    // Throttled progress updates become the bestPathSoFar view used for pause/backtrack checks.
    env.worker.progress(0, { positions: [[0, 64, 0], [1, 64, 0]], steps: [] })
    const best = env.behavior.getInProgress()!.bestPathSoFar()
    expect(best).not.toBeNull()
    expect(best!.positions().map(p => [p.x, p.y, p.z])).toEqual([[0, 64, 0], [1, 64, 0]])

    env.worker.resolve(0, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)], 5))
    await flush()

    expect(env.behavior.getInProgress()).toBeNull()
    const current = env.behavior.getCurrent()
    expect(current).not.toBeNull()
    expect(current!.getPath()).toBeInstanceOf(RemotePath)
    expect(env.behavior.getGoal()).toBe(goal)
    expect(env.behavior.isPathing()).toBe(true)
    expect(env.behavior.getPath()!.positions().map(p => [p.x, p.y, p.z])).toEqual([[0, 64, 0], [1, 64, 0]])
    expect(env.behavior.getPath()!.getNumNodesConsidered()).toBe(5)
    expect(env.behavior.getPath()!.movements()[0]!.getCost()).toBe(1)
    expect(env.behavior.hasPath()).toBe(true)

    // Path event is dispatched on the next tick (dispatchEvents at the start of onTick).
    tick(env, 1)
    expect(env.events).toContain(PathEvent.CALC_FINISHED_NOW_EXECUTING)
    expect(env.behavior.calcFailedLastTick()).toBe(false)

    // Player is in the goal cell: estimatedTicksToGoal resets to 0.
    env.player.position().set(1.5, 64, 0.5)
    expect(env.behavior.estimatedTicksToGoal()).toBe(0)
  })

  it('queues AT_GOAL when the current path finishes at the goal inside tickPath', async () => {
    const env = makeEnv()
    tick(env)
    expect(startGoal(env, new GoalBlock(1, 64, 0))).toBe(true)
    env.worker.resolve(0, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)]))
    await flush()
    tick(env, 1) // starts executing; planning ahead is skipped because dest is in the goal
    expect(env.behavior.getCurrent()).not.toBeNull()

    // Move onto the goal block without CustomGoalProcess preemption (fake control manager is a no-op):
    // PathingBehavior.tickPath sees current.finished() and goal.isInGoal(feet) and queues AT_GOAL.
    env.player.position().set(1.5, 64, 0.5)
    tick(env, 2)
    expect(env.events).toContain(PathEvent.AT_GOAL)
    expect(env.behavior.getCurrent()).toBeNull()
    expect(env.behavior.isPathing()).toBe(false)
  })

  it('discards an orphan path segment whose positions do not contain expectedSegmentStart', async () => {
    const env = makeEnv()
    tick(env)
    expect(startGoal(env, new GoalBlock(6, 64, 0))).toBe(true)

    env.worker.resolve(0, success([[5, 64, 0], [6, 64, 0]], [eastStep(5)]))
    await flush()

    expect(env.behavior.getCurrent()).toBeNull()
    expect(env.behavior.getInProgress()).toBeNull()
    expect(env.logs.debug).toContain('Warning: discarding orphan path segment with incorrect start')
    tick(env, 1)
    expect(env.events).not.toContain(PathEvent.CALC_FINISHED_NOW_EXECUTING)
    expect(env.events).not.toContain(PathEvent.CALC_FAILED)
  })

  it('dispatches CALC_FAILED on failure and exception, but not on cancellation', async () => {
    // failure
    {
      const env = makeEnv()
      tick(env)
      startGoal(env, new GoalBlock(1, 64, 0))
      const epoch = env.behavior.getGoalEpoch()
      env.worker.resolve(0, { status: 'failure', positions: null, steps: null, numNodesConsidered: 3 })
      await flush()
      expect(env.behavior.getInProgress()).toBeNull()
      expect(env.behavior.getLastCalcFailureReason()).toBe('exhausted')
      expect(env.behavior.getLastCalcFailureEpoch()).toBe(epoch)
      expect(env.behavior.getLastCalcError()).toBeNull()
      tick(env, 1)
      expect(env.events).toContain(PathEvent.CALC_FAILED)
      // Processes observe calcFailedLastTick during preTick on the tick after the event dispatch.
      expect(env.calcFailedAtPreTick.at(-1)).toBe(true)
      // The end-of-tick dispatchEvents call resets it when no new failure event was queued.
      expect(env.behavior.calcFailedLastTick()).toBe(false)
    }

    // exception outcome: recorded as 'exception' with its error text and dispatched as CALC_FAILED
    // so the goal process can stop instead of retrying the failing worker every tick.
    {
      const env = makeEnv()
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        tick(env)
        startGoal(env, new GoalBlock(1, 64, 0))
        const epoch = env.behavior.getGoalEpoch()
        env.worker.resolve(0, {
          status: 'exception',
          positions: null,
          steps: null,
          numNodesConsidered: 0,
          error: 'worker exploded'
        })
        await flush()
        expect(consoleError).toHaveBeenCalledWith('Pathing exception: worker exploded')
        expect(env.behavior.getInProgress()).toBeNull()
        expect(env.behavior.getLastCalcFailureReason()).toBe('exception')
        expect(env.behavior.getLastCalcError()).toBe('worker exploded')
        expect(env.behavior.getLastCalcFailureEpoch()).toBe(epoch)
        tick(env, 1)
        expect(env.events).toContain(PathEvent.CALC_FAILED)
        expect(env.calcFailedAtPreTick.at(-1)).toBe(true)
        expect(env.events).not.toContain(PathEvent.CALC_FINISHED_NOW_EXECUTING)
      } finally {
        consoleError.mockRestore()
      }
    }

    // cancelled: no path event
    {
      const env = makeEnv()
      tick(env)
      startGoal(env, new GoalBlock(1, 64, 0))
      env.worker.resolve(0, { status: 'cancelled', positions: null, steps: null, numNodesConsidered: 0 })
      await flush()
      expect(env.behavior.getInProgress()).toBeNull()
      tick(env, 1)
      expect(env.events).not.toContain(PathEvent.CALC_FAILED)
      expect(env.events).not.toContain(PathEvent.CALC_FINISHED_NOW_EXECUTING)
    }
  })

  it('records a worker promise rejection as an exception and dispatches CALC_FAILED', async () => {
    const env = makeEnv()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      tick(env)
      startGoal(env, new GoalBlock(1, 64, 0))
      const epoch = env.behavior.getGoalEpoch()
      env.worker.reject(0, new Error('worker crashed'))
      await flush()
      expect(consoleError).toHaveBeenCalledWith('Pathing exception: worker crashed')
      expect(env.behavior.getInProgress()).toBeNull()
      expect(env.behavior.getCurrent()).toBeNull()
      expect(env.behavior.getLastCalcFailureReason()).toBe('exception')
      expect(env.behavior.getLastCalcError()).toBe('worker crashed')
      expect(env.behavior.getLastCalcFailureEpoch()).toBe(epoch)
      tick(env, 1)
      expect(env.events).toContain(PathEvent.CALC_FAILED)
    } finally {
      consoleError.mockRestore()
    }
  })

  it('treats a malformed worker path descriptor as an exception with error text and CALC_FAILED', async () => {
    const env = makeEnv()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      tick(env)
      startGoal(env, new GoalBlock(2, 64, 0))
      const epoch = env.behavior.getGoalEpoch()
      // TRAVERSE_EAST from (0,64,0) must end at (1,64,0), not (2,64,0).
      env.worker.resolve(0, success(
        [[0, 64, 0], [2, 64, 0]],
        [{ move: 'TRAVERSE_EAST', kind: 'TRAVERSE', src: [0, 64, 0], dest: [2, 64, 0], cost: 1, calculatedWhileLoaded: true }]
      ))
      await flush()
      expect(consoleError).toHaveBeenCalled()
      expect(env.behavior.getCurrent()).toBeNull()
      expect(env.behavior.getInProgress()).toBeNull()
      expect(env.behavior.getLastCalcFailureReason()).toBe('exception')
      expect(env.behavior.getLastCalcError()).toMatch(/does not match/)
      expect(env.behavior.getLastCalcFailureEpoch()).toBe(epoch)
      tick(env, 1)
      expect(env.events).toContain(PathEvent.CALC_FAILED)
    } finally {
      consoleError.mockRestore()
    }
  })

  it('queues NEXT_CALC_FAILED when a next-segment search fails or throws while current exists', async () => {
    for (const outcome of [
      { status: 'failure' as const, positions: null, steps: null, numNodesConsidered: 1 },
      { status: 'exception' as const, positions: null, steps: null, numNodesConsidered: 0, error: 'next boom' }
    ]) {
      const env = makeEnv()
      env.settings.splicePath.value = false
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        tick(env)
        expect(startGoal(env, new GoalBlock(2, 64, 0))).toBe(true)
        env.worker.resolve(0, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)]))
        await flush()
        tick(env, 1)
        expect(env.worker.requests).toHaveLength(2)
        env.worker.resolve(1, outcome)
        await flush()
        expect(env.behavior.getCurrent()).not.toBeNull()
        expect(env.behavior.getNext()).toBeNull()
        tick(env, 2)
        expect(env.events).toContain(PathEvent.NEXT_CALC_FAILED)
        expect(env.events).not.toContain(PathEvent.CALC_FAILED)
      } finally {
        consoleError.mockRestore()
      }
    }
  })

  it('plans ahead when the current segment is close to its destination and continues onto the planned next path', async () => {
    const env = makeEnv()
    env.settings.splicePath.value = false
    tick(env)
    expect(startGoal(env, new GoalBlock(2, 64, 0))).toBe(true)

    env.worker.resolve(0, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)]))
    await flush()
    expect(env.behavior.getCurrent()).not.toBeNull()

    // This tick runs current.onTick() and, with planningTickLookahead (default 150) above the
    // remaining estimate (0), starts the next-segment search from the current path's destination.
    const epochBeforePlan = env.behavior.getGoalEpoch()
    tick(env, 1)
    // Continuation/plan-ahead searches stay within the same goal-session epoch.
    expect(env.behavior.getGoalEpoch()).toBe(epochBeforePlan)
    expect(env.events).toContain(PathEvent.CALC_FINISHED_NOW_EXECUTING)
    expect(env.events).toContain(PathEvent.NEXT_SEGMENT_CALC_STARTED)
    expect(env.worker.requests).toHaveLength(2)
    const nextRequest = env.worker.requests[1]!
    expect(nextRequest.start).toEqual({ x: 1, y: 64, z: 0 })
    // Upstream createPathfinder: feet (0,64,0) are within 1 block horizontally at the same Y.
    expect(nextRequest.realStart).toEqual({ x: 0, y: 64, z: 0 })
    expect(nextRequest.previousPath).toEqual([{ x: 0, y: 64, z: 0 }, { x: 1, y: 64, z: 0 }])
    expect(nextRequest.primaryTimeoutMS).toBe(env.settings.planAheadPrimaryTimeoutMS.value)
    expect(nextRequest.failureTimeoutMS).toBe(env.settings.planAheadFailureTimeoutMS.value)
    expect(env.behavior.getNext()).toBeNull()

    env.worker.resolve(1, success([[1, 64, 0], [2, 64, 0]], [eastStep(1)]))
    await flush()
    expect(env.behavior.getNext()).not.toBeNull()
    expect(env.behavior.getNext()!.getPath().getDest().equals(new BetterBlockPos(2, 64, 0))).toBe(true)

    // Reaching the end of the current path continues onto the planned next path.
    env.player.position().set(1.5, 64, 0.5)
    tick(env, 2)
    expect(env.events).toContain(PathEvent.NEXT_SEGMENT_CALC_FINISHED)
    expect(env.events).toContain(PathEvent.CONTINUING_ONTO_PLANNED_NEXT)
    expect(env.behavior.getNext()).toBeNull()
    expect(env.behavior.getCurrent()).not.toBeNull()
    expect(env.behavior.getCurrent()!.getPath().getDest().equals(new BetterBlockPos(2, 64, 0))).toBe(true)
  })

  it('splices a planned next path into the current one when splicePath is enabled', async () => {
    const env = makeEnv()
    tick(env)
    expect(startGoal(env, new GoalBlock(2, 64, 0))).toBe(true)
    env.worker.resolve(0, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)]))
    await flush()
    tick(env, 1)
    env.worker.resolve(1, success([[1, 64, 0], [2, 64, 0]], [eastStep(1)]))
    await flush()
    expect(env.behavior.getNext()).not.toBeNull()

    tick(env, 2)
    expect(env.behavior.getNext()).toBeNull()
    expect(env.behavior.getCurrent()!.getPath().positions().map(p => [p.x, p.y, p.z])).toEqual([
      [0, 64, 0], [1, 64, 0], [2, 64, 0]
    ])
  })

  it('forceCancel clears inProgress, ignores the stale worker result, and allows a new search', async () => {
    const env = makeEnv()
    tick(env)
    expect(startGoal(env, new GoalBlock(1, 64, 0))).toBe(true)
    expect(env.behavior.getInProgress()).not.toBeNull()

    env.behavior.forceCancel()
    expect(env.behavior.getInProgress()).toBeNull()
    expect(env.behavior.getCurrent()).toBeNull()
    // cancelEverything() and forceCancel() each call secretInternalSegmentCancel (upstream does too).
    expect(env.worker.cancelCount).toBe(2)
    expect(env.control.cancelEverything).toHaveBeenCalled()

    // A late success from the cancelled search must be ignored completely.
    env.worker.resolve(0, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)]))
    await flush()
    expect(env.behavior.getCurrent()).toBeNull()
    expect(env.behavior.getInProgress()).toBeNull()

    tick(env, 1)
    expect(env.events).toContain(PathEvent.CANCELED)

    expect(startGoal(env, new GoalBlock(1, 64, 0))).toBe(true)
    expect(env.worker.requests).toHaveLength(2)
    env.worker.resolve(1, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)]))
    await flush()
    expect(env.behavior.getCurrent()).not.toBeNull()
    expect(env.behavior.getInProgress()).toBeNull()
  })

  it('rejects a superseded worker search rejection as cancellation without CALC_FAILED', async () => {
    const env = makeEnv()
    tick(env)
    startGoal(env, new GoalBlock(1, 64, 0))
    env.worker.reject(0, new Error('Search superseded by a newer search request'))
    await flush()
    expect(env.behavior.getInProgress()).toBeNull()
    expect(env.behavior.getCurrent()).toBeNull()
    tick(env, 1)
    expect(env.events).not.toContain(PathEvent.CALC_FAILED)
  })

  it('simplifies an unloaded GoalBlock to GoalXZ and resets eta state on arrival', async () => {
    const world = new TestWorld({ unloadedChunks: true })
    const player = new TestPlayer({ pos: { x: 0.5, y: 64, z: 0.5 }, onGround: true })
    const settings = new Settings()
    const ctx = new TestContext({
      world,
      player,
      settings,
      worldData: fakeWorldData({ dimension: { name: 'overworld', logicalHeight: 384, minY: -64 } })
    })
    const worker = new FakeWorker()
    const behavior = new PathingBehavior({
      settings: () => settings,
      getPlayerContext: () => ctx,
      getInputOverrideHandler: () => new RecordingInputHandler(),
      getLookBehavior: () => ({ updateTarget: () => {}, getAimProcessor: () => ({ peekRotation: (r: Rotation) => r, fork: () => null }) }),
      getPathingBehavior: () => behavior,
      getPathingControlManager: () => ({ preTick: () => {}, cancelEverything: () => {} }),
      getGameEventHandler: () => ({ onPathEvent: () => {} }),
      logDebug: () => {},
      logDirect: () => {},
      logNotification: () => {},
      bsi: null
    } as unknown as IBaritone, { worker })
    behavior.onTick(new TickEvent(EventState.PRE, TickType.IN, 0))
    const goal = new GoalBlock(10, 80, 10)
    expect(behavior.secretInternalSetGoalAndPath(new PathingCommand(goal, PathingCommandType.SET_GOAL_AND_PATH))).toBe(true)
    expect(worker.requests[0]!.goal.constructor.name).toBe('GoalXZ')
    expect(behavior.getGoal()).toBe(goal)
  })

  it('requestPause pauses on the next tick when safe to cancel and resumes afterwards', async () => {
    const env = makeEnv()
    tick(env)
    expect(startGoal(env, new GoalBlock(1, 64, 0))).toBe(true)
    env.worker.resolve(0, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)]))
    await flush()
    tick(env, 1) // current.onTick returns true -> safeToCancel = true, unpausedLastTick = true
    expect(env.behavior.isPathing()).toBe(true)

    env.behavior.requestPause()
    const clearedBefore = env.inputs.cleared
    tick(env, 2)
    expect(env.behavior.isPathing()).toBe(false)
    expect(env.inputs.cleared).toBeGreaterThan(clearedBefore)
    expect(env.inputs.stoppedBreaking).toBe(1)
    expect(env.behavior.getCurrent()).not.toBeNull()

    tick(env, 3) // pause was for one tick; pathing resumes
    expect(env.behavior.isPathing()).toBe(true)
  })

  it('softCancelIfSafe only clears the segment when safe to cancel', async () => {
    const env = makeEnv()
    tick(env)
    expect(startGoal(env, new GoalBlock(1, 64, 0))).toBe(true)
    env.worker.resolve(0, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)]))
    await flush()
    // Before the first current.onTick, safeToCancel is false: segment is kept.
    env.behavior.softCancelIfSafe()
    expect(env.behavior.getCurrent()).not.toBeNull()
    expect(env.behavior.cancelSegmentIfSafe()).toBe(false)
    expect(env.behavior.getCurrent()).not.toBeNull()

    tick(env, 1) // establishes safeToCancel = true
    const clearedBefore = env.inputs.cleared
    env.behavior.softCancelIfSafe()
    expect(env.behavior.getCurrent()).toBeNull()
    expect(env.behavior.getNext()).toBeNull()
    tick(env, 2) // cancelRequested clears the forced keys
    expect(env.inputs.cleared).toBeGreaterThan(clearedBefore)
    expect(env.behavior.isPathing()).toBe(false)
  })

  it('cancelSegmentIfSafe cancels the current segment and queues CANCELED when safe', async () => {
    const env = makeEnv()
    tick(env)
    expect(startGoal(env, new GoalBlock(1, 64, 0))).toBe(true)
    env.worker.resolve(0, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)]))
    await flush()
    tick(env, 1)
    expect(env.behavior.cancelSegmentIfSafe()).toBe(true)
    expect(env.behavior.getCurrent()).toBeNull()
    expect(env.inputs.stoppedBreaking).toBe(1)
    tick(env, 2)
    expect(env.events).toContain(PathEvent.CANCELED)
  })

  it('TickEvent OUT cancels the segment and cancels all processes without running tickPath', async () => {
    const env = makeEnv()
    tick(env)
    expect(startGoal(env, new GoalBlock(2, 64, 0))).toBe(true)
    env.worker.resolve(0, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)]))
    await flush()
    tick(env, 1) // current.onTick + planning-ahead search (inProgress non-null)
    expect(env.behavior.getCurrent()).not.toBeNull()
    expect(env.behavior.getInProgress()).not.toBeNull()
    env.inputs.setInputForceState(Input.MOVE_FORWARD, true)
    env.inputs.stoppedBreaking = 0

    env.behavior.onTick(new TickEvent(EventState.POST, TickType.OUT, 0))
    expect(env.control.cancelEverything).toHaveBeenCalledTimes(1)
    expect(env.worker.cancelCount).toBeGreaterThanOrEqual(1)
    expect(env.behavior.getCurrent()).toBeNull()
    expect(env.inputs.isInputForcedDown(Input.MOVE_FORWARD)).toBe(false)
    expect(env.inputs.stoppedBreaking).toBe(1)
    // CANCELED queued by the OUT handler is dispatched on the next IN tick.
    tick(env, 2)
    expect(env.events).toContain(PathEvent.CANCELED)
  })

  it('reports a non-zero ETA while moving between start and goal', async () => {
    const env = makeEnv()
    tick(env)
    const goal = new GoalBlock(10, 64, 0)
    expect(startGoal(env, goal)).toBe(true)
    env.worker.resolve(0, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)]))
    await flush()
    tick(env, 1)
    env.player.position().set(3.5, 64, 0.5)
    const eta = env.behavior.estimatedTicksToGoal()
    expect(eta).not.toBeNull()
    expect(eta!).toBeGreaterThan(0)
    expect(Number.isFinite(eta!)).toBe(true)
  })

  it('uses PathingCommandContext desired context for the main context and worker snapshot', () => {
    const env = makeEnv()
    tick(env)
    const walkOff = new WalkOffCalculationContext(env.baritone)
    const goal = new GoalBlock(1, 64, 0)
    expect(env.behavior.secretInternalSetGoalAndPath(
      new PathingCommandContext(goal, PathingCommandType.SET_GOAL_AND_PATH, walkOff)
    )).toBe(true)
    expect(env.behavior.secretInternalGetCalculationContext()).toBe(walkOff)
    const request = env.worker.requests[0]!
    expect(request.context.allowFallIntoLava).toBe(true)
    expect(request.context.minFallHeight).toBe(8)
    expect(request.context.maxFallHeightNoWater).toBe(10000)
    expect(request.context.forbidBlockChanges).toBe(true)
  })

  it('uses a threaded-safe CalculationContext for normal pathing commands', () => {
    const env = makeEnv()
    tick(env)
    expect(startGoal(env, new GoalBlock(1, 64, 0))).toBe(true)
    expect(env.behavior.secretInternalGetCalculationContext().safeForThreadedUse).toBe(true)
  })

  it('sends main-thread avoidance inputs (spawners + entities) in the search request', () => {
    const env = makeEnv()
    env.settings.avoidance.value = true
    env.settings.mobSpawnerAvoidanceCoefficient.value = 2
    env.settings.mobSpawnerAvoidanceRadius.value = 5
    env.settings.mobAvoidanceCoefficient.value = 1.5
    env.settings.mobAvoidanceRadius.value = 4
    env.spawnerLocations.push(new BlockPos(5, 64, 0))
    env.entities.push({
      getName: () => 'zombie',
      getType: () => 'minecraft:zombie',
      getCategory: () => 'Hostile mobs',
      isMob: () => true,
      isLiving: () => true,
      isAlive: () => true,
      isCreepy: () => undefined,
      blockPosition: () => new BlockPos(0, 64, 8)
    } as unknown as EntityLike)
    tick(env)
    expect(startGoal(env, new GoalBlock(1, 64, 0))).toBe(true)
    const avoidance = env.worker.requests[0]!.avoidance!
    expect(avoidance.spawners).toEqual([[5, 64, 0]])
    expect(avoidance.entities).toHaveLength(1)
    expect(avoidance.entities[0]).toEqual({
      name: 'zombie',
      type: 'minecraft:zombie',
      category: 'Hostile mobs',
      mob: true,
      living: true,
      alive: true,
      creepy: null,
      x: 0,
      y: 64,
      z: 8
    })
  })

  it('sends empty avoidance inputs without touching entities/spawners when avoidance is disabled', () => {
    const env = makeEnv()
    env.spawnerLocations.push(new BlockPos(5, 64, 0))
    env.entities.push({
      getName: () => 'zombie',
      blockPosition: () => new BlockPos(0, 64, 8),
      isMob: () => true
    } as unknown as EntityLike)
    tick(env)
    expect(startGoal(env, new GoalBlock(1, 64, 0))).toBe(true)
    expect(env.worker.requests[0]!.avoidance).toEqual({ spawners: [], entities: [] })
  })

  it('reconstructs RemotePath movements authoritatively from step descriptors without world lookups', () => {
    const env = makeEnv()
    // Remove the main-thread floor so any world-derived movement recreation would differ/fail.
    env.world.fill(-4, 63, -4, 14, 63, 4, 'air')
    const context = new CalculationContext(env.baritone)
    const descend = new RemotePath(
      [[0, 64, 0], [1, 63, 0]],
      [{ move: 'DESCEND_EAST', kind: 'DESCEND', src: [0, 64, 0], dest: [1, 63, 0], cost: 5, calculatedWhileLoaded: false }],
      new GoalBlock(1, 63, 0), 7, context
    )
    const descendMove = descend.movements()[0]!
    expect(descendMove).toBeInstanceOf(MovementDescend)
    expect(descendMove.getCost()).toBe(5)
    expect(descendMove.calculatedWhileLoaded()).toBe(false)
    expect((descendMove as unknown as { movesName: string | null }).movesName).toBe('DESCEND_EAST')

    // MovementFall moves one block horizontally in the DESCEND_* direction with dynamicY.
    const fall = new RemotePath(
      [[0, 64, 0], [1, 60, 0]],
      [{ move: 'DESCEND_EAST', kind: 'FALL', src: [0, 64, 0], dest: [1, 60, 0], cost: 9, calculatedWhileLoaded: true }],
      new GoalBlock(1, 60, 0), 8, context
    )
    expect(fall.movements()[0]).toBeInstanceOf(MovementFall)
    expect(fall.movements()[0]!.getDest()).toEqual(new BetterBlockPos(1, 60, 0))

    // Rejects step descriptors whose geometry contradicts the move (DESCEND/FALL offsets).
    const badSteps: Array<{ move: string, kind: 'DESCEND' | 'FALL', dest: [number, number, number] }> = [
      { move: 'DESCEND_EAST', kind: 'FALL', dest: [0, 60, 0] }, // FALL must keep the horizontal offset
      { move: 'DESCEND_EAST', kind: 'FALL', dest: [1, 64, 0] }, // FALL must descend
      { move: 'DESCEND_EAST', kind: 'DESCEND', dest: [1, 62, 0] }, // DESCEND is exactly one block down
      { move: 'DESCEND_EAST', kind: 'DESCEND', dest: [1, 63, 1] } // DESCEND must keep the z offset
    ]
    for (const bad of badSteps) {
      expect(() => new RemotePath(
        [[0, 64, 0], bad.dest],
        [{ move: bad.move, kind: bad.kind, src: [0, 64, 0], dest: bad.dest, cost: 5, calculatedWhileLoaded: false }],
        new GoalBlock(bad.dest[0], bad.dest[1], bad.dest[2]), 5, context
      )).toThrow(/does not match/)
    }

    const parkour = new RemotePath(
      [[0, 64, 0], [3, 64, 0]],
      [{ move: 'PARKOUR_EAST', kind: 'PARKOUR', src: [0, 64, 0], dest: [3, 64, 0], cost: 12, calculatedWhileLoaded: true }],
      new GoalBlock(3, 64, 0), 9, context
    )
    expect(parkour.movements()[0]).toBeInstanceOf(MovementParkour)
    expect(parkour.movements()[0]!.getDest()).toEqual(new BetterBlockPos(3, 64, 0))
  })

  it('round-trips a real worker handleSearchRequest result through PathWorkerClient into PathingBehavior/RemotePath', async () => {
    const RoomChunks: Array<[number, number]> = [[-1, -1], [-1, 0], [0, -1], [0, 0]]
    const state = makeWorkerState(RoomChunks)
    const listeners = new Map<string, Array<(arg: any) => void>>()
    const fakeWorker: PathWorkerLike = {
      postMessage: (raw: unknown) => {
        const message = raw as MainToWorkerMessage
        if (message.type === 'search') {
          const result = handleSearchRequest(message, state)
          queueMicrotask(() => {
            for (const listener of listeners.get('message') ?? []) listener(result)
          })
        }
      },
      on: (event: string, listener: (arg: any) => void) => {
        const list = listeners.get(event) ?? []
        list.push(listener)
        listeners.set(event, list)
        return fakeWorker
      },
      terminate: async () => 0
    }
    const client = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      createWorker: () => fakeWorker
    })
    const env = makeEnv({ worker: client })
    tick(env)
    expect(startGoal(env, new GoalBlock(3, 64, 0))).toBe(true)
    // Change the main world after the worker computed against its snapshot; authoritative step
    // descriptors must still reconstruct without re-deriving movements on the main thread.
    env.world.fill(1, 63, 0, 3, 63, 0, 'air')
    await flush()
    await flush()
    const current = env.behavior.getCurrent()
    expect(current).not.toBeNull()
    expect(current!.getPath().positions().map(p => [p.x, p.y, p.z])).toEqual([
      [0, 64, 0], [1, 64, 0], [2, 64, 0], [3, 64, 0]
    ])
    expect(current!.getPath().movements().every(m => m instanceof MovementTraverse)).toBe(true)
  })

  it('distinguishes a proven-exhausted failure (CALC_FAILED) from a search timeout (state query only)', async () => {
    // exhausted / legacy failures still dispatch CALC_FAILED
    {
      const env = makeEnv()
      tick(env)
      startGoal(env, new GoalBlock(1, 64, 0))
      const epoch = env.behavior.getGoalEpoch()
      env.worker.resolve(0, {
        status: 'failure',
        positions: null,
        steps: null,
        numNodesConsidered: 3,
        failureReason: 'exhausted'
      })
      await flush()
      expect(env.behavior.getLastCalcFailureReason()).toBe('exhausted')
      expect(env.behavior.getLastCalcFailureEpoch()).toBe(epoch)
      tick(env, 1)
      expect(env.events).toContain(PathEvent.CALC_FAILED)
      expect(env.behavior.calcFailedLastTick()).toBe(false) // reset on end-of-tick dispatch
      expect(env.behavior.calcTimedOutLastTick()).toBe(false)
    }

    // timeout: no CALC_FAILED, recorded as a non-terminal timeout queryable by callers
    {
      const env = makeEnv()
      tick(env)
      startGoal(env, new GoalBlock(1, 64, 0))
      const epoch = env.behavior.getGoalEpoch()
      env.worker.resolve(0, {
        status: 'failure',
        positions: null,
        steps: null,
        numNodesConsidered: 3,
        failureReason: 'timeout'
      })
      await flush()
      expect(env.behavior.getLastCalcFailureReason()).toBe('timeout')
      expect(env.behavior.getLastCalcFailureEpoch()).toBe(epoch)
      expect(env.behavior.getLastCalcError()).toBeNull()
      expect(env.behavior.calcFailedLastTick()).toBe(false)
      expect(env.behavior.calcTimedOutLastTick()).toBe(true)
      tick(env, 1)
      expect(env.events).not.toContain(PathEvent.CALC_FAILED)
      expect(env.behavior.calcFailedLastTick()).toBe(false)
      expect(env.behavior.calcTimedOutLastTick()).toBe(false) // reset after dispatch tick

      // A new goal/search session clears the timeout state and assigns its own epoch.
      expect(startGoal(env, new GoalBlock(2, 64, 0))).toBe(true)
      expect(env.behavior.getGoalEpoch()).toBeGreaterThan(epoch)
      expect(env.behavior.getLastCalcFailureReason()).toBeNull()
      expect(env.behavior.getLastCalcFailureEpoch()).toBe(0)
      expect(env.behavior.calcTimedOutLastTick()).toBe(false)
    }
  })

  it('clears stale failure state and drops a queued old CALC_FAILED when a new goal starts', async () => {
    const env = makeEnv()
    tick(env)
    expect(startGoal(env, new GoalBlock(1, 64, 0))).toBe(true)
    const oldEpoch = env.behavior.getGoalEpoch()
    env.worker.resolve(0, {
      status: 'failure',
      positions: null,
      steps: null,
      numNodesConsidered: 3,
      failureReason: 'exhausted'
    })
    await flush()
    expect(env.behavior.getLastCalcFailureReason()).toBe('exhausted')
    expect(env.behavior.getLastCalcFailureEpoch()).toBe(oldEpoch)

    // Cancel/supersede with a new goal before the old CALC_FAILED event is dispatched.
    expect(startGoal(env, new GoalBlock(2, 64, 0))).toBe(true)
    const newEpoch = env.behavior.getGoalEpoch()
    expect(newEpoch).toBeGreaterThan(oldEpoch)
    expect(env.behavior.getLastCalcFailureReason()).toBeNull()
    expect(env.behavior.getLastCalcError()).toBeNull()
    expect(env.behavior.getLastCalcFailureEpoch()).toBe(0)
    expect(env.behavior.calcFailedLastTick()).toBe(false)
    expect(env.behavior.calcTimedOutLastTick()).toBe(false)

    tick(env, 1)
    expect(env.events).not.toContain(PathEvent.CALC_FAILED)
    expect(env.behavior.calcFailedLastTick()).toBe(false)

    // The new search's own failure is attributed to its epoch, not the old one.
    env.worker.resolve(1, {
      status: 'failure',
      positions: null,
      steps: null,
      numNodesConsidered: 3,
      failureReason: 'exhausted'
    })
    await flush()
    expect(env.behavior.getLastCalcFailureReason()).toBe('exhausted')
    expect(env.behavior.getLastCalcFailureEpoch()).toBe(newEpoch)
    tick(env, 2)
    expect(env.events).toContain(PathEvent.CALC_FAILED)
  })

  it('does not leave calcFailedLastTick set when a CALC_FAILED listener starts a new goal', async () => {
    const env = makeEnv()
    tick(env)
    expect(startGoal(env, new GoalBlock(1, 64, 0))).toBe(true)
    const oldEpoch = env.behavior.getGoalEpoch()
    env.worker.resolve(0, {
      status: 'failure',
      positions: null,
      steps: null,
      numNodesConsidered: 3,
      failureReason: 'exhausted'
    })
    await flush()

    let newEpoch = 0
    env.onPathEvent((event) => {
      if (event === PathEvent.CALC_FAILED) {
        // A listener reacting to the old failure immediately starts a new goto.
        newEpoch = env.behavior.beginGoalSession()
        env.behavior.secretInternalSetGoalAndPath(
          new PathingCommand(new GoalBlock(2, 64, 0), PathingCommandType.SET_GOAL_AND_PATH)
        )
      }
    })
    tick(env, 1)
    expect(newEpoch).toBeGreaterThan(oldEpoch)
    expect(env.behavior.getGoalEpoch()).toBe(newEpoch)
    expect(env.behavior.calcFailedLastTick()).toBe(false)
    expect(env.behavior.getLastCalcFailureReason()).toBeNull()
    expect(env.behavior.getLastCalcError()).toBeNull()
    expect(env.behavior.getLastCalcFailureEpoch()).toBe(0)
    expect(env.worker.requests).toHaveLength(2)
  })

  it('drops a late outcome from a search superseded by a new goal session', async () => {
    const env = makeEnv()
    tick(env)
    expect(startGoal(env, new GoalBlock(1, 64, 0))).toBe(true)
    const oldEpoch = env.behavior.getGoalEpoch()
    // New goal session begins while the old search is still in flight.
    env.behavior.beginGoalSession()
    const newEpoch = env.behavior.getGoalEpoch()
    expect(newEpoch).toBeGreaterThan(oldEpoch)
    // Old worker resolves with success: it must not become the new session's executor.
    env.worker.resolve(0, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)]))
    await flush()
    expect(env.behavior.getCurrent()).toBeNull()
    expect(env.behavior.getInProgress()).toBeNull()
    expect(env.worker.cancelCount).toBeGreaterThan(0)
  })

  it('cancelForBreakGuard cancels the current path and replans on the next tick', async () => {
    const env = makeEnv()
    tick(env)
    expect(startGoal(env, new GoalBlock(2, 64, 0))).toBe(true)
    env.worker.resolve(0, success([[0, 64, 0], [1, 64, 0]], [eastStep(0)]))
    await flush()
    tick(env, 1)
    expect(env.behavior.getCurrent()).not.toBeNull()
    const clearedBefore = env.inputs.cleared
    const stoppedBefore = env.inputs.stoppedBreaking

    env.behavior.cancelForBreakGuard()
    expect(env.inputs.cleared).toBeGreaterThan(clearedBefore)
    expect(env.inputs.stoppedBreaking).toBeGreaterThan(stoppedBefore)

    // Next tick observes the failed current executor and starts a fresh search from the player.
    const requestsBefore = env.worker.requests.length
    tick(env, 2)
    expect(env.behavior.getCurrent()).toBeNull()
    expect(env.worker.requests).toHaveLength(requestsBefore + 1)
    expect(env.events).not.toContain(PathEvent.CANCELED)
  })
})
