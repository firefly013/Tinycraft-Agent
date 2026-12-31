// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/ShellSchematic.java

import type { BlockState } from '../../utils/BlockState'
import type { ISchematic } from './ISchematic'
import { MaskSchematic } from './MaskSchematic'

export class ShellSchematic extends MaskSchematic {
  constructor (schematic: ISchematic) {
    super(schematic)
  }

  protected override partOfMask (x: number, y: number, z: number, _currentState: BlockState | null): boolean {
    return x === 0 || y === 0 || z === 0 ||
      x === this.widthX() - 1 || y === this.heightY() - 1 || z === this.lengthZ() - 1
  }
}
