// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/cache/ICachedWorld.java

import type { BlockPos } from '../utils/BlockPos'
import type { ICachedRegion } from './ICachedRegion'
import type { ChunkSnapshot } from '../../utils/WorldView'

export interface ICachedWorld {
  getRegion(regionX: number, regionZ: number): ICachedRegion | null
  /** Queue a chunk snapshot for 2-bit packing and storage in this cached world. */
  queueForPacking(chunk: ChunkSnapshot): void
  isCached(blockX: number, blockZ: number): boolean
  getLocationsOf(block: string, maximum: number, centerX: number, centerZ: number, maxRegionDistanceSq: number): BlockPos[]
  reloadAllFromDisk(): void
  save(): void
}
