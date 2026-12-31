// Ported from Baritone (LGPL-3.0): src/main/java/baritone/behavior/PathingBehavior.java
//
// Adaptation for the persistent path worker:
// - Upstream's AbstractNodeCostSearch on a thread pool is a WorkerSearch handle around
//   PathWorkerClient#search (one search in flight; cancellation through the client's flag).
// - The main-thread CalculationContext (used by PathExecutor) is rebuilt in
//   secretInternalSetGoalAndPath; each worker request snapshots settings/player/world at
//   request time via buildCalculationContextSnapshot.
// - Path segments returned by the worker are rebuilt into RemotePath (PathBase) from the
//   worker-authoritative step descriptors (concrete movement kind + Moves enum entry + src/dest/
//   cost/calculatedWhileLoaded), without re-deriving movements against the live main-thread world.
// - Java's synchronized blocks are unnecessary on the single JS thread; the same state
//   transitions run in the Promise completion callback. Results from a search handle that is
//   no longer this.inProgress (forceCancel cleared it, or the worker was replaced on a world
//   change) are ignored.
// - Goal settings are per bot: onTick calls setGoalSettings(settings), and async completion
//   plus estimatedTicksToGoal run inside withGoalSettings(settings, ...).

import { Behavior } from './Behavior'
import { IPathingBehavior } from '../api/behavior/IPathingBehavior'
import { EventState } from '../api/event/events/type/EventState'
import { PlayerUpdateEvent } from '../api/event/events/PlayerUpdateEvent'
import { TickEvent, TickType } from '../api/event/events/TickEvent'
import { PathEvent } from '../api/event/events/PathEvent'
import type { SprintStateEvent } from '../api/event/events/SprintStateEvent'
import { Input } from '../api/utils/input/Input'
import type { PathingCommand } from '../api/process/PathingCommand'
import type { Goal } from '../api/pathing/goals/Goal'
import { GoalXZ } from '../api/pathing/goals/GoalXZ'
import { goalIsInGoal, setGoalSettings, withGoalSettings } from '../api/pathing/goals/Goal'
import type { IGoalRenderPos } from '../api/utils/interfaces/IGoalRenderPos'
import { BetterBlockPos } from '../api/utils/BetterBlockPos'
import { Direction } from '../api/utils/Direction'
import { IPath } from '../api/pathing/calc/IPath'
import { PathCalculationResult, PathCalculationResultType, type PathFailureReason } from '../api/utils/PathCalculationResult'
import type { IMovement } from '../api/pathing/movement/IMovement'
import { CalculationContext } from '../pathing/movement/CalculationContext'
import type { Movement } from '../pathing/movement/Movement'
import { MovementHelper } from '../pathing/movement/MovementHelper'
import { Moves } from '../pathing/movement/Moves'
import { MovementDownward } from '../pathing/movement/movements/MovementDownward'
import { MovementPillar } from '../pathing/movement/movements/MovementPillar'
import { MovementTraverse } from '../pathing/movement/movements/MovementTraverse'
import { MovementAscend } from '../pathing/movement/movements/MovementAscend'
import { MovementDescend } from '../pathing/movement/movements/MovementDescend'
import { MovementFall } from '../pathing/movement/movements/MovementFall'
import { MovementDiagonal } from '../pathing/movement/movements/MovementDiagonal'
import { MovementParkour } from '../pathing/movement/movements/MovementParkour'
import { PathExecutor, type InProgressSearch } from '../pathing/path/PathExecutor'
import { PathBase } from '../utils/pathing/PathBase'
import { PathingCommandContext } from '../utils/PathingCommandContext'
import { VANILLA_DEFAULT_WORLD_BORDER } from '../utils/BlockStateInterface'
import { buildAvoidanceSnapshot, buildCalculationContextSnapshot } from '../worker/contextSnapshot'
import type {
  PathSearchHandlers,
  PathSearchRequest,
  SearchOutcome,
  SearchProgress
} from '../worker/pathWorkerClient'
import type { BlockCoord, PathStepDescriptor, WorldBorderSnapshot } from '../worker/protocol'
import type { Settings } from '../api/Settings'
import type { WorldLike } from '../api/utils/WorldLike'
import type { PathingBehaviorControl } from '../utils/PathingControlManager'
import type { IBaritone } from '../api/IBaritone'

/**
 * The search client surface PathingBehavior needs. PathWorkerClient satisfies it; tests inject
 * a fake implementation.
 */
export interface PathWorkerSearchLike {
  search(request: PathSearchRequest, handlers?: PathSearchHandlers): Promise<SearchOutcome>
  cancel(): void
}

export interface PathingBehaviorOptions {
  /** Injected worker client for tests; defaults to `(baritone as Baritone).pathWorker`. */
  worker?: PathWorkerSearchLike | null
}

interface ControlManagerLike {
  preTick(): void
  cancelEverything(): void
}

/** Mirrors upstream PathingBehavior#createPathfinder's instanceof check. */
function isGoalRenderPos (goal: Goal): goal is Goal & IGoalRenderPos {
  return typeof (goal as Partial<IGoalRenderPos>).getGoalPos === 'function'
}

function positionsContain (positions: readonly BetterBlockPos[], pos: BetterBlockPos | null): boolean {
  if (pos === null) {
    return false
  }
  return positions.some(candidate => candidate.equals(pos))
}

/**
 * Path-like view of the best path reported by the worker's throttled progress messages.
 * Only positions are consumed (PathExecutor#shouldPause and tickPath backtrack detection).
 */
class ProgressPath extends IPath {
  constructor (
    private readonly path: BetterBlockPos[],
    private readonly goal: Goal
  ) {
    super()
  }

  movements (): IMovement[] {
    return []
  }

  positions (): BetterBlockPos[] {
    return this.path
  }

  getGoal (): Goal {
    return this.goal
  }

  getNumNodesConsidered (): number {
    return 0
  }
}

