// Ported from Baritone (LGPL-3.0): src/main/java/baritone/selection/Selection.java

import { Vec3i } from '../api/Settings'
import { AABB } from '../api/utils/AABB'
import { BetterBlockPos } from '../api/utils/BetterBlockPos'
import { BlockPos } from '../api/utils/BlockPos'
import { Direction } from '../api/utils/Direction'
import type { ISelection } from '../api/selection/ISelection'

export class Selection implements ISelection {
  private readonly firstCorner: BetterBlockPos
  private readonly secondCorner: BetterBlockPos
  private readonly minPos: BetterBlockPos
  private readonly maxPos: BetterBlockPos
  private readonly sizeVec: Vec3i
  private readonly aabbBox: AABB

  constructor (pos1: BetterBlockPos, pos2: BetterBlockPos) {
    this.firstCorner = pos1
    this.secondCorner = pos2

    this.minPos = new BetterBlockPos(
      Math.min(pos1.x, pos2.x),
      Math.min(pos1.y, pos2.y),
      Math.min(pos1.z, pos2.z)
    )

    this.maxPos = new BetterBlockPos(
      Math.max(pos1.x, pos2.x),
      Math.max(pos1.y, pos2.y),
      Math.max(pos1.z, pos2.z)
    )

    this.sizeVec = new Vec3i(
      this.maxPos.x - this.minPos.x + 1,
      this.maxPos.y - this.minPos.y + 1,
      this.maxPos.z - this.minPos.z + 1
    )

    this.aabbBox = new AABB(
      this.minPos.x,
      this.minPos.y,
      this.minPos.z,
      this.maxPos.x + 1,
      this.maxPos.y + 1,
      this.maxPos.z + 1
    )
  }

  pos1 (): BetterBlockPos {
    return this.firstCorner
  }

  pos2 (): BetterBlockPos {
    return this.secondCorner
  }

  min (): BetterBlockPos {
    return this.minPos
  }

  max (): BetterBlockPos {
    return this.maxPos
  }

  size (): Vec3i {
    return this.sizeVec
  }

  aabb (): AABB {
    return this.aabbBox
  }

  hashCode (): number {
    return (blockPosHash(this.firstCorner) ^ blockPosHash(this.secondCorner)) | 0
  }

  toString (): string {
    return `Selection{pos1=${this.firstCorner.toString()},pos2=${this.secondCorner.toString()}}`
  }

  /**
   * Since it might not be immediately obvious what this does, let me explain.
   *
   * Let's say you specify Direction.UP, this function returns if pos2 is the highest BlockPos.
   * If you specify Direction.DOWN, it returns if pos2 is the lowest BlockPos.
   */
  private isPos2 (facing: Direction): boolean {
    const negative = facing.getAxis() === Direction.Axis.X
      ? facing.getStepX() < 0
      : facing.getAxis() === Direction.Axis.Y
        ? facing.getStepY() < 0
        : facing.getStepZ() < 0

    switch (facing.getAxis()) {
      case Direction.Axis.X:
        return (this.secondCorner.x > this.firstCorner.x) !== negative
      case Direction.Axis.Y:
        return (this.secondCorner.y > this.firstCorner.y) !== negative
      case Direction.Axis.Z:
        return (this.secondCorner.z > this.firstCorner.z) !== negative
      default:
        throw new Error('Bad Direction.Axis')
    }
  }

  expand (direction: Direction, blocks: number): Selection {
    if (this.isPos2(direction)) {
      return new Selection(this.firstCorner, this.secondCorner.relative(direction, blocks))
    }
    return new Selection(this.firstCorner.relative(direction, blocks), this.secondCorner)
  }

  contract (direction: Direction, blocks: number): Selection {
    const axis = direction.getAxis()
    const axisSize = axis === Direction.Axis.X
      ? this.sizeVec.getX()
      : axis === Direction.Axis.Y
        ? this.sizeVec.getY()
        : this.sizeVec.getZ()
    const clamped = Math.min(blocks, Math.max(axisSize - 1, 0))
    if (this.isPos2(direction)) {
      return new Selection(this.firstCorner.relative(direction, clamped), this.secondCorner)
    }
    return new Selection(this.firstCorner, this.secondCorner.relative(direction, clamped))
  }

  shift (direction: Direction, blocks: number): Selection {
    return new Selection(
      this.firstCorner.relative(direction, blocks),
      this.secondCorner.relative(direction, blocks)
    )
  }

  // Convenience queries (not part of the upstream ISelection interface).

  /**
   * Returns whether the given block position (or every block of the given selection) is within this selection,
   * inclusive of the min and max corners.
   */
  contains (pos: BlockPos): boolean
  contains (x: number, y: number, z: number): boolean
  contains (selection: ISelection): boolean
  contains (value: BlockPos | number | ISelection, y?: number, z?: number): boolean {
    if (typeof value === 'number') {
      return this.containsCoords(Math.floor(value), Math.floor(y!), Math.floor(z!))
    }
    if (isSelection(value)) {
      return this.containsBounds(value.min(), value.max())
    }
    return this.containsCoords(value.x, value.y, value.z)
  }

  /**
   * Returns whether this selection shares at least one block with the other selection.
   */
  intersects (other: ISelection): boolean {
    return this.aabbBox.intersects(other.aabb())
  }

  /**
   * Returns whether the given position (or the whole of the given selection) lies within this selection.
   */
  withIn (pos: BlockPos): boolean
  withIn (x: number, y: number, z: number): boolean
  withIn (selection: ISelection): boolean
  withIn (value: BlockPos | number | ISelection, y?: number, z?: number): boolean {
    if (typeof value === 'number') {
      return this.containsCoords(Math.floor(value), Math.floor(y!), Math.floor(z!))
    }
    if (isSelection(value)) {
      const otherMin = value.min()
      const otherMax = value.max()
      return this.minPos.x >= otherMin.x && this.minPos.y >= otherMin.y && this.minPos.z >= otherMin.z &&
        this.maxPos.x <= otherMax.x && this.maxPos.y <= otherMax.y && this.maxPos.z <= otherMax.z
    }
    return this.containsCoords(value.x, value.y, value.z)
  }

  /**
   * Returns the given block position relative to this selection's min corner.
   */
  relativePos (pos: BlockPos): BetterBlockPos {
    return new BetterBlockPos(pos.x - this.minPos.x, pos.y - this.minPos.y, pos.z - this.minPos.z)
  }

  private containsCoords (x: number, y: number, z: number): boolean {
    return x >= this.minPos.x && x <= this.maxPos.x &&
      y >= this.minPos.y && y <= this.maxPos.y &&
      z >= this.minPos.z && z <= this.maxPos.z
  }

  private containsBounds (min: BlockPos, max: BlockPos): boolean {
    return min.x >= this.minPos.x && min.y >= this.minPos.y && min.z >= this.minPos.z &&
      max.x <= this.maxPos.x && max.y <= this.maxPos.y && max.z <= this.maxPos.z
  }
}

function isSelection (value: unknown): value is ISelection {
  return typeof value === 'object' && value !== null &&
    typeof (value as ISelection).min === 'function' &&
    typeof (value as ISelection).max === 'function'
}

function blockPosHash (pos: BetterBlockPos): number {
  // Minecraft BlockPos#hashCode: fold the serialized long into 32 bits.
  const long = pos.asLong()
  return Number(BigInt.asIntN(32, long ^ (long >> 32n)))
}
