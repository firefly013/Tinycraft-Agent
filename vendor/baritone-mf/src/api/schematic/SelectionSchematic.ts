// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/schematic/SelectionSchematic.java

import type { ISelection } from '../selection/ISelection'
import { Direction } from '../utils/Direction'
import type { Vec3i } from '../Settings'
import type { BlockState } from '../../utils/BlockState'
import type { ISchematic } from './ISchematic'
import { MaskSchematic } from './MaskSchematic'

export class SelectionSchematic extends MaskSchematic {
  private readonly selections: ISelection[]

  constructor (schematic: ISchematic, origin: Vec3i, selections: readonly ISelection[]) {
    super(schematic)
    this.selections = selections.map(selection =>
      selection
        .shift(Direction.WEST, origin.getX())
        .shift(Direction.DOWN, origin.getY())
        .shift(Direction.NORTH, origin.getZ())
    )
  }

  protected override partOfMask (x: number, y: number, z: number, _currentState: BlockState | null): boolean {
    for (const selection of this.selections) {
      const min = selection.min()
      const max = selection.max()
      if (x >= min.x && y >= min.y && z >= min.z &&
        x <= max.x && y <= max.y && z <= max.z) {
        return true
      }
    }
    return false
  }
}
