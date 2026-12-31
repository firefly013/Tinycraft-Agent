// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/goals/GoalAxis.java

import type { BlockPos } from '../../utils/BlockPos'
import type { Goal, GoalJSON } from './Goal'
import { GoalYLevel } from './GoalYLevel'
import { getGoalSettings, registerGoalCodec, resolvePosition } from './goalSupport'

const SQRT_2_OVER_2 = Math.sqrt(2) / 2

export class GoalAxis implements Goal {
  isInGoal (x: number | BlockPos, y?: number, z?: number): boolean {
    const [px, py, pz] = resolvePosition(x, y, z)
    return py === getGoalSettings().axisHeight.value && (px === 0 || pz === 0 || Math.abs(px) === Math.abs(pz))
  }

  heuristic (x0: number | BlockPos, y?: number, z0?: number): number {
    const [px, py, pz] = resolvePosition(x0, y, z0)
    const x = Math.abs(px)
    const z = Math.abs(pz)

    const shrt = Math.min(x, z)
    const lng = Math.max(x, z)
    const diff = lng - shrt

    const flatAxisDistance = Math.min(x, Math.min(z, diff * SQRT_2_OVER_2))

    const settings = getGoalSettings()
    return flatAxisDistance * settings.costHeuristic.value + GoalYLevel.calculate(settings.axisHeight.value, py)
  }

  heuristicAtGoal (): number {
    return 0
  }

  equals (o: unknown): boolean {
    return o !== null && o !== undefined && o instanceof GoalAxis && o.constructor === GoalAxis
  }

  toString (): string {
    return 'GoalAxis'
  }

  toJSON (): GoalJSON {
    return { type: 'GoalAxis' }
  }
}

registerGoalCodec('GoalAxis', () => new GoalAxis())
