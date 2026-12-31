// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/WallsSchematic.java

import type { BlockState } from '../../utils/BlockState'
import type { ISchematic } from './ISchematic'
import { MaskSchematic } from './MaskSchematic'

export class WallsSchematic extends MaskSchematic {
  constructor (schematic: ISchematic) {
    super(schematic)
  }

  protected override partOfMask (x: number, _y: number, z: number, _currentState: BlockState | null): boolean {
    return x === 0 || z === 0 || x === this.widthX() - 1 || z === this.lengthZ() - 1
  }
}