/**
 * Reconstructs the exact Movement instance from a worker path step without consulting the
 * main-thread world. The worker authoritatively reports the concrete movement class (`kind`),
 * the Moves enum entry that produced the edge (`move`), src/dest, post-processed cost and
 * calculatedWhileLoaded flag.
 */
function validateStepGeometry (moves: Moves, kind: PathStepDescriptor['kind'], src: BetterBlockPos, dest: BetterBlockPos, index: number): void {
  const name = moves.name
  const matchesKind =
    (kind === 'DOWNWARD' && name === 'DOWNWARD') ||
    (kind === 'PILLAR' && name === 'PILLAR') ||
    (kind === 'TRAVERSE' && name.startsWith('TRAVERSE_')) ||
    (kind === 'ASCEND' && name.startsWith('ASCEND_')) ||
    ((kind === 'DESCEND' || kind === 'FALL') && name.startsWith('DESCEND_')) ||
    (kind === 'DIAGONAL' && name.startsWith('DIAGONAL_')) ||
    (kind === 'PARKOUR' && name.startsWith('PARKOUR_'))
  if (!matchesKind) {
    throw new Error(`Remote path step ${index}: kind ${kind} does not match move ${name}`)
  }
  switch (kind) {
    case 'DOWNWARD':
    case 'PILLAR':
    case 'TRAVERSE':
    case 'ASCEND':
      if (dest.x !== src.x + moves.xOffset || dest.y !== src.y + moves.yOffset || dest.z !== src.z + moves.zOffset) {
        throw new Error(`Remote path step ${index}: ${name} ${src.toString()} -> ${dest.toString()} does not match the move offset`)
      }
      break
    case 'DESCEND':
      // DESCEND_* apply0 yields MovementDescend exactly one block below src along the move's column.
      if (dest.x !== src.x + moves.xOffset || dest.y !== src.y - 1 || dest.z !== src.z + moves.zOffset) {
        throw new Error(`Remote path step ${index}: ${name} ${src.toString()} -> ${dest.toString()} does not match the descend offset`)
      }
      break
    case 'FALL':
      // MovementFall has dynamicY: same horizontal column as the move direction, any lower y.
      if (dest.x !== src.x + moves.xOffset || dest.z !== src.z + moves.zOffset || dest.y >= src.y) {
        throw new Error(`Remote path step ${index}: ${name} ${src.toString()} -> ${dest.toString()} does not match the fall direction`)
      }
      break
    case 'DIAGONAL':
      if (dest.x !== src.x + moves.xOffset || dest.z !== src.z + moves.zOffset) {
        throw new Error(`Remote path step ${index}: ${name} ${src.toString()} -> ${dest.toString()} does not match the diagonal direction`)
      }
      break
    case 'PARKOUR': {
      const dx = dest.x - src.x
      const dz = dest.z - src.z
      if (
        Math.abs(dx) + Math.abs(dz) === 0 ||
        (moves.xOffset !== 0 && Math.sign(dx) !== Math.sign(moves.xOffset)) ||
        (moves.zOffset !== 0 && Math.sign(dz) !== Math.sign(moves.zOffset)) ||
        (moves.xOffset === 0 && dx !== 0) ||
        (moves.zOffset === 0 && dz !== 0) ||
        (dest.y !== src.y && dest.y !== src.y + 1)
      ) {
        throw new Error(`Remote path step ${index}: ${name} ${src.toString()} -> ${dest.toString()} does not match the parkour direction`)
      }
      break
    }
    default:
      break
  }
}

function reconstructMovement (baritone: IBaritone, step: PathStepDescriptor, index: number): Movement {
  const src = new BetterBlockPos(step.src[0], step.src[1], step.src[2])
  const dest = new BetterBlockPos(step.dest[0], step.dest[1], step.dest[2])
  const moves = Moves.valueOf(step.move)
  validateStepGeometry(moves, step.kind, src, dest, index)
  let movement: Movement
  switch (step.kind) {
    case 'DOWNWARD':
      movement = new MovementDownward(baritone, src, dest)
      break
    case 'PILLAR':
      movement = new MovementPillar(baritone, src, dest)
      break
    case 'TRAVERSE':
      movement = new MovementTraverse(baritone, src, dest)
      break
    case 'ASCEND':
      movement = new MovementAscend(baritone, src, dest)
      break
    case 'DESCEND':
      movement = new MovementDescend(baritone, src, dest)
      break
    case 'FALL':
      movement = new MovementFall(baritone, src, dest)
      break
    case 'DIAGONAL': {
      let dir1: Direction
      let dir2: Direction
      switch (moves) {
        case Moves.DIAGONAL_NORTHEAST:
          dir1 = Direction.NORTH; dir2 = Direction.EAST; break
        case Moves.DIAGONAL_NORTHWEST:
          dir1 = Direction.NORTH; dir2 = Direction.WEST; break
        case Moves.DIAGONAL_SOUTHEAST:
          dir1 = Direction.SOUTH; dir2 = Direction.EAST; break
        case Moves.DIAGONAL_SOUTHWEST:
          dir1 = Direction.SOUTH; dir2 = Direction.WEST; break
        default:
          throw new Error(`Remote path step ${index}: move ${step.move} is not diagonal`)
      }
      movement = new MovementDiagonal(baritone, src, dir1, dir2, dest.y - src.y)
      break
    }
    case 'PARKOUR': {
      let direction: Direction
      switch (moves) {
        case Moves.PARKOUR_NORTH:
          direction = Direction.NORTH; break
        case Moves.PARKOUR_SOUTH:
          direction = Direction.SOUTH; break
        case Moves.PARKOUR_EAST:
          direction = Direction.EAST; break
        case Moves.PARKOUR_WEST:
          direction = Direction.WEST; break
        default:
          throw new Error(`Remote path step ${index}: move ${step.move} is not parkour`)
      }
      const dist = Math.abs(dest.x - src.x) + Math.abs(dest.z - src.z)
      movement = MovementParkour.recreate(baritone, src, dist, direction, dest.y > src.y)
      break
    }
    default:
      throw new Error(`Remote path step ${index}: unknown movement kind ${String((step as { kind?: unknown }).kind)}`)
  }
  if (!movement.getSrc().equals(src) || !movement.getDest().equals(dest)) {
    throw new Error(
      `Remote path step ${index} (${step.kind}/${step.move}) built ${movement.getSrc().toString()} -> ` +
      `${movement.getDest().toString()} instead of ${src.toString()} -> ${dest.toString()}`
    )
  }
  movement.override(step.cost)
  movement.setCalculatedWhileLoaded(step.calculatedWhileLoaded)
  movement.movesName = step.move
  return movement
}

