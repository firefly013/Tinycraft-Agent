// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/goals/GoalStrictDirection.java

import { BlockPos } from '../../utils/BlockPos'
import { Direction } from '../../utils/Direction'
import type { Goal, GoalJSON } from './Goal'
import { jsonNumber, jsonString, maybeCensor, registerGoalCodec, resolvePosition } from './goalSupport'

/**
 * Dig a tunnel in a certain direction, but if you have to deviate from the path, go back to where you started
 */
export class GoalStrictDirection implements Goal {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly dx: number
  readonly dz: number

  constructor (origin: BlockPos, direction: Direction)
  constructor (x: number, y: number, z: number, direction: Direction)
  constructor (a: BlockPos | number, b: Direction | number, c?: number, d?: Direction) {
    let origin: BlockPos
    let direction: Direction
    if (typeof a === 'number') {
      origin = new BlockPos(a, b as number, c!)
      direction = d!
    } else {
      origin = a
      direction = b as Direction
    }
    this.x = origin.x
    this.y = origin.y
    this.z = origin.z
    this.dx = direction.getStepX()
    this.dz = direction.getStepZ()
    if (this.dx === 0 && this.dz === 0) {
      throw new Error(`Invalid GoalStrictDirection direction: ${direction.toString()}`)
    }
  }

  isInGoal (x: number | BlockPos, y?: number, z?: number): boolean {
    return false
  }

  heuristic (x: number | BlockPos, y?: number, z?: number): number {
    const [px, py, pz] = resolvePosition(x, y, z)
    const distanceFromStartInDesiredDirection = (px - this.x) * this.dx + (pz - this.z) * this.dz

    const distanceFromStartInIncorrectDirection = Math.abs((px - this.x) * this.dz) + Math.abs((pz - this.z) * this.dx)

    const verticalDistanceFromStart = Math.abs(py - this.y)

    // we want heuristic to decrease as desiredDirection increases
    let heuristic = -distanceFromStartInDesiredDirection * 100

    heuristic += distanceFromStartInIncorrectDirection * 1000
    heuristic += verticalDistanceFromStart * 1000
    return heuristic
  }

  heuristicAtGoal (): number {
    return Number.NEGATIVE_INFINITY
  }

  equals (o: unknown): boolean {
    if (this === o) {
      return true
    }
    if (!(o instanceof GoalStrictDirection) || o.constructor !== this.constructor) {
      return false
    }

    return this.x === o.x &&
      this.y === o.y &&
      this.z === o.z &&
      this.dx === o.dx &&
      this.dz === o.dz
  }

  toString (): string {
    return `GoalStrictDirection{x=${maybeCensor(this.x)}, y=${maybeCensor(this.y)}, z=${maybeCensor(this.z)}, dx=${maybeCensor(this.dx)}, dz=${maybeCensor(this.dz)}}`
  }

  toJSON (): GoalJSON {
    return {
      type: 'GoalStrictDirection',
      x: this.x,
      y: this.y,
      z: this.z,
      direction: this.directionName()
    }
  }

  private directionName (): string {
    if (this.dx === 0) {
      return this.dz < 0 ? Direction.NORTH.name : Direction.SOUTH.name
    }
    return this.dx > 0 ? Direction.EAST.name : Direction.WEST.name
  }
}

registerGoalCodec('GoalStrictDirection', json => {
  const name = jsonString(json, 'direction')
  const direction = Direction.byName(name.toLowerCase())
  if (direction === null) {
    throw new Error(`Invalid GoalStrictDirection JSON: unknown direction ${name}`)
  }
  return new GoalStrictDirection(
    new BlockPos(jsonNumber(json, 'x'), jsonNumber(json, 'y'), jsonNumber(json, 'z')),
    direction
  )
})
