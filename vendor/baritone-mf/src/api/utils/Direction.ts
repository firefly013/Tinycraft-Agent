// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/BetterBlockPos.java
// (Minecraft 1.21.4 net.minecraft.core.Direction replaced by a TS class for the pathing module)

import { BlockPos } from './BlockPos'
import { Mth } from '../../utils/Mth'

export class DirectionAxis {
  static readonly X = new DirectionAxis('x')
  static readonly Y = new DirectionAxis('y')
  static readonly Z = new DirectionAxis('z')

  private static readonly VALUES: readonly DirectionAxis[] = [DirectionAxis.X, DirectionAxis.Y, DirectionAxis.Z]

  readonly name: string

  private constructor(name: string) {
    this.name = name
  }

  getName(): string {
    return this.name
  }

  isVertical(): boolean {
    return this === DirectionAxis.Y
  }

  isHorizontal(): boolean {
    return this === DirectionAxis.X || this === DirectionAxis.Z
  }

  choose(x: number, y: number, z: number): number {
    if (this === DirectionAxis.X) {
      return x
    }
    if (this === DirectionAxis.Y) {
      return y
    }
    return z
  }

  toString(): string {
    // Vanilla 1.21.4 overrides Direction.Axis#toString to return the lowercase name field
    return this.name
  }

  static values(): readonly DirectionAxis[] {
    return DirectionAxis.VALUES
  }

  static byName(name: string): DirectionAxis | null {
    for (const axis of DirectionAxis.VALUES) {
      if (axis.name === name) {
        return axis
      }
    }
    return null
  }
}

export class Direction {
  // Declaration order matches Minecraft's Direction enum and 3D data values.
  static readonly DOWN = new Direction(0, 1, 'down', 0, -1, 0)
  static readonly UP = new Direction(1, 0, 'up', 0, 1, 0)
  static readonly NORTH = new Direction(2, 3, 'north', 0, 0, -1)
  static readonly SOUTH = new Direction(3, 2, 'south', 0, 0, 1)
  static readonly WEST = new Direction(4, 5, 'west', -1, 0, 0)
  static readonly EAST = new Direction(5, 4, 'east', 1, 0, 0)

  static readonly Axis = DirectionAxis

  private static readonly VALUES: readonly Direction[] = [
    Direction.DOWN,
    Direction.UP,
    Direction.NORTH,
    Direction.SOUTH,
    Direction.WEST,
    Direction.EAST
  ]

  // BY_2D_DATA[get2DDataValue(dir)] -> dir (south=0, west=1, north=2, east=3)
  private static readonly BY_2D_DATA: readonly Direction[] = [
    Direction.SOUTH,
    Direction.WEST,
    Direction.NORTH,
    Direction.EAST
  ]

  readonly name: string
  private readonly data3D: number
  private readonly oppositeData: number
  private readonly stepX: number
  private readonly stepY: number
  private readonly stepZ: number

  private constructor(
    data3D: number,
    oppositeData: number,
    name: string,
    stepX: number,
    stepY: number,
    stepZ: number
  ) {
    this.data3D = data3D
    this.oppositeData = oppositeData
    this.name = name
    this.stepX = stepX
    this.stepY = stepY
    this.stepZ = stepZ
  }

  getName(): string {
    return this.name
  }

  getStepX(): number {
    return this.stepX
  }

  getStepY(): number {
    return this.stepY
  }

  getStepZ(): number {
    return this.stepZ
  }

  getOpposite(): Direction {
    return Direction.from3DDataValue(this.oppositeData)
  }

  get3DDataValue(): number {
    return this.data3D
  }

  get2DDataValue(): number {
    switch (this) {
      case Direction.SOUTH:
        return 0
      case Direction.WEST:
        return 1
      case Direction.NORTH:
        return 2
      case Direction.EAST:
        return 3
      default:
        return -1
    }
  }

  getAxis(): Direction.Axis {
    switch (this) {
      case Direction.DOWN:
      case Direction.UP:
        return Direction.Axis.Y
      case Direction.EAST:
      case Direction.WEST:
        return Direction.Axis.X
      default:
        return Direction.Axis.Z
    }
  }

  getClockWise(): Direction {
    switch (this) {
      case Direction.NORTH:
        return Direction.EAST
      case Direction.EAST:
        return Direction.SOUTH
      case Direction.SOUTH:
        return Direction.WEST
      case Direction.WEST:
        return Direction.NORTH
      default:
        throw new Error(`Unable to get Y-rotated facing of ${this}`)
    }
  }

  getCounterClockWise(): Direction {
    switch (this) {
      case Direction.NORTH:
        return Direction.WEST
      case Direction.WEST:
        return Direction.SOUTH
      case Direction.SOUTH:
        return Direction.EAST
      case Direction.EAST:
        return Direction.NORTH
      default:
        throw new Error(`Unable to get Y-rotated facing of ${this}`)
    }
  }

  getUnitVec3i(): BlockPos {
    return new BlockPos(this.stepX, this.stepY, this.stepZ)
  }

  toString(): string {
    // Vanilla 1.21.4 overrides Direction#toString to return the lowercase name field
    return this.name
  }

  static values(): readonly Direction[] {
    return Direction.VALUES
  }

  static byName(name: string): Direction | null {
    for (const direction of Direction.VALUES) {
      if (direction.name === name) {
        return direction
      }
    }
    return null
  }

  /** Mirrors Java's enum `valueOf` (case-sensitive constant name). */
  static valueOf(name: string): Direction {
    for (const direction of Direction.VALUES) {
      // Java enum valueOf matches the constant name (uppercase), not #toString
      if (direction.name.toUpperCase() === name) {
        return direction
      }
    }
    throw new Error(`No enum constant Direction.${name}`)
  }

  static from3DDataValue(value: number): Direction {
    return Direction.VALUES[Math.abs(value % 6)]!
  }

  static from2DDataValue(value: number): Direction {
    return Direction.BY_2D_DATA[Math.abs(value % 4)]!
  }

  /**
   * Mirrors net.minecraft.core.Direction#fromYRot: the horizontal direction an entity with the
   * given yaw (Minecraft Notchian degrees) is facing.
   */
  static fromYRot(yRot: number): Direction {
    return Direction.BY_2D_DATA[Mth.floor(yRot / 90.0 + 0.5) & 3]!
  }
}

export namespace Direction {
  export type Axis = DirectionAxis
}
