// Minimal TS replacement for the subset of Minecraft's Level/World used by Baritone.

import type { Vec3 } from 'vec3'
import type { BlockPos } from './BlockPos'
import type { HitResult } from './HitResult'
import type { WorldBorderLike } from './WorldBorderLike'
import type { ChunkSnapshot, LoadedChunkSource } from '../../utils/WorldView'
import type { BlockState } from '../../utils/BlockState'

export interface ClipOptions {
  block: 'outline' | 'collider' | 'none'
  fluid: 'none' | 'source' | 'any'
}

export interface WorldLike extends LoadedChunkSource {
  getBlockState(pos: BlockPos): BlockState
  getMinY(): number
  getMaxY(): number
  getHeight(): number
  /** Upstream Level#getSeaLevel(): actual dimension sea level from the server's level data. */
  getSeaLevel?(): number
  isLoaded(x: number, z: number): boolean
  clip(start: Vec3, end: Vec3, options: ClipOptions): HitResult
  getWorldBorder?(): WorldBorderLike
  /** Upstream Level#dimensionType(); `ultraWarm()` is true in the nether. */
  dimensionType?(): { ultraWarm(): boolean }
  /** Disconnect from the server (used by disconnectOnArrival). */
  disconnect?(): void
  /** Loaded chunk column snapshot (upstream Level#getChunk(ChunkPos)); null when not loaded. */
  getChunk?(chunkX: number, chunkZ: number): ChunkSnapshot | null
}
