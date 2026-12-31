// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/goals/GoalYLevel.java

import type { BlockPos } from '../../utils/BlockPos'
import { FALL_N_BLOCKS_COST, JUMP_ONE_BLOCK_COST } from '../movement/ActionCosts'
import type { Goal, GoalJSON } from './Goal'
import { jsonNumber, maybeCensor, registerGoalCodec, resolvePosition } from './goalSupport'

/**
 * Useful for mining (getting to diamond / iron level)
 *
 * @author leijurv
 */
export class GoalYLevel implements Goal {
  /** The target Y level */
  readonly level: number

  constructor (level: number) {
    this.level = level
  }

  isInGoal (x: number | BlockPos, y?: number, z?: number): boolean {
    const [, py] = resolvePosition(x, y, z)
    return py === this.level
  }

  heuristic (x: number | BlockPos, y?: number, z?: number): number {
    const [, py] = resolvePosition(x, y, z)
    return GoalYLevel.calculate(this.level, py)
  }

  heuristicAtGoal (): number {
    return 0
  }

  equals (o: unknown): boolean {
    if (this === o) {
      return true
    }
    if (!(o instanceof GoalYLevel) || o.constructor !== this.constructor) {
      return false
    }

    return this.level === o.level
  }

  toString (): string {
    return `GoalYLevel{y=${maybeCensor(this.level)}}`
  }

  toJSON (): GoalJSON {
    return { type: 'GoalYLevel', level: this.level }
  }

  static calculate (goalY: number, currentY: number): number {
    if (currentY > goalY) {
      // need to descend
      return FALL_N_BLOCKS_COST[2]! / 2 * (currentY - goalY)
    }
    if (currentY < goalY) {
      // need to ascend
      return (goalY - currentY) * JUMP_ONE_BLOCK_COST
    }
    return 0
  }
}

registerGoalCodec('GoalYLevel', json => {
  return new GoalYLevel(jsonNumber(json, 'level'))
})