/**
 * A path segment built from a successful worker result: positions plus movement descriptors
 * (worker-authoritative move kind/enum/src/dest/cost/calculatedWhileLoaded). Movements are
 * reconstructed directly from those descriptors without re-deriving them against the live world.
 */
export class RemotePath extends PathBase {
  private readonly start: BetterBlockPos
  private readonly end: BetterBlockPos
  private readonly path: BetterBlockPos[]
  private readonly movementsList: IMovement[] = []
  private readonly goal: Goal
  private readonly numNodes: number
  private readonly context: CalculationContext

  constructor (
    positions: readonly BlockCoord[],
    steps: readonly PathStepDescriptor[],
    goal: Goal,
    numNodes: number,
    context: CalculationContext
  ) {
    super()
    if (positions.length === 0) {
      throw new Error('Remote path has no positions')
    }
    this.path = positions.map(([x, y, z]) => new BetterBlockPos(x, y, z))
    this.start = this.path[0]!
    this.end = this.path[this.path.length - 1]!
    this.goal = goal
    this.numNodes = numNodes
    this.context = context
    if (steps.length !== this.path.length - 1) {
      throw new Error(`Remote path step count ${steps.length} does not match positions ${this.path.length}`)
    }
    const baritone = context.getBaritone()
    for (let i = 0; i < steps.length; i++) {
      this.movementsList.push(reconstructMovement(baritone, steps[i]!, i))
    }
    this.sanityCheck()
  }

  protected override settings (): Settings | null {
    return this.context.settings
  }

  protected override goalWorld (): WorldLike {
    return this.context.world
  }

  movements (): IMovement[] {
    return this.movementsList
  }

  positions (): BetterBlockPos[] {
    return this.path
  }

  getGoal (): Goal {
    return this.goal
  }

  getNumNodesConsidered (): number {
    return this.numNodes
  }

  override getSrc (): BetterBlockPos {
    return this.start
  }

  override getDest (): BetterBlockPos {
    return this.end
  }
}

/**
 * In-progress search adapter: holds the latest progress path for pause/backtrack detection and
 * forwards cancellation to the worker client. The actual calculation runs asynchronously in the
 * path worker, so the synchronous IPathFinder#calculate entry point is not usable.
 */
class WorkerSearch implements InProgressSearch {
  private progressPath: ProgressPath | null = null
  private finished = false
  private cancelled = false

  constructor (
    private readonly worker: PathWorkerSearchLike,
    private readonly goal: Goal,
    private readonly start: BetterBlockPos,
    readonly epoch: number
  ) {}

  getGoal (): Goal {
    return this.goal
  }

  getStart (): BetterBlockPos {
    return this.start
  }

  bestPathSoFar (): IPath | null {
    return this.progressPath
  }

  pathToMostRecentNodeConsidered (): IPath | null {
    return this.progressPath
  }

  isFinished (): boolean {
    return this.finished
  }

  calculate (_primaryTimeout: number, _failureTimeout: number): PathCalculationResult {
    throw new Error('WorkerSearch is asynchronous; use PathingBehavior to start path calculation')
  }

  cancel (): void {
    this.cancelled = true
    this.worker.cancel()
  }

  setProgress (progress: SearchProgress): void {
    if (this.cancelled || progress.positions.length === 0) {
      return
    }
    const positions = progress.positions.map(([x, y, z]) => new BetterBlockPos(x, y, z))
    this.progressPath = new ProgressPath(positions, this.goal)
  }

  markFinished (): void {
    this.finished = true
  }
}

function isSupersededError (error: unknown): boolean {
  return error instanceof Error && error.message === 'Search superseded by a newer search request'
}

/**
 * Behavior to execute a precomputed path
 *
 * @author leijurv
 */
export class PathingBehavior extends Behavior implements IPathingBehavior, PathingBehaviorControl {
  private current: PathExecutor | null = null
  private next: PathExecutor | null = null

  private goal: Goal | null = null
  private context: CalculationContext | null = null

  /* eta */
  private ticksElapsedSoFar = 0
  private startPosition: BetterBlockPos | null = null

  private safeToCancel = false
  private pauseRequestedLastTick = false
  private unpausedLastTick = false
  private pausedThisTick = false
  private cancelRequested = false
  private calcFailedLastTickValue = false
  private calcTimedOutLastTickValue = false
  private pendingCalcTimeout = false
  private lastCalcFailureReasonValue: PathFailureReason | null = null
  private lastCalcErrorValue: string | null = null
  private lastCalcFailureEpochValue = 0

  /**
   * Monotonic goal-session epoch. Advances whenever a new goal/search session begins
   * (CustomGoalProcess#setGoal/setGoalAndPath/path, direct search requests for a new goal) and
   * on explicit cancellation. Continuation/plan-ahead searches and automatic timeout retries of
   * an in-flight goal reuse the current epoch. Outcomes from searches whose epoch no longer
   * matches are dropped; failures record this epoch so old queued CALC_FAILED events and
   * residual failure state can never be attributed to a newer goal/search.
   */
  private goalEpochValue = 0
  /**
   * True after CustomGoalProcess synchronously began a session (beginGoalSession): the next
   * actual search start belongs to that epoch instead of starting yet another one.
   */
  private goalEpochPrepared = false

  private inProgress: WorkerSearch | null = null

  private expectedSegmentStart: BetterBlockPos | null = null

  private toDispatch: Array<{ event: PathEvent; epoch: number }> = []

