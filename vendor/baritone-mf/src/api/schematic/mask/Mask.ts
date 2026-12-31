// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/mask/Mask.java

import type { BlockState } from '../../../utils/BlockState'

export interface Mask {
  /**
   * @param x The relative x position of the block
   * @param y The relative y position of the block
   * @param z The relative z position of the block
   * @param currentState The current state of that block in the world, may be null
   * @return Whether the given position is included in this mask
   */
  partOfMask (x: number, y: number, z: number, currentState?: BlockState | null): boolean

  widthX (): number

  heightY (): number

  lengthZ (): number

  not (): Mask

  union (other: Mask): Mask

  intersection (other: Mask): Mask

  xor (other: Mask): Mask
}
