// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/BuilderProcess.java#JankyGoalComposite
// (nested static class; kept as a top-level registered goal so the path worker can serialize it).

import type { Goal, GoalJSON } from './Goal'
import { goalEquals, goalIsInGoal, jsonGoal, registerGoalCodec, resolvePosition } from './goalSupport'
import type { WorldLike } from '../../utils/WorldLike'

export class JankyGoalComposite implements Goal {
  readonly primary: Goal
  readonly fallback: Goal

  constructor (primary: Goal, fallback: Goal) {
    this.primary = primary
    this.fallback = fallback
  }

  isInGoal (x: number, y: number, z: number): boolean {
    return this.primary.isInGoal(x, y, z) || this.fallback.isInGoal(x, y, z)
  }

  isInGoalWithWorld (x: number, y: number, z: number, world: WorldLike): boolean {
    return goalIsInGoal(this.primary, x, y, z, world) || goalIsInGoal(this.fallback, x, y, z, world)
  }

  heuristic (x: number, y: number, z: number): number {
    const [px, py, pz] = resolvePosition(x, y, z)
    return this.primary.heuristic(px, py, pz)
  }

  heuristicAtGoal (): number {
    return 0
  }

  equals (o: unknown): boolean {
    if (this === o) {
      return true
    }
    if (!(o instanceof JankyGoalComposite)) {
      return false
    }
    return goalEquals(this.primary, o.primary) && goalEquals(this.fallback, o.fallback)
  }

  toString (): string {
    return `JankyComposite Primary: ${String(this.primary)} Fallback: ${String(this.fallback)}`
  }

  toJSON (): GoalJSON {
    return {
      type: 'JankyGoalComposite',
      primary: this.primary.toJSON(),
      fallback: this.fallback.toJSON()
    }
  }
}

registerGoalCodec('JankyGoalComposite', json => {
  return new JankyGoalComposite(
    jsonGoal(json, 'primary'),
    jsonGoal(json, 'fallback')
  )
})
