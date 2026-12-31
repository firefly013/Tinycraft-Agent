// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/goals/GoalComposite.java

import type { BlockPos } from '../../utils/BlockPos'
import type { Goal, GoalJSON } from './Goal'
import { goalEquals, goalIsInGoal, jsonGoals, registerGoalCodec, resolvePosition } from './goalSupport'
import type { WorldLike } from '../../utils/WorldLike'

/**
 * A composite of many goals, any one of which satisfies the composite.
 * For example, a GoalComposite of block goals for every oak log in loaded chunks
 * would result in it pathing to the easiest oak log to get to
 *
 * @author avecowa
 */
export class GoalComposite implements Goal {
  /** An array of goals that any one of must be satisfied */
  private readonly goalList: Goal[]

  constructor (...goals: Goal[])
  constructor (goals: Goal[])
  constructor (...args: Array<Goal | Goal[]>) {
    if (args.length === 1 && Array.isArray(args[0])) {
      this.goalList = args[0] as Goal[]
    } else {
      this.goalList = args as Goal[]
    }
  }

  isInGoal (x: number | BlockPos, y?: number, z?: number): boolean {
    const [px, py, pz] = resolvePosition(x, y, z)
    for (const goal of this.goalList) {
      if (goal.isInGoal(px, py, pz)) {
        return true
      }
    }
    return false
  }

  isInGoalWithWorld (x: number, y: number, z: number, world: WorldLike): boolean {
    return this.goalList.some(goal => goalIsInGoal(goal, x, y, z, world))
  }

  heuristic (x: number | BlockPos, y?: number, z?: number): number {
    const [px, py, pz] = resolvePosition(x, y, z)
    let min = Number.MAX_VALUE
    for (const g of this.goalList) {
      // TODO technically this isn't admissible...?
      min = Math.min(min, g.heuristic(px, py, pz)) // whichever is closest
    }
    return min
  }

  heuristicAtGoal (): number {
    let min = Number.MAX_VALUE
    for (const g of this.goalList) {
      // just take the highest value that is guaranteed to be inside the goal
      min = Math.min(min, g.heuristicAtGoal?.() ?? 0)
    }
    return min
  }

  equals (o: unknown): boolean {
    if (this === o) {
      return true
    }
    if (!(o instanceof GoalComposite) || o.constructor !== this.constructor) {
      return false
    }

    if (this.goalList.length !== o.goalList.length) {
      return false
    }
    for (let i = 0; i < this.goalList.length; i++) {
      if (!goalEquals(this.goalList[i]!, o.goalList[i]!)) {
        return false
      }
    }
    return true
  }

  toString (): string {
    return 'GoalComposite' + '[' + this.goalList.map(goal => goal.toString()).join(', ') + ']'
  }

  toJSON (): GoalJSON {
    return { type: 'GoalComposite', goals: this.goalList.map(goal => goal.toJSON()) }
  }

  goals (): Goal[] {
    return this.goalList
  }
}

registerGoalCodec('GoalComposite', json => {
  return new GoalComposite(jsonGoals(json, 'goals'))
})
