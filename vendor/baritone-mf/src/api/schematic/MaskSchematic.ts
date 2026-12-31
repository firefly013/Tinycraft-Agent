// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/MaskSchematic.java

import type { BlockState } from '../../utils/BlockState'
import { AbstractSchematic } from './AbstractSchematic'
import type { ISchematic } from './ISchematic'
import type { Mask } from './mask/Mask'

export abstract class MaskSchematic extends AbstractSchematic {
  private readonly schematic: ISchematic

  constructor (schematic: ISchematic) {
    super(schematic.widthX(), schematic.heightY(), schematic.lengthZ())
    this.schematic = schematic
  }

  protected abstract partOfMask (x: number, y: number, z: number, currentState: BlockState | null): boolean

  override inSchematic (x: number, y: number, z: number, currentState: BlockState | null): boolean {
    return this.schematic.inSchematic(x, y, z, currentState) && this.partOfMask(x, y, z, currentState)
  }

  override desiredState (
    x: number,
    y: number,
    z: number,
    current: BlockState | null,
    approxPlaceable: BlockState[]
  ): BlockState {
    return this.schematic.desiredState(x, y, z, current, approxPlaceable)
  }

  static create (schematic: ISchematic, fn: Mask): MaskSchematic {
    return new (class extends MaskSchematic {
      protected override partOfMask (x: number, y: number, z: number, currentState: BlockState | null): boolean {
        return fn.partOfMask(x, y, z, currentState)
      }
    })(schematic)
  }
}
