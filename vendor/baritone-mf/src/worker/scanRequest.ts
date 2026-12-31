// Builds a worker world-scan request from main-thread process state.

import { buildCalculationContextSnapshot } from './contextSnapshot'
import { serializeScanFilter } from './scanFilter'
import { VANILLA_DEFAULT_WORLD_BORDER } from '../utils/BlockStateInterface'
import type { IBaritone } from '../api/IBaritone'
import type { CalculationContext } from '../pathing/movement/CalculationContext'
import type { BlockOptionalMetaLookup } from '../api/utils/BlockOptionalMetaLookup'
import type { BlockPos } from '../api/utils/BlockPos'
import type { ScanFilterEntry, WorldBorderSnapshot } from './protocol'
import type { PathScanOutcome, PathScanRequest, ScanPositionLike } from './pathWorkerClient'

function toPosition (pos: BlockPos): ScanPositionLike {
  return { x: pos.x, y: pos.y, z: pos.z }
}

export function scanWorldBorderSnapshot (baritone: IBaritone): WorldBorderSnapshot {
  const border = baritone.getPlayerContext().world().getWorldBorder?.() ?? VANILLA_DEFAULT_WORLD_BORDER
  return {
    minX: border.getMinX(),
    maxX: border.getMaxX(),
    minZ: border.getMinZ(),
    maxZ: border.getMaxZ()
  }
}

/** Minimal async scan surface exposed by the path worker client (or a fake in tests). */
export interface ScanWorkerLike {
  scan(request: PathScanRequest): Promise<PathScanOutcome>
}

export function resolveScanWorker (baritone: IBaritone): ScanWorkerLike | null {
  const host = baritone as unknown as { pathWorker?: { scan?: ScanWorkerLike['scan'] } | null }
  const worker = host.pathWorker
  if (worker === undefined || worker === null || typeof worker.scan !== 'function') {
    return null
  }
  return worker as ScanWorkerLike
}

export interface BuildWorldScanRequestParams {
  filter: BlockOptionalMetaLookup
  max: number
  alreadyKnown: readonly BlockPos[]
  blacklist: readonly BlockPos[]
  dropped: readonly BlockPos[]
  /** Optional constant breakCostMultiplierAt override (GetToBlockCalculationContext = 1). */
  breakCostMultiplier?: number
}

export function buildWorldScanRequest (
  baritone: IBaritone,
  context: CalculationContext,
  params: BuildWorldScanRequestParams
): PathScanRequest {
  const filter: ScanFilterEntry[] = serializeScanFilter(params.filter)
  const snapshot = buildCalculationContextSnapshot(baritone, scanWorldBorderSnapshot(baritone), context)
  const cachedWorld = baritone.getPlayerContext().worldData().getCachedWorld() as unknown as {
    getDirectory?: () => string
  }
  const cacheDirectory = typeof cachedWorld.getDirectory === 'function'
    ? cachedWorld.getDirectory()
    : undefined
  return {
    filter,
    max: params.max,
    alreadyKnown: params.alreadyKnown.map(toPosition),
    blacklist: params.blacklist.map(toPosition),
    dropped: params.dropped.map(toPosition),
    context: snapshot,
    ...(cacheDirectory === undefined ? {} : { cacheDirectory }),
    ...(params.breakCostMultiplier === undefined
      ? {}
      : { breakCostMultiplier: params.breakCostMultiplier })
  }
}
