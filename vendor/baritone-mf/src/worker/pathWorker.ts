// Path worker: runs A* on the worker thread against a mirror of the main thread's world.
//
// Snapshot semantics: the worker handles messages serially. World messages (chunkLoad,
// chunkUnload, blockUpdate, cacheChunk) that arrive during a synchronous search are queued
// by the Node event loop and applied only after the search returns, so the next search sees
// them. A running search is interrupted through the shared cancelBuffer flag, not messages.
//
// The same worker module also serves as the dedicated scan worker (a second Worker thread
// created by PathWorkerClient): it handles world-scan requests through handleScanRequest so
// scans can never be blocked behind a long synchronous A* search.

import { parentPort, workerData } from 'node:worker_threads'
import { CachedRegion } from '../cache/CachedRegion'
import { Settings } from '../api/Settings'
import { goalFromJSON, setGoalSettings } from '../api/pathing/goals'
import { AStarPathFinder } from '../pathing/calc/AStarPathFinder'
import { CalculationContext } from '../pathing/movement/CalculationContext'
import { Moves } from '../pathing/movement/Moves'
import { MovementDownward } from '../pathing/movement/movements/MovementDownward'
import { MovementPillar } from '../pathing/movement/movements/MovementPillar'
import { MovementTraverse } from '../pathing/movement/movements/MovementTraverse'
import { MovementAscend } from '../pathing/movement/movements/MovementAscend'
import { MovementDescend } from '../pathing/movement/movements/MovementDescend'
import { MovementFall } from '../pathing/movement/movements/MovementFall'
import { MovementDiagonal } from '../pathing/movement/movements/MovementDiagonal'
import { MovementParkour } from '../pathing/movement/movements/MovementParkour'
import { PathCalculationResultType, type PathCalculationResult } from '../api/utils/PathCalculationResult'
import { BetterBlockPos } from '../api/utils/BetterBlockPos'
import { IPath } from '../api/pathing/calc/IPath'
import { WorldMirror } from './worldMirror'
import { createCalculationContext, type PathWorkerState } from './workerContext'
import { handleScanRequest } from './worldScan'
export { createCalculationContext } from './workerContext'
export type { PathWorkerState } from './workerContext'
import { MirrorCachedWorld } from './mirrorCachedWorld'
import { applySettingsSnapshot } from './settingsSnapshot'
import { Favoring } from '../utils/pathing/Favoring'
import type { Goal } from '../api/pathing/goals/Goal'
import type { IMovement } from '../api/pathing/movement/IMovement'
import type {
  BlockCoord,
  MainToWorkerMessage,
  PathStepDescriptor,
  PathStepKind,
  PathWorkerInitData,
  SearchRequestMessage,
  SearchResultMessage,
  ScanErrorMessage,
  ScanResultMessage
} from './protocol'

const PROGRESS_THROTTLE_MS = 50

/** Minimal IPath over the previous search's positions; Favoring only reads positions(). */
class SnapshotPath extends IPath {
  private readonly path: BetterBlockPos[]
  private readonly goal: Goal

  constructor (path: BetterBlockPos[], goal: Goal) {
    super()
    this.path = path
    this.goal = goal
  }

