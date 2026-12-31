// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/ISchematic.java

import type { DirectionAxis } from '../utils/Direction'
import type { BlockState } from '../../utils/BlockState'

/**
 * Basic representation of a schematic. Provides the dimensions and the desired state for a given position relative to
 * the origin.
 */
export interface ISchematic {
  /**
   * Does the block at this coordinate matter to the schematic?
   */
  inSchematic (x: number, y: number, z: number, currentState: BlockState | null): boolean

  size (axis: DirectionAxis): number

  /**
   * Returns the desired block state at a given (X, Y, Z) position relative to the origin (0, 0, 0).
   */
  desiredState (
    x: number,
    y: number,
    z: number,
    current: BlockState | null,
    approxPlaceable: BlockState[]
  ): BlockState

  /** Resets possible caches to avoid wrong behavior when moving the schematic around. */
  reset (): void

  /** The width (X axis length) of this schematic. */
  widthX (): number

  /** The height (Y axis length) of this schematic. */
  heightY (): number

  /** The length (Z axis length) of this schematic. */
  lengthZ (): number
}
