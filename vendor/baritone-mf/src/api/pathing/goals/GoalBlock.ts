// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/goals/GoalBlock.java

import { BlockPos } from '../../utils/BlockPos'
import type { IGoalRenderPos } from '../../utils/interfaces/IGoalRenderPos'
import type { Goal, GoalJSON } from './Goal'
import { GoalXZ } from './GoalXZ'
import { GoalYLevel } from './GoalYLevel'
import { jsonNumber, maybeCensor, registerGoalCodec, resolvePosition } from './goalSupport'

/**
 * A specific BlockPos goal
 *
 * @author leijurv
 */
export class GoalBlock implements Goal, IGoalRenderPos {
  /** The X block position of this goal */
  readonly x: number
  /** The Y block position of this goal */
  readonly y: number
  /** The Z block position of this goal */
  readonly z: number

  constructor (pos: BlockPos)
  constructor (x: number, y: number, z: number)
  constructor (a: BlockPos | number, b?: number, c?: number) {
    if (typeof a === 'number') {
      this.x = a
      this.y = b!
      this.z = c!
    } else {
      this.x = a.x
      this.y = a.y
      this.z = a.z
    }
  }

  isInGoal (x: number | BlockPos, y?: number, z?: number): boolean {
    const [px, py, pz] = resolvePosition(x, y, z)
    return px === this.x && py === this.y && pz === this.z
  }

  heuristic (x: number | BlockPos, y?: number, z?: number): number {
    const [px, py, pz] = resolvePosition(x, y, z)
    const xDiff = px - this.x
    const yDiff = py - this.y
    const zDiff = pz - this.z
    return GoalBlock.calculate(xDiff, yDiff, zDiff)
  }

  equals (o: unknown): boolean {
    if (this === o) {
      return true
    }
    if (!(o instanceof GoalBlock) || o.constructor !== this.constructor) {
      return false
    }

    return this.x === o.x && this.y === o.y && this.z === o.z
  }

  toString (): string {
    return `GoalBlock{x=${maybeCensor(this.x)},y=${maybeCensor(this.y)},z=${maybeCensor(this.z)}}`
  }

  heuristicAtGoal (): number {
    return 0
  }

  getGoalPos (): BlockPos {
    return new BlockPos(this.x, this.y, this.z)
  }

  toJSON (): GoalJSON {
    return { type: 'GoalBlock', x: this.x, y: this.y, z: this.z }
  }

  static calculate (xDiff: number, yDiff: number, zDiff: number): number {
    let heuristic = 0

    // if yDiff is 1 that means that currentY-goalY==1 which means that we're 1 block above where we should be
    // therefore going from 0,yDiff,0 to a GoalYLevel of 0 is accurate
    heuristic += GoalYLevel.calculate(0, yDiff)

    // use the pythagorean and manhattan mixture from GoalXZ
    heuristic += GoalXZ.calculate(xDiff, zDiff)
    return heuristic
  }
}

registerGoalCodec('GoalBlock', json => {
  return new GoalBlock(jsonNumber(json, 'x'), jsonNumber(json, 'y'), jsonNumber(json, 'z'))
})
