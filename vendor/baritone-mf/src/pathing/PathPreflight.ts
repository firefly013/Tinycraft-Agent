// Read-only route preflight: computes a path from the player's current position using the
// existing path worker/A* world-mirror snapshot semantics, without installing a goal, changing
// processes, touching inputs, or disturbing the live search/path.

import { Settings } from '../api/Settings'
import { BetterBlockPos } from '../api/utils/BetterBlockPos'
import { GoalXZ } from '../api/pathing/goals/GoalXZ'
import { VANILLA_DEFAULT_WORLD_BORDER } from '../utils/BlockStateInterface'
import { applySettingsSnapshot, snapshotSettings } from '../worker/settingsSnapshot'
import { buildAvoidanceSnapshot, buildCalculationContextSnapshot } from '../worker/contextSnapshot'
import type { IBaritone } from '../api/IBaritone'
import type { Goal } from '../api/pathing/goals/Goal'
import type { IGoalRenderPos } from '../api/utils/interfaces/IGoalRenderPos'
import type {
  PathPreflightOutcome,
  PathSearchRequest,
  PreflightWorkerLike
} from '../worker/pathWorkerClient'
import type { CalculationContextSnapshot, SettingsSnapshot, WorldBorderSnapshot } from '../worker/protocol'

export type PreflightPathResult = PathPreflightOutcome

export interface PreflightPathOptions {
  /**
   * Explicit settings snapshot or Settings instance for this preflight (defaults to the current
   * baritone settings snapshot). Does not mutate the live Settings.
   */
  settings?: Settings | SettingsSnapshot
  /** Cancels the preflight; resolves with status 'canceled'. */
  signal?: AbortSignal
  /** Defaults to settings.primaryTimeoutMS. */
  primaryTimeoutMS?: number
  /** Defaults to settings.failureTimeoutMS. */
  failureTimeoutMS?: number
  /** Defaults to PathingBehavior.pathStart() (feet / supporting block). */
  start?: { x: number; y: number; z: number }
  /** Optional previous path for favoring; read-only, does not modify any live path. */
  previousPath?: ReadonlyArray<{ x: number; y: number; z: number }> | null
}

function isGoalRenderPos (goal: Goal): goal is Goal & IGoalRenderPos {
  return typeof (goal as Partial<IGoalRenderPos>).getGoalPos === 'function'
}

function errorOutcome (error: string): PathPreflightOutcome {
  return {
    status: 'error',
    positions: null,
    steps: null,
    numNodesConsidered: 0,
    reachedGoal: false,
    error
  }
}

function resolveSettings (
  baritone: IBaritone,
  input: Settings | SettingsSnapshot | undefined
): { settings: Settings, snapshot: SettingsSnapshot } {
  if (input === undefined) {
    const current = baritone.settings()
    return { settings: current, snapshot: snapshotSettings(current) }
  }
  if (input instanceof Settings) {
    return { settings: input, snapshot: snapshotSettings(input) }
  }
  const settings = new Settings()
  applySettingsSnapshot(settings, input)
  return { settings, snapshot: snapshotSettings(settings) }
}

function borderSnapshot (baritone: IBaritone): WorldBorderSnapshot {
  const border = baritone.getPlayerContext().world().getWorldBorder?.() ?? VANILLA_DEFAULT_WORLD_BORDER
  return {
    minX: border.getMinX(),
    maxX: border.getMaxX(),
    minZ: border.getMinZ(),
    maxZ: border.getMaxZ()
  }
}

function resolvePreflightWorker (baritone: IBaritone): PreflightWorkerLike | null {
  const host = baritone as unknown as { pathWorker?: Partial<PreflightWorkerLike> | null }
  const worker = host.pathWorker
  if (worker === undefined || worker === null || typeof worker.preflight !== 'function') {
    return null
  }
  return worker as PreflightWorkerLike
}

export async function preflightPath (
  baritone: IBaritone,
  goal: Goal,
  options: PreflightPathOptions = {}
): Promise<PathPreflightOutcome> {
  const worker = resolvePreflightWorker(baritone)
  if (worker === null) {
    return errorOutcome('No path worker available (world not initialized yet)')
  }
  if (options.signal?.aborted === true) {
    return {
      status: 'canceled',
      positions: null,
      steps: null,
      numNodesConsidered: 0,
      reachedGoal: false
    }
  }

  const { settings, snapshot: settingsSnapshot } = resolveSettings(baritone, options.settings)
  const ctx = baritone.getPlayerContext()
  const world = ctx.world()
  // buildCalculationContextSnapshot reads the live world/player/dimension; its settings snapshot
  // is replaced by the resolved (possibly explicit) preflight settings below.
  let snapshot: CalculationContextSnapshot
  try {
    snapshot = buildCalculationContextSnapshot(baritone, borderSnapshot(baritone))
  } catch (error) {
    return errorOutcome(error instanceof Error ? error.message : String(error))
  }
  snapshot.settings = settingsSnapshot

  let transformed = goal
  if (settings.simplifyUnloadedYCoord.value && isGoalRenderPos(goal)) {
    const pos = goal.getGoalPos()
    if (!world.hasChunk(pos.x >> 4, pos.z >> 4)) {
      transformed = new GoalXZ(pos.x, pos.z)
    }
  }

  const pathStart = baritone.getPathingBehavior().pathStart()
  const start = options.start === undefined
    ? new BetterBlockPos(pathStart)
    : new BetterBlockPos(options.start.x, options.start.y, options.start.z)
  const feet = ctx.playerFeet()
  let realStart = new BetterBlockPos(start)
  const sub = feet.subtract(realStart)
  if (feet.getY() === realStart.getY() && Math.abs(sub.getX()) <= 1 && Math.abs(sub.getZ()) <= 1) {
    realStart = feet
  }

  const previousPath = options.previousPath === undefined || options.previousPath === null
    ? null
    : options.previousPath.map(p => ({ x: p.x, y: p.y, z: p.z }))
  const avoidance = buildAvoidanceSnapshot(baritone, settings)
  const request: PathSearchRequest = {
    start: { x: start.x, y: start.y, z: start.z },
    realStart: { x: realStart.x, y: realStart.y, z: realStart.z },
    goal: transformed,
    context: snapshot,
    previousPath,
    primaryTimeoutMS: options.primaryTimeoutMS ?? settings.primaryTimeoutMS.value,
    failureTimeoutMS: options.failureTimeoutMS ?? settings.failureTimeoutMS.value,
    avoidance
  }
  try {
    return await worker.preflight(request, options.signal === undefined ? {} : { signal: options.signal })
  } catch (error) {
    return errorOutcome(error instanceof Error ? error.message : String(error))
  }
}
