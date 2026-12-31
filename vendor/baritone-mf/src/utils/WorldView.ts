// Shared world-view contracts for the main thread and the path worker.

import { BlockState } from './BlockState'

export interface ChunkSnapshot {
  chunkX: number
  chunkZ: number
  minY: number
  height: number
  /** index = ((y - minY) * 256) + (z * 16) + x, local x,z in [0,15] */
  states: Uint16Array
}

export interface LoadedChunkSource {
  readonly minY: number
  readonly height: number
  /**
   * Optional monotonic revision of the block contents visible through this source (incremented
   * on chunk load/unload and block updates). Used as BreakGuardWorld.revision when present.
   */
  readonly revision?: number
  /** Block state at world coordinates, or null when the chunk is not loaded / out of range. */
  getState(x: number, y: number, z: number): BlockState | null
  hasChunk(chunkX: number, chunkZ: number): boolean
}

export function stateIndex (minY: number, x: number, y: number, z: number): number {
  return ((y - minY) * 256) + ((z & 15) * 16) + (x & 15)
}

export function snapshotState (snapshot: ChunkSnapshot, x: number, y: number, z: number): BlockState | null {
  const ly = y - snapshot.minY
  if (ly < 0 || ly >= snapshot.height) return null
  const idx = (ly * 256) + ((z & 15) * 16) + (x & 15)
  const stateId = snapshot.states[idx]
  if (stateId === undefined) return null
  return BlockState.fromStateId(stateId)
}
