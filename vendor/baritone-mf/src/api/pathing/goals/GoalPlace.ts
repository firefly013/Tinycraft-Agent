// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/BuilderProcess.java#GoalPlace
// (nested static class; kept as a top-level registered goal so the path worker can serialize it).

import { BlockPos } from '../../utils/BlockPos'
import type { GoalJSON } from './Goal'
import { GoalBlock } from './GoalBlock'
import { jsonNumber, maybeCensor, registerGoalCodec, resolvePosition } from './goalSupport'

export class GoalPlace extends GoalBlock {
  constructor (placeAt: BlockPos) {
    super(placeAt.above())
  }

  override heuristic (x: number | BlockPos, y?: number, z?: number): number {
    const [px, py, pz] = resolvePosition(x, y, z)
    // prioritize lower y coordinates
    return this.y * 100 + super.heuristic(px, py, pz)
  }

  override toString (): string {
    return `GoalPlace{x=${maybeCensor(this.x)},y=${maybeCensor(this.y)},z=${maybeCensor(this.z)}}`
  }

  override toJSON (): GoalJSON {
    return { type: 'GoalPlace', x: this.x, y: this.y, z: this.z }
  }
}

registerGoalCodec('GoalPlace', json => {
  return new GoalPlace(new BlockPos(jsonNumber(json, 'x'), jsonNumber(json, 'y'), jsonNumber(json, 'z')).below())
})