  private readonly injectedWorker: PathWorkerSearchLike | null

  constructor (baritone: IBaritone, options: PathingBehaviorOptions = {}) {
    super(baritone)
    this.injectedWorker = options.worker ?? null
  }

  private controlManager (): ControlManagerLike {
    return this.baritone.getPathingControlManager() as unknown as ControlManagerLike
  }

  private requireContext (): CalculationContext {
    if (this.context === null) {
      throw new Error('CalculationContext is not initialized')
    }
    return this.context
  }

  private requireExpectedSegmentStart (): BetterBlockPos {
    if (this.expectedSegmentStart === null) {
      throw new Error('expectedSegmentStart is not initialized (PathingBehavior.onTick must run first)')
    }
    return this.expectedSegmentStart
  }

  private resolveWorker (): PathWorkerSearchLike {
    if (this.injectedWorker !== null) {
      return this.injectedWorker
    }
    const host = this.baritone as unknown as { pathWorker?: PathWorkerSearchLike | null }
    const worker = host.pathWorker
    if (worker === null || worker === undefined) {
      throw new Error('No path worker available (world not initialized yet)')
    }
    return worker
  }

  private queuePathEvent (event: PathEvent): void {
    this.toDispatch.push({ event, epoch: this.goalEpochValue })
  }

  private dispatchEvents (): void {
    const curr = this.toDispatch.splice(0, this.toDispatch.length)
    const epochAtDispatch = this.goalEpochValue
    let calcFailed = false
    for (const { event, epoch } of curr) {
      // A failure event from a superseded session must not influence or be delivered to listeners
      // of the newer session (PathEvent carries no payload; epoch ownership is queried via
      // getLastCalcFailureEpoch()).
      if (
        (event === PathEvent.CALC_FAILED || event === PathEvent.NEXT_CALC_FAILED) &&
        epoch !== this.goalEpochValue
      ) {
        continue
      }
      if (event === PathEvent.CALC_FAILED) {
        calcFailed = true
      }
      this.baritone.getGameEventHandler().onPathEvent?.(event)
    }
    // A listener may have started a new goal/session while handling an event; never clobber the
    // freshly cleared state of that newer epoch.
    if (this.goalEpochValue === epochAtDispatch) {
      this.calcFailedLastTickValue = calcFailed
      this.calcTimedOutLastTickValue = this.pendingCalcTimeout
      this.pendingCalcTimeout = false
    }
  }

  /**
   * Advance the goal/search session epoch and clear all failure/timeout/error state from the
   * previous session, including queued failure events that have not been dispatched yet.
   */
  private resetGoalSessionState (): number {
    this.goalEpochValue++
    this.goalEpochPrepared = false
    this.clearCalcFailureState()
    this.purgeStaleFailureEvents()
    return this.goalEpochValue
  }

  /**
   * Begin a new goal/path session on behalf of CustomGoalProcess (synchronous with the caller's
   * setGoal/setGoalAndPath/path call). The next search started for this goal reuses this epoch
   * instead of bumping it again. Any in-flight search from the previous session is cancelled and
   * dropped so its late outcome cannot be mistaken for the new session.
   */
  beginGoalSession (): number {
    const epoch = this.resetGoalSessionState()
    this.goalEpochPrepared = true
    if (this.inProgress !== null) {
      this.inProgress.cancel()
      this.inProgress = null
    }
    return epoch
  }

  private clearCalcFailureState (): void {
    this.lastCalcFailureReasonValue = null
    this.lastCalcErrorValue = null
    this.lastCalcFailureEpochValue = 0
    this.calcFailedLastTickValue = false
    this.calcTimedOutLastTickValue = false
    this.pendingCalcTimeout = false
  }

  private purgeStaleFailureEvents (): void {
    this.toDispatch = this.toDispatch.filter(({ event, epoch }) =>
      (event !== PathEvent.CALC_FAILED && event !== PathEvent.NEXT_CALC_FAILED) ||
      epoch === this.goalEpochValue
    )
  }

  override onTick (event: TickEvent): void {
    setGoalSettings(this.baritone.settings())
    this.dispatchEvents()
    if (event.getType() === TickType.OUT) {
      this.resetGoalSessionState()
      this.secretInternalSegmentCancel()
      this.controlManager().cancelEverything()
      return
    }

    this.expectedSegmentStart = this.pathStart()
    this.controlManager().preTick()
    this.tickPath()
    this.ticksElapsedSoFar++
    this.dispatchEvents()
  }

  override onPlayerSprintState (event: SprintStateEvent): void {
    const current = this.current
    if (current !== null && this.isPathing()) {
      event.setState(current.isSprinting())
    }
  }

  /**
   * Upstream toggles Minecraft's autoJump option around the player update while a path is
   * executing. Mineflayer has no autoJump client option, so there is nothing to toggle.
   */
  override onPlayerUpdate (_event: PlayerUpdateEvent): void {}

