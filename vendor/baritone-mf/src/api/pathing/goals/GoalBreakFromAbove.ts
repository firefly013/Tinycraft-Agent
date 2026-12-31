// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/BuilderProcess.java#breakGoal
// (anonymous GoalGetToBlock subclass; kept as a named registered goal for worker serialization).

import { BlockPos } from '../../utils/BlockPos'
import type { GoalJSON } from './Goal'
import { GoalGetToBlock } from './GoalGetToBlock'
import { jsonNumber, registerGoalCodec, resolvePosition } from './goalSupport'

export class GoalBreakFromAbove extends GoalGetToBlock {
  override isInGoal (x: number | BlockPos, y?: number, z?: number): boolean {
    const [px, py, pz] = resolvePosition(x, y, z)
    if (py > this.y || (px === this.x && py === this.y && pz === this.z)) {
      return false
    }
    return super.isInGoal(px, py, pz)
  }

  override toJSON (): GoalJSON {
    return { type: 'GoalBreakFromAbove', x: this.x, y: this.y, z: this.z }
  }
}

registerGoalCodec('GoalBreakFromAbove', json => {
  return new GoalBreakFromAbove(new BlockPos(jsonNumber(json, 'x'), jsonNumber(json, 'y'), jsonNumber(json, 'z')))
})
