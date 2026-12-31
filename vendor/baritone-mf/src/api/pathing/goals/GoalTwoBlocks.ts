// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/goals/GoalTwoBlocks.java

import { BlockPos } from '../../utils/BlockPos'
import type { IGoalRenderPos } from '../../utils/interfaces/IGoalRenderPos'
import type { Goal, GoalJSON } from './Goal'
import { GoalBlock } from './GoalBlock'
import { jsonNumber, maybeCensor, registerGoalCodec, resolvePosition } from './goalSupport'

/**
 * Useful if the goal is just to mine a block. This goal will be satisfied if the specified
 * BlockPos is at to or above the specified position for this goal.
 *
 * @author leijurv
 */
export class GoalTwoBlocks implements Goal, IGoalRenderPos {
  /** The X block position of this goal */
  protected readonly x: number
  /** The Y block position of this goal */
  protected readonly y: number
  /** The Z block position of this goal */
  protected readonly z: number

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
    return px === this.x && (py === this.y || py === this.y - 1) && pz === this.z
  }

  heuristic (x: number | BlockPos, y?: number, z?: number): number {
    const [px, py, pz] = resolvePosition(x, y, z)
    const xDiff = px - this.x
    const yDiff = py - this.y
    const zDiff = pz - this.z
    return GoalBlock.calculate(xDiff, yDiff < 0 ? yDiff + 1 : yDiff, zDiff)
  }

  heuristicAtGoal (): number {
    return 0
  }

  getGoalPos (): BlockPos {
    return new BlockPos(this.x, this.y, this.z)
  }

  equals (o: unknown): boolean {
    if (this === o) {
      return true
    }
    if (!(o instanceof GoalTwoBlocks) || o.constructor !== this.constructor) {
      return false
    }

    return this.x === o.x && this.y === o.y && this.z === o.z
  }

  toString (): string {
    return `GoalTwoBlocks{x=${maybeCensor(this.x)},y=${maybeCensor(this.y)},z=${maybeCensor(this.z)}}`
  }

  toJSON (): GoalJSON {
    return { type: 'GoalTwoBlocks', x: this.x, y: this.y, z: this.z }
  }
}

registerGoalCodec('GoalTwoBlocks', json => {
  return new GoalTwoBlocks(jsonNumber(json, 'x'), jsonNumber(json, 'y'), jsonNumber(json, 'z'))
})
