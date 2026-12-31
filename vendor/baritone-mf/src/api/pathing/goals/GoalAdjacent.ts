// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/BuilderProcess.java#GoalAdjacent
// (nested static class; kept as a top-level registered goal so the path worker can serialize it).

import { BlockPos } from '../../utils/BlockPos'
import type { GoalJSON } from './Goal'
import { GoalGetToBlock } from './GoalGetToBlock'
import { jsonNumber, maybeCensor, registerGoalCodec, resolvePosition } from './goalSupport'

export class GoalAdjacent extends GoalGetToBlock {
  private readonly allowSameLevel: boolean
  private readonly no: BlockPos

  constructor (pos: BlockPos, no: BlockPos, allowSameLevel: boolean) {
    super(pos)
    this.no = no
    this.allowSameLevel = allowSameLevel
  }

  override isInGoal (x: number | BlockPos, y?: number, z?: number): boolean {
    const [px, py, pz] = resolvePosition(x, y, z)
    if (px === this.x && py === this.y && pz === this.z) {
      return false
    }
    if (px === this.no.getX() && py === this.no.getY() && pz === this.no.getZ()) {
      return false
    }
    if (!this.allowSameLevel && py === this.y - 1) {
      return false
    }
    if (py < this.y - 1) {
      return false
    }
    return super.isInGoal(px, py, pz)
  }

  override heuristic (x: number | BlockPos, y?: number, z?: number): number {
    const [px, py, pz] = resolvePosition(x, y, z)
    // prioritize lower y coordinates
    return this.y * 100 + super.heuristic(px, py, pz)
  }

  override equals (o: unknown): boolean {
    if (!super.equals(o)) {
      return false
    }
    if (!(o instanceof GoalAdjacent)) {
      return false
    }
    return this.allowSameLevel === o.allowSameLevel &&
      this.no.getX() === o.no.getX() &&
      this.no.getY() === o.no.getY() &&
      this.no.getZ() === o.no.getZ()
  }

  override toString (): string {
    return `GoalAdjacent{x=${maybeCensor(this.x)},y=${maybeCensor(this.y)},z=${maybeCensor(this.z)}}`
  }

  override toJSON (): GoalJSON {
    return {
      type: 'GoalAdjacent',
      x: this.x,
      y: this.y,
      z: this.z,
      no: { x: this.no.getX(), y: this.no.getY(), z: this.no.getZ() },
      allowSameLevel: this.allowSameLevel
    }
  }
}

registerGoalCodec('GoalAdjacent', json => {
  const no = json.no
  if (no === null || typeof no !== 'object' || Array.isArray(no)) {
    throw new Error('Invalid GoalAdjacent JSON: no must be a BlockPos object')
  }
  const rawNo = no as Record<string, unknown>
  if (
    typeof rawNo.x !== 'number' || !Number.isFinite(rawNo.x) ||
    typeof rawNo.y !== 'number' || !Number.isFinite(rawNo.y) ||
    typeof rawNo.z !== 'number' || !Number.isFinite(rawNo.z)
  ) {
    throw new Error('Invalid GoalAdjacent JSON: no must have numeric x, y and z')
  }
  if (typeof json.allowSameLevel !== 'boolean') {
    throw new Error('Invalid GoalAdjacent JSON: allowSameLevel must be a boolean')
  }
  return new GoalAdjacent(
    new BlockPos(jsonNumber(json, 'x'), jsonNumber(json, 'y'), jsonNumber(json, 'z')),
    new BlockPos(rawNo.x, rawNo.y, rawNo.z),
    json.allowSameLevel
  )
})
