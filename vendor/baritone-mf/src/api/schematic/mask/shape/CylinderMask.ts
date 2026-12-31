// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/mask/shape/CylinderMask.java

import { DirectionAxis } from '../../../utils/Direction'
import { AbstractStaticMask } from '../AbstractMask'

export class CylinderMask extends AbstractStaticMask {
  private readonly centerA: number
  private readonly centerB: number
  private readonly radiusSqA: number
  private readonly radiusSqB: number
  private readonly filled: boolean
  private readonly alignment: DirectionAxis

  constructor (
    widthX: number,
    heightY: number,
    lengthZ: number,
    filled: boolean,
    alignment: DirectionAxis
  ) {
    super(widthX, heightY, lengthZ)
    this.centerA = CylinderMask.getA(widthX, heightY, alignment) / 2.0
    this.centerB = CylinderMask.getB(heightY, lengthZ, alignment) / 2.0
    this.radiusSqA = (this.centerA - 1) * (this.centerA - 1)
    this.radiusSqB = (this.centerB - 1) * (this.centerB - 1)
    this.filled = filled
    this.alignment = alignment
  }

  override partOfMask (x: number, y: number, z: number): boolean {
    const da = Math.abs((CylinderMask.getA(x, y, this.alignment) + 0.5) - this.centerA)
    const db = Math.abs((CylinderMask.getB(y, z, this.alignment) + 0.5) - this.centerB)
    if (this.outside(da, db)) {
      return false
    }
    return this.filled ||
      this.outside(da + 1, db) ||
      this.outside(da, db + 1)
  }

  private outside (da: number, db: number): boolean {
    return da * da / this.radiusSqA + db * db / this.radiusSqB > 1
  }

  private static getA (x: number, y: number, alignment: DirectionAxis): number {
    return alignment === DirectionAxis.X ? y : x
  }

  private static getB (y: number, z: number, alignment: DirectionAxis): number {
    return alignment === DirectionAxis.Z ? y : z
  }
}
