// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/AbstractSchematic.java

import { DirectionAxis } from '../utils/Direction'
import type { BlockState } from '../../utils/BlockState'
import type { ISchematic } from './ISchematic'

export abstract class AbstractSchematic implements ISchematic {
  protected x: number
  protected y: number
  protected z: number

  constructor ()
  constructor (x: number, y: number, z: number)
  constructor (x = 0, y = 0, z = 0) {
    this.x = x
    this.y = y
    this.z = z
  }

  inSchematic (x: number, y: number, z: number, _currentState: BlockState | null): boolean {
    return x >= 0 && x < this.widthX() && y >= 0 && y < this.heightY() && z >= 0 && z < this.lengthZ()
  }

  size (axis: DirectionAxis): number {
    if (axis === DirectionAxis.X) return this.widthX()
    if (axis === DirectionAxis.Y) return this.heightY()
    if (axis === DirectionAxis.Z) return this.lengthZ()
    throw new Error(`UnsupportedOperationException: ${String(axis)}`)
  }

  abstract desiredState (
    x: number,
    y: number,
    z: number,
    current: BlockState | null,
    approxPlaceable: BlockState[]
  ): BlockState

  reset (): void {}

  widthX (): number {
    return this.x
  }

  heightY (): number {
    return this.y
  }

  lengthZ (): number {
    return this.z
  }
}
