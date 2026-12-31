// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/mask/shape/SphereMask.java

import { AbstractStaticMask } from '../AbstractMask'

export class SphereMask extends AbstractStaticMask {
  private readonly centerX: number
  private readonly centerY: number
  private readonly centerZ: number
  private readonly radiusSqX: number
  private readonly radiusSqY: number
  private readonly radiusSqZ: number
  private readonly filled: boolean

  constructor (
    widthX: number,
    heightY: number,
    lengthZ: number,
    filled: boolean
  ) {
    super(widthX, heightY, lengthZ)
    this.centerX = widthX / 2.0
    this.centerY = heightY / 2.0
    this.centerZ = lengthZ / 2.0
    this.radiusSqX = this.centerX * this.centerX
    this.radiusSqY = this.centerY * this.centerY
    this.radiusSqZ = this.centerZ * this.centerZ
    this.filled = filled
  }

  override partOfMask (x: number, y: number, z: number): boolean {
    const dx = Math.abs((x + 0.5) - this.centerX)
    const dy = Math.abs((y + 0.5) - this.centerY)
    const dz = Math.abs((z + 0.5) - this.centerZ)
    if (this.outside(dx, dy, dz)) {
      return false
    }
    return this.filled ||
      this.outside(dx + 1, dy, dz) ||
      this.outside(dx, dy + 1, dz) ||
      this.outside(dx, dy, dz + 1)
  }

  private outside (dx: number, dy: number, dz: number): boolean {
    return dx * dx / this.radiusSqX + dy * dy / this.radiusSqY + dz * dz / this.radiusSqZ > 1
  }
}
