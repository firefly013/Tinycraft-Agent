// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/FillSchematic.java

import type { BlockState } from '../../utils/BlockState'
import { BlockOptionalMeta } from '../utils/BlockOptionalMeta'
import { AbstractSchematic } from './AbstractSchematic'

export class FillSchematic extends AbstractSchematic {
  private readonly bom: BlockOptionalMeta

  constructor (x: number, y: number, z: number, bom: BlockOptionalMeta)
  constructor (x: number, y: number, z: number, state: BlockState)
  constructor (x: number, y: number, z: number, bomOrState: BlockOptionalMeta | BlockState) {
    super(x, y, z)
    if (bomOrState instanceof BlockOptionalMeta) {
      this.bom = bomOrState
    } else {
      this.bom = new BlockOptionalMeta(bomOrState.getBlock())
    }
  }

  getBom (): BlockOptionalMeta {
    return this.bom
  }

  override desiredState (
    _x: number,
    _y: number,
    _z: number,
    current: BlockState | null,
    approxPlaceable: BlockState[]
  ): BlockState {
    if (current !== null && this.bom.matches(current)) {
      return current
    }
    for (const placeable of approxPlaceable) {
      if (this.bom.matches(placeable)) {
        return placeable
      }
    }
    const any = this.bom.getAnyBlockState()
    if (any === null) {
      throw new Error('IllegalStateException: BlockOptionalMeta matched no block states')
    }
    return any
  }
}
