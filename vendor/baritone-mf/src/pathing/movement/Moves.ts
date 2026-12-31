// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/movement/Moves.java
//
// Class-based enum with the exact upstream 22-value order. Name lookup for worker path step
// descriptors is `Moves.valueOf(name)` (Java enum semantics, throws on unknown) and
// `Moves.byName(name)` (returns Moves | null).

import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import { Direction } from '../../api/utils/Direction'
import type { Movement } from './Movement'
import type { CalculationContext } from './CalculationContext'
import { MutableMoveResult } from '../../utils/pathing/MutableMoveResult'
import { MovementDownward } from './movements/MovementDownward'
import { MovementPillar } from './movements/MovementPillar'
import { MovementTraverse } from './movements/MovementTraverse'
import { MovementAscend } from './movements/MovementAscend'
import { MovementDescend } from './movements/MovementDescend'
import { MovementFall } from './movements/MovementFall'
import { MovementDiagonal } from './movements/MovementDiagonal'
import { MovementParkour } from './movements/MovementParkour'

export class Moves {
  static readonly DOWNWARD = new Moves('DOWNWARD', 0, -1, 0, false, false)
  static readonly PILLAR = new Moves('PILLAR', 0, 1, 0, false, false)

  static readonly TRAVERSE_NORTH = new Moves('TRAVERSE_NORTH', 0, 0, -1, false, false)
  static readonly TRAVERSE_SOUTH = new Moves('TRAVERSE_SOUTH', 0, 0, 1, false, false)
  static readonly TRAVERSE_EAST = new Moves('TRAVERSE_EAST', 1, 0, 0, false, false)
  static readonly TRAVERSE_WEST = new Moves('TRAVERSE_WEST', -1, 0, 0, false, false)

  static readonly ASCEND_NORTH = new Moves('ASCEND_NORTH', 0, 1, -1, false, false)
  static readonly ASCEND_SOUTH = new Moves('ASCEND_SOUTH', 0, 1, 1, false, false)
  static readonly ASCEND_EAST = new Moves('ASCEND_EAST', 1, 1, 0, false, false)
  static readonly ASCEND_WEST = new Moves('ASCEND_WEST', -1, 1, 0, false, false)

  static readonly DESCEND_EAST = new Moves('DESCEND_EAST', 1, -1, 0, false, true)
  static readonly DESCEND_WEST = new Moves('DESCEND_WEST', -1, -1, 0, false, true)
  static readonly DESCEND_NORTH = new Moves('DESCEND_NORTH', 0, -1, -1, false, true)
  static readonly DESCEND_SOUTH = new Moves('DESCEND_SOUTH', 0, -1, 1, false, true)

  static readonly DIAGONAL_NORTHEAST = new Moves('DIAGONAL_NORTHEAST', 1, 0, -1, false, true)
  static readonly DIAGONAL_NORTHWEST = new Moves('DIAGONAL_NORTHWEST', -1, 0, -1, false, true)
  static readonly DIAGONAL_SOUTHEAST = new Moves('DIAGONAL_SOUTHEAST', 1, 0, 1, false, true)
  static readonly DIAGONAL_SOUTHWEST = new Moves('DIAGONAL_SOUTHWEST', -1, 0, 1, false, true)

  static readonly PARKOUR_NORTH = new Moves('PARKOUR_NORTH', 0, 0, -4, true, true)
  static readonly PARKOUR_SOUTH = new Moves('PARKOUR_SOUTH', 0, 0, 4, true, true)
  static readonly PARKOUR_EAST = new Moves('PARKOUR_EAST', 4, 0, 0, true, true)
  static readonly PARKOUR_WEST = new Moves('PARKOUR_WEST', -4, 0, 0, true, true)

  private static readonly VALUES: readonly Moves[] = [
    Moves.DOWNWARD,
    Moves.PILLAR,
    Moves.TRAVERSE_NORTH,
    Moves.TRAVERSE_SOUTH,
    Moves.TRAVERSE_EAST,
    Moves.TRAVERSE_WEST,
    Moves.ASCEND_NORTH,
    Moves.ASCEND_SOUTH,
    Moves.ASCEND_EAST,
    Moves.ASCEND_WEST,
    Moves.DESCEND_EAST,
    Moves.DESCEND_WEST,
    Moves.DESCEND_NORTH,
    Moves.DESCEND_SOUTH,
    Moves.DIAGONAL_NORTHEAST,
    Moves.DIAGONAL_NORTHWEST,
    Moves.DIAGONAL_SOUTHEAST,
    Moves.DIAGONAL_SOUTHWEST,
    Moves.PARKOUR_NORTH,
    Moves.PARKOUR_SOUTH,
    Moves.PARKOUR_EAST,
    Moves.PARKOUR_WEST
  ]

