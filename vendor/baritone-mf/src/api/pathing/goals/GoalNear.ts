// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/goals/GoalNear.java

import { BlockPos } from '../../utils/BlockPos'
import type { IGoalRenderPos } from '../../utils/interfaces/IGoalRenderPos'
import type { Goal, GoalJSON } from './Goal'
import { GoalBlock } from './GoalBlock'
import { jsonNumber, maybeCensor, registerGoalCodec, resolvePosition } from './goalSupport'

export class GoalNear implements Goal, IGoalRenderPos {
  private readonly x: number
  private readonly y: number
  private readonly z: number
  private readonly rangeSq: number

  constructor (pos: BlockPos, range: number)
  constructor (x: number, y: number, z: number, range: number)
  constructor (a: BlockPos | number, b: number, c?: number, d?: number) {
    if (typeof a === 'number') {
      this.x = a
      this.y = b
      this.z = c!
      this.rangeSq = d! * d!
    } else {
      this.x = a.x
      this.y = a.y
      this.z = a.z
      this.rangeSq = b * b
    }
  }

  isInGoal (x: number | BlockPos, y?: number, z?: number): boolean {
    const [px, py, pz] = resolvePosition(x, y, z)
    // Upstream uses long here because the squared distance to a far node does not fit in an int;
    // JS numbers are doubles, so the sum cannot wrap and far positions stay outside the goal.
    const xDiff = px - this.x
    const yDiff = py - this.y
    const zDiff = pz - this.z
    return xDiff * xDiff + yDiff * yDiff + zDiff * zDiff <= this.rangeSq
  }

  heuristic (x: number | BlockPos, y?: number, z?: number): number {
    const [px, py, pz] = resolvePosition(x, y, z)
    const xDiff = px - this.x
    const yDiff = py - this.y
    const zDiff = pz - this.z
    return GoalBlock.calculate(xDiff, yDiff, zDiff)
  }

  heuristicAtGoal (): number { // TODO less hacky solution
    const range = Math.ceil(Math.sqrt(this.rangeSq))
    const maybeAlwaysInside = new Set<number>() // see pull request #1978
    let minOutside = Number.POSITIVE_INFINITY
    for (let dx = -range; dx <= range; dx++) {
      for (let dy = -range; dy <= range; dy++) {
        for (let dz = -range; dz <= range; dz++) {
          const h = this.heuristic(this.x + dx, this.y + dy, this.z + dz)
          if (h < minOutside && this.isInGoal(this.x + dx, this.y + dy, this.z + dz)) {
            maybeAlwaysInside.add(h)
          } else {
            minOutside = Math.min(minOutside, h)
          }
        }
      }
    }
    let maxInside = Number.NEGATIVE_INFINITY
    for (const inside of maybeAlwaysInside) {
      if (inside < minOutside) {
        maxInside = Math.max(maxInside, inside)
      }
    }
    return maxInside
  }

  getGoalPos (): BlockPos {
    return new BlockPos(this.x, this.y, this.z)
  }

  equals (o: unknown): boolean {
    if (this === o) {
      return true
    }
    if (!(o instanceof GoalNear) || o.constructor !== this.constructor) {
      return false
    }

    return this.x === o.x &&
      this.y === o.y &&
      this.z === o.z &&
      this.rangeSq === o.rangeSq
  }

  toString (): string {
    return `GoalNear{x=${maybeCensor(this.x)}, y=${maybeCensor(this.y)}, z=${maybeCensor(this.z)}, rangeSq=${this.rangeSq}}`
  }

  toJSON (): GoalJSON {
    return { type: 'GoalNear', x: this.x, y: this.y, z: this.z, range: Math.sqrt(this.rangeSq) }
  }
}

registerGoalCodec('GoalNear', json => {
  return new GoalNear(
    new BlockPos(jsonNumber(json, 'x'), jsonNumber(json, 'y'), jsonNumber(json, 'z')),
    jsonNumber(json, 'range')
  )
})
