// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/IStaticSchematic.java

import type { BlockState } from '../../utils/BlockState'
import type { ISchematic } from './ISchematic'

/**
 * A static schematic is capable of providing the desired state at a given position without
 * additional context. Schematics of this type are expected to have non-varying contents.
 */
export interface IStaticSchematic extends ISchematic {
  /**
   * Gets the BlockState for a given position in this schematic. It should be guaranteed
   * that the return value of this method will not change given that the parameters are the same.
   */
  getDirect (x: number, y: number, z: number): BlockState

  /**
   * Returns a BlockState array of size heightY() which contains all desired block states in the
   * specified vertical column. The index of BlockStates in the array are equivalent to their Y
   * position in the schematic.
   */
  getColumn (x: number, z: number): BlockState[]
}
