// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/goals/GoalInverted.java

import type { BlockPos } from '../../utils/BlockPos'
import type { Goal, GoalJSON } from './Goal'
import { goalEquals, jsonGoal, registerGoalCodec, resolvePosition } from './goalSupport'

/**
 * Invert any goal.
 * <p>
 * In the old chat control system, #invert just tried to pick a {@link GoalRunAway} that <i>effectively</i> inverted the
 * current goal. This goal just reverses the heuristic to act as a TRUE invert. Inverting a Y level? Baritone tries to
 * get away from that Y level. Inverting a GoalBlock? Baritone will try to make distance whether it's in the X, Y or Z
 * directions. And of course, you can always invert a GoalXZ.
 *
 * @author LoganDark
 */
export class GoalInverted implements Goal {
  readonly origin: Goal

  constructor (origin: Goal) {
    this.origin = origin
  }

  isInGoal (x: number | BlockPos, y?: number, z?: number): boolean {
    return false
  }

  heuristic (x: number | BlockPos, y?: number, z?: number): number {
    const [px, py, pz] = resolvePosition(x, y, z)
    return -this.origin.heuristic(px, py, pz)
  }

  heuristicAtGoal (): number {
    return Number.NEGATIVE_INFINITY
  }

  equals (o: unknown): boolean {
    if (this === o) {
      return true
    }
    if (!(o instanceof GoalInverted) || o.constructor !== this.constructor) {
      return false
    }

    return goalEquals(this.origin, o.origin)
  }

  toString (): string {
    return `GoalInverted{${this.origin.toString()}}`
  }

  toJSON (): GoalJSON {
    return { type: 'GoalInverted', origin: this.origin.toJSON() }
  }
}

registerGoalCodec('GoalInverted', json => {
  return new GoalInverted(jsonGoal(json, 'origin'))
})
