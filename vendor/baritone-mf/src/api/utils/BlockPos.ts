// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/BetterBlockPos.java
// (Minecraft 1.21.4 net.minecraft.core.BlockPos / Vec3i replaced by a TS class for the pathing module)

import { Vec3 } from 'vec3'
import type { Direction } from './Direction'

const NUM_X_BITS = 26
const NUM_Z_BITS = NUM_X_BITS
const NUM_Y_BITS = 64 - NUM_X_BITS - NUM_Z_BITS
const Z_SHIFT = NUM_Y_BITS
const X_SHIFT = NUM_Y_BITS + NUM_Z_BITS
const X_MASK = (1n << BigInt(NUM_X_BITS)) - 1n
const Y_MASK = (1n << BigInt(NUM_Y_BITS)) - 1n
const Z_MASK = (1n << BigInt(NUM_Z_BITS)) - 1n

export class BlockPos {
  static readonly ZERO = new BlockPos(0, 0, 0)

  readonly x: number
  readonly y: number
  readonly z: number

  constructor(x: number, y: number, z: number)
  constructor(pos: BlockPos)
  constructor(x: number | BlockPos, y?: number, z?: number) {
    if (x instanceof BlockPos) {
      this.x = x.x
      this.y = x.y
      this.z = x.z
    } else {
      // Minecraft's BlockPos is integer-valued; fractional coordinates are floored, like
      // BlockPos.containing(Vec3) and the BetterBlockPos(double, double, double) constructor.
      this.x = Math.floor(x)
      this.y = Math.floor(y!)
      this.z = Math.floor(z!)
    }
  }

  static fromVec3(v: Vec3): BlockPos {
    return new BlockPos(Math.floor(v.x), Math.floor(v.y), Math.floor(v.z))
  }

  static asLong(x: number, y: number, z: number): bigint {
    const packed =
      ((BigInt(x) & X_MASK) << BigInt(X_SHIFT)) |
      ((BigInt(z) & Z_MASK) << BigInt(Z_SHIFT)) |
      (BigInt(y) & Y_MASK)
    return BigInt.asIntN(64, packed)
  }

  static fromLong(packed: bigint): BlockPos {
    const signed = BigInt.asIntN(64, packed)
    const x = Number(BigInt.asIntN(NUM_X_BITS, signed >> BigInt(X_SHIFT)))
    const y = Number(BigInt.asIntN(NUM_Y_BITS, signed))
    const z = Number(BigInt.asIntN(NUM_Z_BITS, signed >> BigInt(Z_SHIFT)))
    return new BlockPos(x, y, z)
  }

  getX(): number {
    return this.x
  }

  getY(): number {
    return this.y
  }

  getZ(): number {
    return this.z
  }

  above(n = 1): BlockPos {
    return n === 0 ? this : new BlockPos(this.x, this.y + n, this.z)
  }

  below(n = 1): BlockPos {
    return n === 0 ? this : new BlockPos(this.x, this.y - n, this.z)
  }

  north(n = 1): BlockPos {
    return n === 0 ? this : new BlockPos(this.x, this.y, this.z - n)
  }

  south(n = 1): BlockPos {
    return n === 0 ? this : new BlockPos(this.x, this.y, this.z + n)
  }

  east(n = 1): BlockPos {
    return n === 0 ? this : new BlockPos(this.x + n, this.y, this.z)
  }

  west(n = 1): BlockPos {
    return n === 0 ? this : new BlockPos(this.x - n, this.y, this.z)
  }

  offset(x: number, y: number, z: number): BlockPos
  offset(vec: BlockPos): BlockPos
  offset(x: number | BlockPos, y?: number, z?: number): BlockPos {
    if (x instanceof BlockPos) {
      return new BlockPos(this.x + x.x, this.y + x.y, this.z + x.z)
    }
    return new BlockPos(this.x + x, this.y + y!, this.z + z!)
  }

  subtract(vec: BlockPos): BlockPos {
    return new BlockPos(this.x - vec.x, this.y - vec.y, this.z - vec.z)
  }

  relative(dir: Direction, n = 1): BlockPos {
    if (n === 0) {
      return this
    }
    return new BlockPos(
      this.x + dir.getStepX() * n,
      this.y + dir.getStepY() * n,
      this.z + dir.getStepZ() * n
    )
  }

  cross(vec: BlockPos): BlockPos {
    return new BlockPos(
      this.y * vec.z - this.z * vec.y,
      this.z * vec.x - this.x * vec.z,
      this.x * vec.y - this.y * vec.x
    )
  }

  distSqr(other: BlockPos): number {
    const dx = this.x - other.x
    const dy = this.y - other.y
    const dz = this.z - other.z
    return dx * dx + dy * dy + dz * dz
  }

  getCenter(): Vec3 {
    return new Vec3(this.x + 0.5, this.y + 0.5, this.z + 0.5)
  }

  immutable(): BlockPos {
    return this
  }

  asLong(): bigint {
    return BlockPos.asLong(this.x, this.y, this.z)
  }

  equals(o: BlockPos): boolean {
    if (this === o) {
      return true
    }
    if (!(o instanceof BlockPos)) {
      return false
    }
    return o.x === this.x && o.y === this.y && o.z === this.z
  }

  toString(): string {
    return `BlockPos{x=${this.x}, y=${this.y}, z=${this.z}}`
  }
}