  private static readonly BY_NAME: ReadonlyMap<string, Moves> = new Map(Moves.VALUES.map(m => [m.name, m]))

  readonly name: string
  readonly xOffset: number
  readonly yOffset: number
  readonly zOffset: number
  readonly dynamicXZ: boolean
  readonly dynamicY: boolean

  private constructor (name: string, x: number, y: number, z: number, dynamicXZ: boolean, dynamicY: boolean) {
    this.name = name
    this.xOffset = x
    this.yOffset = y
    this.zOffset = z
    this.dynamicXZ = dynamicXZ
    this.dynamicY = dynamicY
  }

  static values (): readonly Moves[] {
    return Moves.VALUES
  }

  static byName (name: string): Moves | null {
    return Moves.BY_NAME.get(name) ?? null
  }

  static valueOf (name: string): Moves {
    const move = Moves.BY_NAME.get(name)
    if (move === undefined) {
      throw new Error(`No enum constant Moves.${name}`)
    }
    return move
  }

  apply0 (context: CalculationContext, src: BetterBlockPos): Movement {
    const move = this.apply0Raw(context, src)
    move.movesName = this.name
    return move
  }

  private apply0Raw (context: CalculationContext, src: BetterBlockPos): Movement {
    const baritone = context.getBaritone()
    switch (this) {
      case Moves.DOWNWARD:
        return new MovementDownward(baritone, src, src.below())
      case Moves.PILLAR:
        return new MovementPillar(baritone, src, src.above())
      case Moves.TRAVERSE_NORTH:
        return new MovementTraverse(baritone, src, src.north())
      case Moves.TRAVERSE_SOUTH:
        return new MovementTraverse(baritone, src, src.south())
      case Moves.TRAVERSE_EAST:
        return new MovementTraverse(baritone, src, src.east())
      case Moves.TRAVERSE_WEST:
        return new MovementTraverse(baritone, src, src.west())
      case Moves.ASCEND_NORTH:
        return new MovementAscend(baritone, src, new BetterBlockPos(src.x, src.y + 1, src.z - 1))
      case Moves.ASCEND_SOUTH:
        return new MovementAscend(baritone, src, new BetterBlockPos(src.x, src.y + 1, src.z + 1))
      case Moves.ASCEND_EAST:
        return new MovementAscend(baritone, src, new BetterBlockPos(src.x + 1, src.y + 1, src.z))
      case Moves.ASCEND_WEST:
        return new MovementAscend(baritone, src, new BetterBlockPos(src.x - 1, src.y + 1, src.z))
      case Moves.DESCEND_EAST:
      case Moves.DESCEND_WEST:
      case Moves.DESCEND_NORTH:
      case Moves.DESCEND_SOUTH: {
        const res = new MutableMoveResult()
        this.apply(context, src.x, src.y, src.z, res)
        if (res.y === src.y - 1) {
          return new MovementDescend(baritone, src, new BetterBlockPos(res.x, res.y, res.z))
        } else {
          return new MovementFall(baritone, src, new BetterBlockPos(res.x, res.y, res.z))
        }
      }
      case Moves.DIAGONAL_NORTHEAST:
      case Moves.DIAGONAL_NORTHWEST:
      case Moves.DIAGONAL_SOUTHEAST:
      case Moves.DIAGONAL_SOUTHWEST: {
        const res = new MutableMoveResult()
        this.apply(context, src.x, src.y, src.z, res)
        if (this === Moves.DIAGONAL_NORTHEAST) {
          return new MovementDiagonal(baritone, src, Direction.NORTH, Direction.EAST, res.y - src.y)
        }
        if (this === Moves.DIAGONAL_NORTHWEST) {
          return new MovementDiagonal(baritone, src, Direction.NORTH, Direction.WEST, res.y - src.y)
        }
        if (this === Moves.DIAGONAL_SOUTHEAST) {
          return new MovementDiagonal(baritone, src, Direction.SOUTH, Direction.EAST, res.y - src.y)
        }
        return new MovementDiagonal(baritone, src, Direction.SOUTH, Direction.WEST, res.y - src.y)
      }
      case Moves.PARKOUR_NORTH:
        return MovementParkour.cost(context, src, Direction.NORTH)
      case Moves.PARKOUR_SOUTH:
        return MovementParkour.cost(context, src, Direction.SOUTH)
      case Moves.PARKOUR_EAST:
        return MovementParkour.cost(context, src, Direction.EAST)
      case Moves.PARKOUR_WEST:
        return MovementParkour.cost(context, src, Direction.WEST)
      default:
        throw new Error(`Unhandled move ${this.name}`)
    }
  }