  private tickPath (): void {
    this.pausedThisTick = false
    if (this.pauseRequestedLastTick && this.safeToCancel) {
      this.pauseRequestedLastTick = false
      if (this.unpausedLastTick) {
        this.baritone.getInputOverrideHandler().clearAllKeys()
        this.baritone.getInputOverrideHandler().getBlockBreakHelper?.().stopBreakingBlock()
      }
      this.unpausedLastTick = false
      this.pausedThisTick = true
      return
    }
    this.unpausedLastTick = true
    if (this.cancelRequested) {
      this.cancelRequested = false
      this.baritone.getInputOverrideHandler().clearAllKeys()
    }
    const expected = this.expectedSegmentStart
    if (this.inProgress !== null) {
      // we are calculating
      // are we calculating the right thing though? 🤔
      const calcFrom = this.inProgress.getStart()
      const currentBest = this.inProgress.bestPathSoFar()
      if (
        (this.current === null || !this.current.getPath().getDest().equals(calcFrom)) // if current ends in inProgress's start, then we're ok
        && !calcFrom.equals(this.ctx.playerFeet()) && (expected === null || !calcFrom.equals(expected)) // if current starts in our playerFeet or pathStart, then we're ok
        && (
          currentBest === null ||
          (
            !positionsContain(currentBest.positions(), this.ctx.playerFeet()) &&
            !positionsContain(currentBest.positions(), expected)
          )
        ) // when it was *just* started, currentBest will be empty so we need to also check calcFrom since that's always present
      ) {
        this.inProgress.cancel() // cancellation doesn't dispatch any events
      }
    }
    if (this.current === null) {
      return
    }
    this.safeToCancel = this.current.onTick()
    if (this.current.failed() || this.current.finished()) {
      this.current = null
      const feet = this.ctx.playerFeet()
      if (this.goal === null || goalIsInGoal(this.goal, feet.x, feet.y, feet.z, this.ctx.world())) {
        this.baritone.logDebug('All done. At ' + String(this.goal))
        this.queuePathEvent(PathEvent.AT_GOAL)
        this.next = null
        if (this.baritone.settings().disconnectOnArrival.value) {
          this.ctx.world().disconnect?.()
        }
        return
      }
      if (
        this.next !== null &&
        !positionsContain(this.next.getPath().positions(), feet) &&
        !positionsContain(this.next.getPath().positions(), expected)
      ) { // can contain either one
        // if the current path failed, we may not actually be on the next one, so make sure
        this.baritone.logDebug('Discarding next path as it does not contain current position')
        // for example if we had a nicely planned ahead path that starts where current ends
        // that's all fine and good
        // but if we fail in the middle of current
        // we're nowhere close to our planned ahead path
        // so need to discard it sadly.
        this.queuePathEvent(PathEvent.DISCARD_NEXT)
        this.next = null
      }
      if (this.next !== null) {
        this.baritone.logDebug('Continuing on to planned next path')
        this.queuePathEvent(PathEvent.CONTINUING_ONTO_PLANNED_NEXT)
        this.current = this.next
        this.next = null
        this.current.onTick() // don't waste a tick doing nothing, get started right away
        return
      }
      // at this point, current just ended, but we aren't in the goal and have no plan for the future
      if (this.inProgress !== null) {
        this.queuePathEvent(PathEvent.PATH_FINISHED_NEXT_STILL_CALCULATING)
        return
      }
      // we aren't calculating
      this.queuePathEvent(PathEvent.CALC_STARTED)
      this.findPathInNewThread(this.requireExpectedSegmentStart(), true, this.requireContext(), false)
      return
    }
    // at this point, we know current is in progress
    if (this.safeToCancel && this.next !== null && this.next.snipsnapifpossible()) {
      // a movement just ended; jump directly onto the next path
      this.baritone.logDebug('Splicing into planned next path early...')
      this.queuePathEvent(PathEvent.SPLICING_ONTO_NEXT_EARLY)
      this.current = this.next
      this.next = null
      this.current.onTick()
      return
    }
    if (this.baritone.settings().splicePath.value) {
      this.current = this.current.trySplice(this.next)
    }
    if (this.next !== null && this.current.getPath().getDest().equals(this.next.getPath().getDest())) {
      this.next = null
    }
    if (this.inProgress !== null) {
      // if we aren't calculating right now
      return
    }
    if (this.next !== null) {
      // and we have no plan for what to do next
      return
    }
    const current = this.current
    const dest = current.getPath().getDest()
    if (this.goal === null || goalIsInGoal(this.goal, dest.x, dest.y, dest.z, this.ctx.world())) {
      // and this path doesn't get us all the way there
      return
    }
    const ticksRemaining = this.ticksRemainingInSegment(false)
    if (ticksRemaining !== null && ticksRemaining < this.baritone.settings().planningTickLookahead.value) {
      // and this path has 7.5 seconds or less left
      // don't include the current movement so a very long last movement (e.g. descend) doesn't trip it up
      // if we actually included current, it wouldn't start planning ahead until the last movement was done, if the last movement took more than 7.5 seconds on its own
      this.baritone.logDebug('Path almost over. Planning ahead...')
      this.queuePathEvent(PathEvent.NEXT_SEGMENT_CALC_STARTED)
      this.findPathInNewThread(dest, false, this.requireContext(), false)
    }
  }

  secretInternalSetGoal (goal: Goal | null): void {
    this.goal = goal
  }

  secretInternalSetGoalAndPath (command: PathingCommand): boolean {
    // An automatic retry of the same goal after a non-terminal timeout stays in the same goal
    // session epoch (a caller that captured getGoalEpoch() after setGoalAndPath() keeps matching
    // later failures of that goto); every new goal/direct search request starts a new epoch.
    const isTimeoutRetry = !this.goalEpochPrepared &&
      this.goal !== null && this.goal === command.goal &&
      this.lastCalcFailureReasonValue === 'timeout'
    this.secretInternalSetGoal(command.goal)
    if (command instanceof PathingCommandContext) {
      this.context = command.desiredCalcContext
    } else {
      this.context = new CalculationContext(this.baritone, true)
    }
    if (this.goal === null) {
      this.goalEpochPrepared = false
      return false
    }
    const feet = this.ctx.playerFeet()
    if (goalIsInGoal(this.goal, feet.x, feet.y, feet.z, this.ctx.world())) {
      this.goalEpochPrepared = false
      return false
    }
    if (this.current !== null) {
      return false
    }
    if (this.inProgress !== null) {
      return false
    }
    this.queuePathEvent(PathEvent.CALC_STARTED)
    this.findPathInNewThread(this.requireExpectedSegmentStart(), true, this.context, !isTimeoutRetry)
    return true
  }

  getGoal (): Goal | null {
    return this.goal
  }

  isPathing (): boolean {
    return this.hasPath() && !this.pausedThisTick
  }

  getCurrent (): PathExecutor | null {
    return this.current
  }

  getNext (): PathExecutor | null {
    return this.next
  }

  getInProgress (): InProgressSearch | null {
    return this.inProgress
  }

