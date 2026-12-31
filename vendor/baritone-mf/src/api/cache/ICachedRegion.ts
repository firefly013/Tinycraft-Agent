// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/cache/ICachedRegion.java

import type { IBlockTypeAccess } from './IBlockTypeAccess'

export interface ICachedRegion extends IBlockTypeAccess {
  /** Block coordinates are on a 0..511 scale (regions are 512x512 blocks). */
  isCached(blockX: number, blockZ: number): boolean
  getX(): number
  getZ(): number
}
