// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/goals/GoalGetToBlock.java

import { BlockPos } from '../../utils/BlockPos'
import type { IGoalRenderPos } from '../../utils/interfaces/IGoalRenderPos'
import type { Goal, GoalJSON } from './Goal'
import { GoalBlock } from './GoalBlock'
import { jsonNumber, maybeCensor, registerGoalCodec, resolvePosition } from './goalSupport'

/**
 * Don't get into the block, but get directly adjacent to it. Useful for chests.
 *
 * @author avecowa
 */
export class GoalGetToBlock implements Goal, IGoalRenderPos {
  readonly x: number
  readonly y: number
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

  heuristicAtGoal (): number {
    return 0
  }

  getGoalPos (): BlockPos {
    return new BlockPos(this.x, this.y, this.z)
  }

  isInGoal (x: number | BlockPos, y?: number, z?: number): boolean {
    const [px, py, pz] = resolvePosition(x, y, z)
    const xDiff = px - this.x
    const yDiff = py - this.y
    const zDiff = pz - this.z
    return Math.abs(xDiff) + Math.abs(yDiff < 0 ? yDiff + 1 : yDiff) + Math.abs(zDiff) <= 1
  }

  heuristic (x: number | BlockPos, y?: number, z?: number): number {
    const [px, py, pz] = resolvePosition(x, y, z)
    const xDiff = px - this.x
    const yDiff = py - this.y
    const zDiff = pz - this.z
    return GoalBlock.calculate(xDiff, yDiff < 0 ? yDiff + 1 : yDiff, zDiff)
  }

  equals (o: unknown): boolean {
    if (this === o) {
      return true
    }
    if (!(o instanceof GoalGetToBlock) || o.constructor !== this.constructor) {
      return false
    }

    return this.x === o.x && this.y === o.y && this.z === o.z
  }

  toString (): string {
    return `GoalGetToBlock{x=${maybeCensor(this.x)},y=${maybeCensor(this.y)},z=${maybeCensor(this.z)}}`
  }

  toJSON (): GoalJSON {
    return { type: 'GoalGetToBlock', x: this.x, y: this.y, z: this.z }
  }
}

registerGoalCodec('GoalGetToBlock', json => {
  return new GoalGetToBlock(jsonNumber(json, 'x'), jsonNumber(json, 'y'), jsonNumber(json, 'z'))
})