  // Upstream IPathingBehavior default methods (TS abstract class defaults cannot be inherited
  // alongside Behavior; Behavior is the Java superclass).
  ticksRemainingInSegment (includeCurrentMovement: boolean = true): number | null {
    const current = this.getCurrent()
    if (current === null) {
      return null
    }
    const start = includeCurrentMovement ? current.getPosition() : current.getPosition() + 1
    return current.getPath().ticksRemainingFrom(start)
  }

  hasPath (): boolean {
    return this.getCurrent() !== null
  }

  getPath (): IPath | null {
    return this.getCurrent()?.getPath() ?? null
  }

  isSafeToCancel (): boolean {
    if (this.current === null) {
      const elytra = this.baritone.getElytraProcess?.()
      return elytra === undefined || !elytra.isActive() || elytra.isSafeToCancel()
    }
    return this.safeToCancel
  }

  requestPause (): void {
    this.pauseRequestedLastTick = true
  }

  cancelSegmentIfSafe (): boolean {
    if (this.isSafeToCancel()) {
      this.secretInternalSegmentCancel()
      return true
    }
    return false
  }

  cancelEverything (): boolean {
    this.resetGoalSessionState()
    const doIt = this.isSafeToCancel()
    if (doIt) {
      this.secretInternalSegmentCancel()
    }
    this.controlManager().cancelEverything() // regardless of if we can stop the current segment, we can still stop the processes
    return doIt
  }

  calcFailedLastTick (): boolean { // NOT exposed on public api
    return this.calcFailedLastTickValue
  }

  /**
   * Why the last failed search stopped: 'exhausted' (proven no path), 'timeout' (search
   * deadline; non-terminal and retryable) or 'exception' (engine/worker error or malformed
   * result). Null after a successful search, before any failure, or after a new session reset.
   */
  getLastCalcFailureReason (): PathFailureReason | null {
    return this.lastCalcFailureReasonValue
  }

  /** Error text for a search failure with reason 'exception'; null otherwise / after reset. */
  getLastCalcError (): string | null {
    return this.lastCalcErrorValue
  }

  /** Current monotonic goal/search session epoch (starts at 0; first session is 1). */
  getGoalEpoch (): number {
    return this.goalEpochValue
  }

  /**
   * Epoch of the last recorded calc failure (exhausted/timeout/exception); 0 when no failure is
   * recorded. A failure is attributed only to the search that ran in that epoch; starting a new
   * goal/search or cancelling clears it to 0.
   */
  getLastCalcFailureEpoch (): number {
    return this.lastCalcFailureEpochValue
  }

  /** True after a search timed out, until the next tick's event dispatch consumes it. */
  calcTimedOutLastTick (): boolean {
    return this.calcTimedOutLastTickValue || this.pendingCalcTimeout
  }

  softCancelIfSafe (): void {
    this.inProgress?.cancel() // only cancel ours
    if (!this.isSafeToCancel()) {
      return
    }
    this.current = null
    this.next = null
    this.cancelRequested = true
    // do everything BUT clear keys
  }

  // just cancel the current path
  secretInternalSegmentCancel (): void {
    this.queuePathEvent(PathEvent.CANCELED)
    this.inProgress?.cancel()
    if (this.current !== null) {
      this.current = null
      this.next = null
      this.baritone.getInputOverrideHandler().clearAllKeys()
      this.baritone.getInputOverrideHandler().getBlockBreakHelper?.().stopBreakingBlock()
    }
  }

  /**
   * Executor-side break guard rejected the block currently being mined. Stop the active
   * movement (failed executor makes tickPath start a fresh search) without emitting CANCELED or
   * dropping the goal process. When no executor is active, only stop the forced dig input.
   */
  cancelForBreakGuard (): void {
    if (this.current !== null) {
      this.current.cancel()
      this.inProgress?.cancel()
      this.inProgress = null
      return
    }
    this.inProgress?.cancel()
    this.inProgress = null
    this.baritone.getInputOverrideHandler().setInputForceState(Input.CLICK_LEFT, false)
    this.baritone.getInputOverrideHandler().clearAllKeys()
    this.baritone.getInputOverrideHandler().getBlockBreakHelper?.().stopBreakingBlock()
  }

  forceCancel (): void { // exposed on public api because :sob:
    this.cancelEverything()
    this.secretInternalSegmentCancel()
    this.inProgress = null
  }

  secretInternalGetCalculationContext (): CalculationContext {
    return this.requireContext()
  }

  estimatedTicksToGoal (): number | null {
    return withGoalSettings(this.baritone.settings(), () => {
      const currentPos = this.ctx.playerFeet()
      if (this.goal === null || this.startPosition === null) {
        return null
      }
      if (goalIsInGoal(this.goal, currentPos.x, currentPos.y, currentPos.z, this.ctx.world())) {
        this.resetEstimatedTicksToGoal()
        return 0.0
      }
      if (this.ticksElapsedSoFar === 0) {
        return null
      }
      const current = this.goal.heuristic(currentPos.x, currentPos.y, currentPos.z)
      const start = this.goal.heuristic(this.startPosition.x, this.startPosition.y, this.startPosition.z)
      if (current === start) { // can't check above because current and start can be equal even if currentPos and startPosition are not
        return null
      }
      const eta = Math.abs(current - (this.goal.heuristicAtGoal?.() ?? 0)) * this.ticksElapsedSoFar / Math.abs(start - current)
      return eta
    })
  }

  private resetEstimatedTicksToGoal (start?: BetterBlockPos): void {
    this.ticksElapsedSoFar = 0
    this.startPosition = start ?? this.requireExpectedSegmentStart()
  }