  movements (): IMovement[] {
    throw new Error('SnapshotPath has no movements')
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

function toBlockCoord (pos: { x: number; y: number; z: number }): BlockCoord {
  return [pos.x, pos.y, pos.z]
}

function movementStepKind (movement: IMovement): PathStepKind {
  if (movement instanceof MovementDownward) return 'DOWNWARD'
  if (movement instanceof MovementPillar) return 'PILLAR'
  if (movement instanceof MovementTraverse) return 'TRAVERSE'
  if (movement instanceof MovementAscend) return 'ASCEND'
  if (movement instanceof MovementDescend) return 'DESCEND'
  if (movement instanceof MovementFall) return 'FALL'
  if (movement instanceof MovementDiagonal) return 'DIAGONAL'
  if (movement instanceof MovementParkour) return 'PARKOUR'
  throw new Error(`Unsupported movement class ${(movement as object).constructor?.name ?? 'unknown'}`)
}

function describePathSteps (movements: readonly IMovement[], context: CalculationContext): PathStepDescriptor[] {
  return movements.map(movement => {
    const src = movement.getSrc()
    const dest = movement.getDest()
    let moveName = (movement as { movesName?: string | null }).movesName ?? null
    if (moveName === null) {
      for (const moves of Moves.values()) {
        if (moves.apply0(context, src).getDest().equals(dest)) {
          moveName = moves.name
          break
        }
      }
    }
    if (moveName === null) {
      throw new Error(`No Moves entry reproduces ${src.toString()} -> ${dest.toString()}`)
    }
    return {
      move: moveName,
      kind: movementStepKind(movement),
      src: toBlockCoord(src),
      dest: toBlockCoord(dest),
      cost: movement.getCost(),
      calculatedWhileLoaded: movement.calculatedWhileLoaded()
    }
  })
}

function exceptionResult (id: number, error: string, numNodesConsidered: number): SearchResultMessage {
  return {
    type: 'result',
    id,
    status: 'exception',
    positions: null,
    steps: null,
    numNodesConsidered,
    error
  }
}

function buildResult (
  id: number,
  result: PathCalculationResult,
  finder: AStarPathFinder,
  context: CalculationContext
): SearchResultMessage {
  const numNodesConsidered = finder.numNodesConsidered
  switch (result.getType()) {
    case PathCalculationResultType.SUCCESS_TO_GOAL:
    case PathCalculationResultType.SUCCESS_SEGMENT: {
      const path = result.getPath()
      if (path === null) {
        return exceptionResult(id, 'PathCalculationResult reported success without a path', numNodesConsidered)
      }
      const positions = path.positions().map(toBlockCoord)
      const steps = describePathSteps(path.movements(), context)
      return {
        type: 'result',
        id,
        status: 'success',
        positions,
        steps,
        numNodesConsidered,
        reachedGoal: result.getType() === PathCalculationResultType.SUCCESS_TO_GOAL
      }
    }
    case PathCalculationResultType.CANCELLATION:
      return { type: 'result', id, status: 'cancelled', positions: null, steps: null, numNodesConsidered }
    case PathCalculationResultType.EXCEPTION:
      return exceptionResult(
        id,
        finder.getLastError() ?? 'Path calculation failed with an exception',
        numNodesConsidered
      )
    case PathCalculationResultType.FAILURE:
    default:
      return {
        type: 'result',
        id,
        status: 'failure',
        positions: null,
        steps: null,
        numNodesConsidered,
        failureReason: result.getFailureReason() ?? 'exhausted'
      }
  }
}

export function handleSearchRequest (message: SearchRequestMessage, state: PathWorkerState): SearchResultMessage {
  try {
    applySettingsSnapshot(state.settings, message.context.settings)
    setGoalSettings(state.settings)
    const goal = goalFromJSON(message.goal)
    const { context, playerContext } = createCalculationContext(message, state)

    const [startX, startY, startZ] = message.start
    const start = new BetterBlockPos(startX, startY, startZ)
    const realStart = message.realStart === undefined
      ? start
      : new BetterBlockPos(message.realStart[0], message.realStart[1], message.realStart[2])
    const previousPath = message.previousPath === null
      ? null
      : new SnapshotPath(
          message.previousPath.map(([x, y, z]) => new BetterBlockPos(x, y, z)),
          goal
        )
    const favoring = new Favoring(playerContext, previousPath, context, state.settings)
    const finder = new AStarPathFinder(realStart, startX, startY, startZ, goal, favoring, context)
    if (message.cancelBuffer !== undefined) {
      finder.cancelFlag = new Int32Array(message.cancelBuffer)
    }

    let lastProgressAt = 0
    finder.progressCallback = () => {
      const post = state.postMessage
      if (post === undefined) return
      const now = Date.now()
      if (now - lastProgressAt < PROGRESS_THROTTLE_MS) return
      const best = finder.bestPathSoFar()
      if (best === null) return
      lastProgressAt = now
      post({
        type: 'progress',
        id: message.id,
        positions: best.positions().map(toBlockCoord),
        steps: []
      })
    }

    const result = finder.calculate(message.primaryTimeoutMS, message.failureTimeoutMS)
    return buildResult(message.id, result, finder, context)
  } catch (err) {
    return exceptionResult(message.id, err instanceof Error ? err.message : String(err), 0)
  }
}

export function handleWorkerMessage (
  message: MainToWorkerMessage,
  state: PathWorkerState
): SearchResultMessage | ScanResultMessage | ScanErrorMessage | null {
  switch (message.type) {
    case 'chunkLoad':
      state.mirror.applyChunkLoad(message)
      return null
    case 'chunkUnload':
      state.mirror.applyChunkUnload(message)
      return null
    case 'blockUpdate':
      state.mirror.applyBlockUpdate(message)
      return null
    case 'cacheChunk':
      state.cachedWorld.putChunk(message)
      return null
    case 'cacheChunkEvict':
      state.cachedWorld.evictChunk(message.chunkX, message.chunkZ)
      return null
    case 'cacheRegionEvict':
      state.cachedWorld.evictRegion(message.regionX, message.regionZ)
      return null
    case 'cacheRegionLoad': {
      if (state.cachedWorld.getRegion(message.regionX, message.regionZ) !== null) {
        return null
      }
      const region = new CachedRegion(
        message.regionX,
        message.regionZ,
        state.cachedWorld.getDimension(),
        state.settings
      )
      region.load(message.cacheDirectory)
      for (const chunk of region.allChunks()) {
        state.cachedWorld.putCachedChunk(chunk)
      }
      return null
    }
    case 'search':
      return handleSearchRequest(message, state)
    case 'scan':
      return handleScanRequest(message, state)
    case 'cancel':
      // A synchronous search cannot yield to process this message; the shared cancelBuffer
      // is the mechanism that interrupts a running search. Accept and ignore it here.
      return null
  }
}

const port = parentPort
if (port !== null) {
  const init = workerData as PathWorkerInitData
  const pending: MainToWorkerMessage[] = []
  let handler: ((message: MainToWorkerMessage) => void) | null = null
  port.on('message', (raw: unknown) => {
    const message = raw as MainToWorkerMessage
    if (handler === null) {
      pending.push(message)
    } else {
      handler(message)
    }
  })
  void (async () => {
    if (init.workerSetupModule !== undefined) {
      await import(init.workerSetupModule)
    }
    const state: PathWorkerState = {
      mirror: new WorldMirror(init.minY, init.height),
      cachedWorld: new MirrorCachedWorld(init.dimension),
      settings: new Settings(),
      postMessage: message => port.postMessage(message)
    }
    // Signal successful initialization before any queued request results so the main thread can
    // distinguish a healthy worker from a fatal startup failure (bad setup module / early crash).
    port.postMessage({ type: 'ready' })
    handler = message => {
      const result = handleWorkerMessage(message, state)
      if (result !== null) {
        port.postMessage(result)
      }
    }
    for (const message of pending.splice(0)) {
      handler(message)
    }
  })().catch(error => {
    // Surface setup failures (e.g. workerSetupModule import) as an uncaught worker error.
    setTimeout(() => { throw error }, 0)
  })
}
