// Shared fixtures for path worker tests: a small flat world built from chunk messages,
// a minimal CalculationContextSnapshot and search request construction.

import { BlockState } from '../../src/utils/BlockState'
import { Settings } from '../../src/api/Settings'
import { snapshotSettings } from '../../src/worker/settingsSnapshot'
import { WorldMirror } from '../../src/worker/worldMirror'
import { MirrorCachedWorld } from '../../src/worker/mirrorCachedWorld'
import type { PathWorkerState } from '../../src/worker/pathWorker'
import type { Goal } from '../../src/api/pathing/goals/Goal'
import type { DimensionInfo } from '../../src/cache/DimensionInfo'
import type {
  AvoidanceSnapshot,
  CalculationContextSnapshot,
  ChunkLoadMessage,
  SearchRequestMessage,
  WorkerPlayerSnapshot
} from '../../src/worker/protocol'

export const FLAT_MIN_Y = 0
export const FLAT_HEIGHT = 128
export const FLOOR_Y = 63
export const FLAT_DIMENSION: DimensionInfo = { name: 'overworld', logicalHeight: 128, minY: 0 }

export const STONE_ID = BlockState.fromName('stone').stateId
export const AIR_ID = BlockState.fromName('air').stateId

export function makeChunkLoad (
  chunkX: number,
  chunkZ: number,
  fill: (x: number, y: number, z: number) => number | null = () => null
): ChunkLoadMessage {
  const states = new Uint16Array(256 * FLAT_HEIGHT)
  for (let ly = 0; ly < FLAT_HEIGHT; ly++) {
    for (let lz = 0; lz < 16; lz++) {
      for (let lx = 0; lx < 16; lx++) {
        const stateId = fill(chunkX * 16 + lx, ly + FLAT_MIN_Y, chunkZ * 16 + lz)
        if (stateId !== null) {
          states[(ly * 256) + (lz * 16) + lx] = stateId
        }
      }
    }
  }
  return {
    type: 'chunkLoad',
    chunkX,
    chunkZ,
    minY: FLAT_MIN_Y,
    height: FLAT_HEIGHT,
    states
  }
}

export function flatFloor (x: number, y: number, z: number): number | null {
  return y === FLOOR_Y ? STONE_ID : null
}

export function loadFlatChunks (
  state: PathWorkerState,
  chunks: readonly [number, number][],
  fill: (x: number, y: number, z: number) => number | null = flatFloor
): void {
  for (const [chunkX, chunkZ] of chunks) {
    state.mirror.applyChunkLoad(makeChunkLoad(chunkX, chunkZ, fill))
  }
}

export function makeWorkerState (
  chunks: readonly [number, number][],
  fill: (x: number, y: number, z: number) => number | null = flatFloor,
  postMessage?: PathWorkerState['postMessage']
): PathWorkerState {
  const state: PathWorkerState = {
    mirror: new WorldMirror(FLAT_MIN_Y, FLAT_HEIGHT),
    cachedWorld: new MirrorCachedWorld(FLAT_DIMENSION),
    settings: new Settings(),
    ...(postMessage === undefined ? {} : { postMessage })
  }
  loadFlatChunks(state, chunks, fill)
  return state
}

export function emptyItemSnapshot (): { type: number; name: string; count: number } {
  return { type: 0, name: 'air', count: 0 }
}

export function emptyPlayerSnapshot (): WorkerPlayerSnapshot {
  return {
    effects: [],
    attributes: {},
    inventory: {
      items: Array.from({ length: 36 }, emptyItemSnapshot),
      selected: 0,
      offhand: []
    },
    creative: false,
    foodLevel: 20,
    equipment: {}
  }
}

export function makeContextSnapshot (
  settings: Settings = new Settings(),
  player: WorkerPlayerSnapshot = emptyPlayerSnapshot()
): CalculationContextSnapshot {
  return {
    settings: snapshotSettings(settings),
    player,
    worldBorder: { minX: -1000, maxX: 1000, minZ: -1000, maxZ: 1000 },
    minY: FLAT_MIN_Y,
    maxY: FLAT_MIN_Y + FLAT_HEIGHT - 1,
    dimensionName: 'overworld'
  }
}

export interface SearchMessageOptions {
  context?: CalculationContextSnapshot
  avoidance?: AvoidanceSnapshot
  previousPath?: [number, number, number][] | null
  primaryTimeoutMS?: number
  failureTimeoutMS?: number
  cancelBuffer?: SharedArrayBuffer
}

export function makeSearchMessage (
  id: number,
  start: [number, number, number],
  goal: Goal,
  options: SearchMessageOptions = {}
): SearchRequestMessage {
  return {
    type: 'search',
    id,
    start,
    goal: goal.toJSON(),
    context: options.context ?? makeContextSnapshot(),
    previousPath: options.previousPath ?? null,
    primaryTimeoutMS: options.primaryTimeoutMS ?? 5000,
    failureTimeoutMS: options.failureTimeoutMS ?? 5000,
    dimension: FLAT_DIMENSION,
    ...(options.avoidance === undefined ? {} : { avoidance: options.avoidance }),
    ...(options.cancelBuffer === undefined ? {} : { cancelBuffer: options.cancelBuffer })
  }
}