  /**
   * See issue #209
   *
   * @return The starting block for a new path
   */
  pathStart (): BetterBlockPos {
    const feet = this.ctx.playerFeet()
    if (!MovementHelper.canWalkOn(this.ctx, feet.below())) {
      if (this.ctx.player().onGround()) {
        const playerX = this.ctx.player().position().x
        const playerZ = this.ctx.player().position().z
        const closest: BetterBlockPos[] = []
        for (let dx = -1; dx <= 1; dx++) {
          for (let dz = -1; dz <= 1; dz++) {
            closest.push(new BetterBlockPos(feet.x + dx, feet.y, feet.z + dz))
          }
        }
        closest.sort((a, b) => {
          const da = ((a.x + 0.5) - playerX) * ((a.x + 0.5) - playerX) + ((a.z + 0.5) - playerZ) * ((a.z + 0.5) - playerZ)
          const db = ((b.x + 0.5) - playerX) * ((b.x + 0.5) - playerX) + ((b.z + 0.5) - playerZ) * ((b.z + 0.5) - playerZ)
          return da - db
        })
        for (let i = 0; i < 4; i++) {
          const possibleSupport = closest[i]!
          const xDist = Math.abs((possibleSupport.x + 0.5) - playerX)
          const zDist = Math.abs((possibleSupport.z + 0.5) - playerZ)
          if (xDist > 0.8 && zDist > 0.8) {
            // can't possibly be sneaking off of this one, we're too far away
            continue
          }
          if (MovementHelper.canWalkOn(this.ctx, possibleSupport.below()) && MovementHelper.canWalkThrough(this.ctx, possibleSupport) && MovementHelper.canWalkThrough(this.ctx, possibleSupport.above())) {
            // this is plausible
            return possibleSupport
          }
        }
      } else {
        // !onGround
        // we're in the middle of a jump
        if (MovementHelper.canWalkOn(this.ctx, feet.below().below())) {
          return feet.below()
        }
      }
    }
    return feet
  }

  /**
   * Start an asynchronous path search in the path worker to target blockpos.
   * This must be called when inProgress is null.
   */
  private findPathInNewThread (
    start: BetterBlockPos,
    talkAboutIt: boolean,
    context: CalculationContext,
    newSession: boolean = true
  ): void {
    if (this.inProgress !== null) {
      throw new Error('Already doing it')
    }
    const goal = this.goal
    if (goal === null) {
      this.baritone.logDebug('no goal')
      return
    }
    // Every new goal/search session request advances the epoch and clears stale failure state.
    // CustomGoalProcess#beginGoalSession already advanced it synchronously (so the epoch observed
    // right after setGoalAndPath() matches this search); direct search requests advance it here.
    // Continuation/plan-ahead searches and automatic timeout retries of an in-flight goal reuse
    // the goal-session epoch so a caller that captured it after setGoalAndPath() keeps matching
    // subsequent failures of that goto.
    if (this.goalEpochPrepared) {
      this.goalEpochPrepared = false
    } else if (newSession) {
      this.resetGoalSessionState()
    }
    this.clearCalcFailureState()
    const settings = this.baritone.settings()
    const primaryTimeout = this.current === null
      ? settings.primaryTimeoutMS.value
      : settings.planAheadPrimaryTimeoutMS.value
    const failureTimeout = this.current === null
      ? settings.failureTimeoutMS.value
      : settings.planAheadFailureTimeoutMS.value

    let transformed = goal
    if (settings.simplifyUnloadedYCoord.value && isGoalRenderPos(goal)) {
      const pos = goal.getGoalPos()
      if (!context.bsi.worldContainsLoadedChunk(pos.x, pos.z)) {
        transformed = new GoalXZ(pos.x, pos.z)
      }
    }
    if (transformed !== goal) { // will return the exact same object if simplification didn't happen
      const goalClass = (goal.constructor as { name?: string } | undefined)?.name ?? 'Goal'
      this.baritone.logDebug('Simplifying ' + goalClass + ' to GoalXZ due to distance')
    }

    // Upstream createPathfinder: if feet are within 1 block horizontally at the same Y as the
    // path start, A* uses feet as realStart (Path's zero-length start node fallback, PR #4519).
    const feet = this.ctx.playerFeet()
    let realStart = new BetterBlockPos(start)
    const sub = feet.subtract(realStart)
    if (feet.getY() === realStart.getY() && Math.abs(sub.getX()) <= 1 && Math.abs(sub.getZ()) <= 1) {
      realStart = feet
    }

    const previousPath = this.current === null
      ? null
      : this.current.getPath().positions().map(p => ({ x: p.x, y: p.y, z: p.z }))

    const worldBorder = this.ctx.world().getWorldBorder?.() ?? VANILLA_DEFAULT_WORLD_BORDER
    const borderSnapshot: WorldBorderSnapshot = {
      minX: worldBorder.getMinX(),
      maxX: worldBorder.getMaxX(),
      minZ: worldBorder.getMinZ(),
      maxZ: worldBorder.getMaxZ()
    }
    const snapshot = buildCalculationContextSnapshot(this.baritone, borderSnapshot, context)
    const avoidance = buildAvoidanceSnapshot(this.baritone)

    this.goalEpochPrepared = false
    const worker = this.resolveWorker()
    const search = new WorkerSearch(worker, transformed, new BetterBlockPos(start), this.goalEpochValue)
    const request: PathSearchRequest = {
      start: { x: start.x, y: start.y, z: start.z },
      realStart: { x: realStart.x, y: realStart.y, z: realStart.z },
      goal: transformed,
      context: snapshot,
      previousPath,
      primaryTimeoutMS: primaryTimeout,
      failureTimeoutMS: failureTimeout,
      avoidance
    }

    this.inProgress = search
    if (talkAboutIt) {
      this.baritone.logDebug('Starting to search for path from ' + start.toString() + ' to ' + goal.toString())
    }

    const handlers: PathSearchHandlers = {
      onProgress: (progress) => {
        if (this.inProgress === search) {
          search.setProgress(progress)
        }
      }
    }
    worker.search(request, handlers).then(
      (outcome) => {
        search.markFinished()
        this.handleSearchOutcome(search, start, goal, talkAboutIt, context, outcome)
      },
      (error: unknown) => {
        search.markFinished()
        if (this.inProgress !== search) {
          return
        }
        if (isSupersededError(error)) {
          this.handleSearchOutcome(search, start, goal, talkAboutIt, context, {
            status: 'cancelled',
            positions: null,
            steps: null,
            numNodesConsidered: 0
          })
          return
        }
        const message = error instanceof Error ? error.message : String(error)
        if (error instanceof Error && error.stack !== undefined) {
          console.error(error.stack)
        }
        this.handleSearchOutcome(search, start, goal, talkAboutIt, context, {
          status: 'exception',
          positions: null,
          steps: null,
          numNodesConsidered: 0,
          error: message
        })
      }
    )
  }

