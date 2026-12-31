// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/pathing/BetterWorldBorder.java

import type { WorldBorderLike } from '../api/utils/WorldBorderLike'

/**
 * Essentially, a "rule" for the path finder, prevents proposed movements from attempting to venture
 * into the world border, and prevents actual movements from placing blocks in the world border.
 */
export class BetterWorldBorder {
  private readonly minX: number
  private readonly maxX: number
  private readonly minZ: number
  private readonly maxZ: number

  constructor (border: WorldBorderLike) {
    this.minX = border.getMinX()
    this.maxX = border.getMaxX()
    this.minZ = border.getMinZ()
    this.maxZ = border.getMaxZ()
  }

  entirelyContains (x: number, z: number): boolean {
    // the border edges are doubles, so a block that only overlaps the edge of the border,
    // such as the one the edge cuts through when the size is odd, is not entirely inside it
    return x >= this.minX && x + 1 <= this.maxX && z >= this.minZ && z + 1 <= this.maxZ
  }

  canPlaceAt (x: number, z: number): boolean {
    // move it in 1 block on all sides
    // because we can't place a block at the very edge against a block outside the border
    // it won't let us right click it
    return x > this.minX && x + 1 < this.maxX && z > this.minZ && z + 1 < this.maxZ
  }
}
