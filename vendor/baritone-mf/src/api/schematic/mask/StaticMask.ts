// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/mask/StaticMask.java

import type { BlockState } from '../../../utils/BlockState'
import type { Mask } from './Mask'

/**
 * A mask that is context-free. In other words, it doesn't require the current block state to determine if a relative
 * position is a part of the mask.
 */
export interface StaticMask extends Mask {
  /**
   * Determines if a given relative coordinate is included in this mask, without the need for the current block state.
   */
  partOfMask (x: number, y: number, z: number, currentState?: BlockState | null): boolean

  not (): StaticMask

  union (other: StaticMask): StaticMask

  intersection (other: StaticMask): StaticMask

  xor (other: StaticMask): StaticMask

  /** Returns a pre-computed mask using this function, with the specified size parameters. */
  compute (): StaticMask
}
