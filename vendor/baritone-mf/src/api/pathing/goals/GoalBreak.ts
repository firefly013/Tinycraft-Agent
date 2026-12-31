// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/BuilderProcess.java#GoalBreak
// (nested static class; kept as a top-level registered goal so FarmProcess can serialize it
// through the path worker boundary before BuilderProcess lands in Phase 3).

import { BlockPos } from '../../utils/BlockPos'
import type { GoalJSON } from './Goal'
import { GoalGetToBlock } from './GoalGetToBlock'
import { jsonNumber, maybeCensor, registerGoalCodec } from './goalSupport'

export class GoalBreak extends GoalGetToBlock {
  constructor (pos: BlockPos) {
    super(pos)
  }

  override isInGoal (x: number | BlockPos, y?: number, z?: number): boolean {
    // can't stand right on top of a block, that might not work (what if it's unsupported, can't break then)
    const py = typeof x === 'number' ? y! : x.y
    if (py > this.y) {
      return false
    }
    // but any other adjacent works for breaking, including inside or below
    return super.isInGoal(x, y, z)
  }

  override toString (): string {
    return `GoalBreak{x=${maybeCensor(this.x)},y=${maybeCensor(this.y)},z=${maybeCensor(this.z)}}`
  }

  override toJSON (): GoalJSON {
    return { type: 'GoalBreak', x: this.x, y: this.y, z: this.z }
  }
}

registerGoalCodec('GoalBreak', json => {
  return new GoalBreak(new BlockPos(jsonNumber(json, 'x'), jsonNumber(json, 'y'), jsonNumber(json, 'z')))
})