  private recordCalcSuccess (): void {
    this.lastCalcFailureReasonValue = null
    this.lastCalcErrorValue = null
    this.lastCalcFailureEpochValue = 0
    this.pendingCalcTimeout = false
  }

  private recordCalcFailure (reason: PathFailureReason, errorText: string | null): void {
    this.lastCalcFailureReasonValue = reason
    this.lastCalcErrorValue = reason === 'exception' ? errorText : null
    this.lastCalcFailureEpochValue = this.goalEpochValue
    if (reason === 'timeout') {
      this.pendingCalcTimeout = true
    } else {
      this.pendingCalcTimeout = false
    }
  }

  private handleSearchOutcome (
    search: WorkerSearch,
    start: BetterBlockPos,
    goal: Goal,
    talkAboutIt: boolean,
    context: CalculationContext,
    outcome: SearchOutcome
  ): void {
    if (this.inProgress !== search) {
      // Cancelled through forceCancel (which clears inProgress) or superseded by a new worker.
      return
    }
    if (search.epoch !== this.goalEpochValue) {
      // Superseded by a new goal/search session. Drop the result without recording failure or
      // emitting events, and clear inProgress so the new session can start its own search.
      this.inProgress = null
      return
    }
    withGoalSettings(this.baritone.settings(), () => {
      let executor: PathExecutor | null = null
      let resultType: PathCalculationResultType
      let failureReason: PathFailureReason | null = null
      let failureError: string | null = null
      try {
        if (outcome.status === 'success') {
          if (outcome.positions === null || outcome.steps === null) {
            throw new Error('Path worker reported success without path positions/steps')
          }
          const path = new RemotePath(outcome.positions, outcome.steps, search.getGoal(), outcome.numNodesConsidered, context)
          const dest = path.getDest()
          resultType = goalIsInGoal(search.getGoal(), dest.x, dest.y, dest.z, context.world)
            ? PathCalculationResultType.SUCCESS_TO_GOAL
            : PathCalculationResultType.SUCCESS_SEGMENT
          executor = new PathExecutor(this, path)
        } else if (outcome.status === 'failure') {
          resultType = PathCalculationResultType.FAILURE
          failureReason = outcome.failureReason ?? 'exhausted'
        } else if (outcome.status === 'cancelled') {
          resultType = PathCalculationResultType.CANCELLATION
        } else {
          const message = outcome.error !== undefined && outcome.error !== ''
            ? outcome.error
            : 'unknown path calculation error'
          console.error('Pathing exception: ' + message)
          resultType = PathCalculationResultType.EXCEPTION
          failureReason = 'exception'
          failureError = message
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        console.error('Pathing exception: ' + message)
        if (error instanceof Error && error.stack !== undefined) {
          console.error(error.stack)
        }
        resultType = PathCalculationResultType.EXCEPTION
        failureReason = 'exception'
        failureError = message
        executor = null
      }

      if (this.current === null) {
        if (executor !== null) {
          if (positionsContain(executor.getPath().positions(), this.expectedSegmentStart)) {
            this.queuePathEvent(PathEvent.CALC_FINISHED_NOW_EXECUTING)
            this.current = executor
            this.recordCalcSuccess()
            this.resetEstimatedTicksToGoal(start)
          } else {
            this.baritone.logDebug('Warning: discarding orphan path segment with incorrect start')
          }
        } else if (resultType !== PathCalculationResultType.CANCELLATION) {
          // exhausted and exception are terminal: dispatch CALC_FAILED so CustomGoalProcess stops
          // (onLostControl) instead of retrying the same failing worker/result every tick.
          // A timeout is non-terminal: expose it through getLastCalcFailureReason()/epoch and
          // calcTimedOutLastTick() without dispatching CALC_FAILED.
          const reason = failureReason ?? 'exhausted'
          this.recordCalcFailure(reason, failureError)
          if (reason !== 'timeout') {
            this.queuePathEvent(PathEvent.CALC_FAILED)
          }
        }
      } else {
        if (this.next === null) {
          if (executor !== null) {
            if (executor.getPath().getSrc().equals(this.current.getPath().getDest())) {
              this.queuePathEvent(PathEvent.NEXT_SEGMENT_CALC_FINISHED)
              this.next = executor
              this.recordCalcSuccess()
            } else {
              this.baritone.logDebug('Warning: discarding orphan next segment with incorrect start')
            }
          } else if (resultType !== PathCalculationResultType.CANCELLATION) {
            const reason = failureReason ?? 'exhausted'
            this.recordCalcFailure(reason, failureError)
            if (reason !== 'timeout') {
              this.queuePathEvent(PathEvent.NEXT_CALC_FAILED)
            }
          }
        } else {
          // no point in throwing an exception here, and it gets it stuck with inProgress being not null
          this.baritone.logDirect('Warning: PathingBehavior illegal state! Discarding invalid path!')
        }
      }
      if (talkAboutIt && this.current !== null) {
        const dest = this.current.getPath().getDest()
        if (goalIsInGoal(goal, dest.x, dest.y, dest.z, context.world)) {
          this.baritone.logDebug(
            'Finished finding a path from ' + start.toString() + ' to ' + goal.toString() + '. ' +
            this.current.getPath().getNumNodesConsidered() + ' nodes considered'
          )
        } else {
          this.baritone.logDebug(
            'Found path segment from ' + start.toString() + ' towards ' + goal.toString() + '. ' +
            this.current.getPath().getNumNodesConsidered() + ' nodes considered'
          )
        }
      }
      this.inProgress = null
    })
  }
}
