// Ported from Baritone (LGPL-3.0): private static class GoalThreeBlocks in
// src/main/java/baritone/process/MineProcess.java.
// Named and exported so the worker boundary can round-trip it through the shared goal codec
// registry (the upstream class never crossed a serialization boundary).

import type { BlockPos } from '../../utils/BlockPos'
import type { GoalJSON } from './Goal'
import { GoalBlock } from './GoalBlock'
import { GoalTwoBlocks } from './GoalTwoBlocks'
import { jsonNumber, maybeCensor, registerGoalCodec, resolvePosition } from './goalSupport'

export class GoalThreeBlocks extends GoalTwoBlocks {
  constructor (pos: BlockPos)
  constructor (x: number, y: number, z: number)
  constructor (a: BlockPos | number, b?: number, c?: number) {
    if (typeof a === 'number') {
      super(a, b!, c!)
    } else {
      super(a)
    }
  }

  override isInGoal (x: number | BlockPos, y?: number, z?: number): boolean {
    const [px, py, pz] = resolvePosition(x, y, z)
    return px === this.x && (py === this.y || py === this.y - 1 || py === this.y - 2) && pz === this.z
  }

  override heuristic (x: number | BlockPos, y?: number, z?: number): number {
    const [px, py, pz] = resolvePosition(x, y, z)
    const xDiff = px - this.x
    const yDiff = py - this.y
    const zDiff = pz - this.z
    return GoalBlock.calculate(xDiff, yDiff < -1 ? yDiff + 2 : yDiff === -1 ? 0 : yDiff, zDiff)
  }

  override equals (o: unknown): boolean {
    return super.equals(o)
  }

  override toString (): string {
    return `GoalThreeBlocks{x=${maybeCensor(this.x)},y=${maybeCensor(this.y)},z=${maybeCensor(this.z)}}`
  }

  override toJSON (): GoalJSON {
    return { type: 'GoalThreeBlocks', x: this.x, y: this.y, z: this.z }
  }
}

registerGoalCodec('GoalThreeBlocks', json => {
  return new GoalThreeBlocks(jsonNumber(json, 'x'), jsonNumber(json, 'y'), jsonNumber(json, 'z'))
})
