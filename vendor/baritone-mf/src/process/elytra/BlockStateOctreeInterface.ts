// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/BlockStateOctreeInterface.java

import type { Chunk } from './pathfinder/Chunk'
import type { NetherPathfinder } from './pathfinder/NetherPathfinder'
import type { NetherPathfinderContext } from './NetherPathfinderContext'

/**
 * @author Brady
 */
export class BlockStateOctreeInterface {
  private readonly context: NetherPathfinderContext
  private readonly pathfinder: NetherPathfinder
  private readonly minY: number

  // The chunk the last lookup fell in, so that a run of lookups inside one chunk costs one table lookup.
  private chunk: Chunk | null = null
  private prevChunkX: number | null = null
  private prevChunkZ: number | null = null

  constructor (context: NetherPathfinderContext) {
    this.context = context
    this.pathfinder = context.context
    this.minY = context.minY
  }

  /**
   * The caller must hold the context read lock and have exclusive access
   * to this BlockStateOctreeInterface. Has an internal cache which
   * may go stale when releasing the read lock.
   */
  get0 (x: number, y: number, z: number): boolean {
    const adjustedY = y - this.minY
    if (adjustedY < 0 || adjustedY > 383) {
      return false
    }
    const chunkX = x >> 4
    const chunkZ = z >> 4
    if (this.chunk === null || chunkX !== this.prevChunkX || chunkZ !== this.prevChunkZ) {
      this.prevChunkX = chunkX
      this.prevChunkZ = chunkZ
      this.chunk = this.pathfinder.getChunkOrDefault(chunkX, chunkZ, true)
    }
    return this.chunk!.isSolid(x & 0xF, adjustedY, z & 0xF)
  }
}