  apply (context: CalculationContext, x: number, y: number, z: number, result: MutableMoveResult): void {
    switch (this) {
      case Moves.DESCEND_EAST:
        MovementDescend.cost(context, x, y, z, x + 1, z, result)
        return
      case Moves.DESCEND_WEST:
        MovementDescend.cost(context, x, y, z, x - 1, z, result)
        return
      case Moves.DESCEND_NORTH:
        MovementDescend.cost(context, x, y, z, x, z - 1, result)
        return
      case Moves.DESCEND_SOUTH:
        MovementDescend.cost(context, x, y, z, x, z + 1, result)
        return
      case Moves.DIAGONAL_NORTHEAST:
        MovementDiagonal.cost(context, x, y, z, x + 1, z - 1, result)
        return
      case Moves.DIAGONAL_NORTHWEST:
        MovementDiagonal.cost(context, x, y, z, x - 1, z - 1, result)
        return
      case Moves.DIAGONAL_SOUTHEAST:
        MovementDiagonal.cost(context, x, y, z, x + 1, z + 1, result)
        return
      case Moves.DIAGONAL_SOUTHWEST:
        MovementDiagonal.cost(context, x, y, z, x - 1, z + 1, result)
        return
      case Moves.PARKOUR_NORTH:
        MovementParkour.cost(context, x, y, z, Direction.NORTH, result)
        return
      case Moves.PARKOUR_SOUTH:
        MovementParkour.cost(context, x, y, z, Direction.SOUTH, result)
        return
      case Moves.PARKOUR_EAST:
        MovementParkour.cost(context, x, y, z, Direction.EAST, result)
        return
      case Moves.PARKOUR_WEST:
        MovementParkour.cost(context, x, y, z, Direction.WEST, result)
        return
      default:
        break
    }
    if (this.dynamicXZ || this.dynamicY) {
      throw new Error('UnsupportedOperationException: Movements with dynamic offset must override `apply`')
    }
    result.x = x + this.xOffset
    result.y = y + this.yOffset
    result.z = z + this.zOffset
    result.cost = this.cost(context, x, y, z)
  }

  cost (context: CalculationContext, x: number, y: number, z: number): number {
    switch (this) {
      case Moves.DOWNWARD:
        return MovementDownward.cost(context, x, y, z)
      case Moves.PILLAR:
        return MovementPillar.cost(context, x, y, z)
      case Moves.TRAVERSE_NORTH:
        return MovementTraverse.cost(context, x, y, z, x, z - 1)
      case Moves.TRAVERSE_SOUTH:
        return MovementTraverse.cost(context, x, y, z, x, z + 1)
      case Moves.TRAVERSE_EAST:
        return MovementTraverse.cost(context, x, y, z, x + 1, z)
      case Moves.TRAVERSE_WEST:
        return MovementTraverse.cost(context, x, y, z, x - 1, z)
      case Moves.ASCEND_NORTH:
        return MovementAscend.cost(context, x, y, z, x, z - 1)
      case Moves.ASCEND_SOUTH:
        return MovementAscend.cost(context, x, y, z, x, z + 1)
      case Moves.ASCEND_EAST:
        return MovementAscend.cost(context, x, y, z, x + 1, z)
      case Moves.ASCEND_WEST:
        return MovementAscend.cost(context, x, y, z, x - 1, z)
      default:
        throw new Error('UnsupportedOperationException: Movements must override `cost` or `apply`')
    }
  }

  toString (): string {
    return this.name
  }
}
