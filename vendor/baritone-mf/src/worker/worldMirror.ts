// Loaded-chunk mirror owned by the path path worker. Keeps a copy of the chunks the
// main thread has loaded, so A* can read the same world view the main thread sees.

import { BlockState } from '../utils/BlockState'
import type { ChunkSnapshot, LoadedChunkSource } from '../utils/WorldView'
import type { BlockUpdateMessage, ChunkLoadMessage, ChunkUnloadMessage } from './protocol'

function chunkKey (chunkX: number, chunkZ: number): string {
  return `${chunkX},${chunkZ}`
}

export class WorldMirror implements LoadedChunkSource {
  readonly minY: number
  readonly height: number
  private readonly chunks = new Map<string, ChunkLoadMessage>()
  private revisionValue = 0

  constructor (minY: number, height: number) {
    this.minY = minY
    this.height = height
  }

  /** Monotonic revision of the mirrored loaded-chunk block states (BreakGuardWorld.revision). */
  get revision (): number {
    return this.revisionValue
  }

  get loadedChunkCount (): number {
    return this.chunks.size
  }

  applyChunkLoad (message: ChunkLoadMessage): void {
    this.chunks.set(chunkKey(message.chunkX, message.chunkZ), message)
    this.revisionValue++
  }

  applyChunkUnload (message: ChunkUnloadMessage): void {
    this.chunks.delete(chunkKey(message.chunkX, message.chunkZ))
    this.revisionValue++
  }

  applyBlockUpdate (message: BlockUpdateMessage): void {
    this.revisionValue++
    const chunk = this.chunks.get(chunkKey(message.x >> 4, message.z >> 4))
    if (chunk === undefined) {
      return
    }
    const ly = message.y - chunk.minY
    if (ly < 0 || ly >= chunk.height) {
      return
    }
    const index = (ly * 256) + ((message.z & 15) * 16) + (message.x & 15)
    chunk.states[index] = message.stateId
  }

  hasChunk (chunkX: number, chunkZ: number): boolean {
    return this.chunks.has(chunkKey(chunkX, chunkZ))
  }

  /** Loaded chunk snapshot for the scanners, or null when unloaded. */
  getChunk (chunkX: number, chunkZ: number): ChunkSnapshot | null {
    const chunk = this.chunks.get(chunkKey(chunkX, chunkZ))
    if (chunk === undefined) {
      return null
    }
    return { chunkX: chunk.chunkX, chunkZ: chunk.chunkZ, minY: chunk.minY, height: chunk.height, states: chunk.states }
  }

  getState (x: number, y: number, z: number): BlockState | null {
    const chunk = this.chunks.get(chunkKey(x >> 4, z >> 4))
    if (chunk === undefined) {
      return null
    }
    const ly = y - chunk.minY
    if (ly < 0 || ly >= chunk.height) {
      return null
    }
    const index = (ly * 256) + ((z & 15) * 16) + (x & 15)
    const stateId = chunk.states[index]
    if (stateId === undefined) {
      return null
    }
    return BlockState.fromStateId(stateId)
  }
}
