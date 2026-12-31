// Ported from Baritone (LGPL-3.0): ExploreProcess#createGoal's anonymous GoalXZ subclass.
//
// Upstream returns `new GoalXZ(x, z) { heuristic = super + GoalYLevel.calculate(exploreMaintainY, y) }`.
// The TS path worker boundary serializes goals via toJSON/goalFromJSON, so the anonymous
// subclass is a named, registered goal here. The heuristic reads the active exploreMaintainY
// setting at call time just like upstream.

import type { BlockPos } from '../../utils/BlockPos'
import { GoalXZ } from './GoalXZ'
import { GoalYLevel } from './GoalYLevel'
import type { GoalJSON } from './Goal'
import { getGoalSettings, jsonNumber, maybeCensor, registerGoalCodec, resolvePosition } from './goalSupport'

export class GoalXZMaintainY extends GoalXZ {
  override heuristic (x: number | BlockPos, y?: number, z?: number): number {
    const [, py] = resolvePosition(x, y, z)
    return super.heuristic(x, y, z) + GoalYLevel.calculate(getGoalSettings().exploreMaintainY.value, py)
  }

  override toString (): string {
    return `GoalXZ{x=${maybeCensor(this.getX())},z=${maybeCensor(this.getZ())}}`
  }

  override toJSON (): GoalJSON {
    return { type: 'GoalXZMaintainY', x: this.getX(), z: this.getZ() }
  }
}

registerGoalCodec('GoalXZMaintainY', json => {
  return new GoalXZMaintainY(jsonNumber(json, 'x'), jsonNumber(json, 'z'))
})
