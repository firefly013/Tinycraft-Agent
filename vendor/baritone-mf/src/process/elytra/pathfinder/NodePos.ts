// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/pathfinder/NodePos.java
import { BlockPos } from '../../../api/utils/BlockPos'
import { Size } from './Size'

/** A cube of the octree: its size and its position in units of that size. */
export class NodePos {
  readonly size: Size
  /** absolute position divided by the width */
  private readonly x: number
  private readonly y: number
  private readonly z: number

  /** The cube of the given size that holds the block at (x, y, z). */
  constructor (size: Size, x: number, y: number, z: number) {
    this.size = size
    const shift = size.shift()
    this.x = x >> shift
    this.y = y >> shift
    this.z = z >> shift
  }

  /** The absolute coordinates of the cube's lowest corner. */
  minX (): number {
    return this.x << this.size.shift()
  }

  minY (): number {
    return this.y << this.size.shift()
  }

  minZ (): number {
    return this.z << this.size.shift()
  }

  /** The block at the cube's centre, which is what a path is made of. */
  absolutePosCenter (): BlockPos {
    const half = this.size.width() / 2
    return new BlockPos(this.minX() + half, this.minY() + half, this.minZ() + half)
  }

  /** The squared distance from the block at the cube's centre to pos, as BlockPos.distSqr has it. */
  centerDistSqr (pos: BlockPos): number {
    const half = this.size.width() / 2
    const dx = this.minX() + half - pos.getX()
    const dy = this.minY() + half - pos.getY()
    const dz = this.minZ() + half - pos.getZ()
    return dx * dx + dy * dy + dz * dz
  }

  /** String key with the same equality as Java equals/hashCode; for JS maps and sets. */
  key (): string {
    return `${this.size.ordinal()}:${this.x}:${this.y}:${this.z}`
  }

  equals (o: unknown): boolean {
    if (!(o instanceof NodePos)) {
      return false
    }
    return o.size === this.size && o.x === this.x && o.y === this.y && o.z === this.z
  }

  hashCode (): number {
    let hash = 3241n
    hash = BigInt.asIntN(64, 6406146n * hash + BigInt(this.size.ordinal()))
    hash = BigInt.asIntN(64, 3457689n * hash + BigInt(this.x))
    hash = BigInt.asIntN(64, 8734625n * hash + BigInt(this.y))
    hash = BigInt.asIntN(64, 2873465n * hash + BigInt(this.z))
    const unsigned = BigInt.asUintN(64, hash)
    return Number(BigInt.asIntN(32, unsigned ^ (unsigned >> 32n)))
  }
}
