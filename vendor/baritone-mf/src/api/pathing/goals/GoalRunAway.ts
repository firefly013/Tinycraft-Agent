// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/goals/GoalRunAway.java

import { BlockPos } from '../../utils/BlockPos'
import type { Goal, GoalJSON } from './Goal'
import { GoalXZ } from './GoalXZ'
import { GoalYLevel } from './GoalYLevel'
import {
  jsonBlockPositions,
  jsonNullableNumber,
  jsonNumber,
  maybeCensor,
  registerGoalCodec,
  resolvePosition
} from './goalSupport'

/**
 * Useful for automated combat (retreating specifically)
 *
 * @author leijurv
 */
export class GoalRunAway implements Goal {
  // Kept so toJSON can reproduce the upstream (int)(distance * distance) truncation exactly.
  private readonly distance: number
  private readonly from: BlockPos[]
  private readonly distanceSq: number
  private readonly maintainY: number | null

  constructor (distance: number, ...from: BlockPos[])
  constructor (distance: number, maintainY: number | null, ...from: BlockPos[])
  constructor (distance: number, from: BlockPos[])
  constructor (distance: number, maintainY: number | null, from: BlockPos[])
  constructor (distance: number, ...args: Array<BlockPos | number | null | BlockPos[]>) {
    let maintainY: number | null = null
    let items = args
    const first = args[0]
    if (typeof first === 'number' || first === null) {
      maintainY = first
      items = args.slice(1)
    }
    const from: BlockPos[] = []
    for (const item of items) {
      const positions = Array.isArray(item) ? item : [item]
      for (const pos of positions) {
        if (!(pos instanceof BlockPos)) {
          throw new TypeError('GoalRunAway positions must be BlockPos instances')
        }
        from.push(pos)
      }
    }
    if (from.length === 0) {
      throw new Error('Positions to run away from must not be empty')
    }
    this.distance = distance
    this.from = from
    this.distanceSq = Math.trunc(distance * distance)
    this.maintainY = maintainY
  }

  isInGoal (x: number | BlockPos, y?: number, z?: number): boolean {
    const [px, py, pz] = resolvePosition(x, y, z)
    if (this.maintainY !== null && this.maintainY !== py) {
      return false
    }
    for (const p of this.from) {
      const diffX = px - p.x
      const diffZ = pz - p.z
      const distSq = diffX * diffX + diffZ * diffZ
      if (distSq < this.distanceSq) {
        return false
      }
    }
    return true
  }

  heuristic (x: number | BlockPos, y?: number, z?: number): number { // mostly copied from GoalBlock
    const [px, py, pz] = resolvePosition(x, y, z)
    let min = Number.MAX_VALUE
    for (const p of this.from) {
      const h = GoalXZ.calculate(p.x - px, p.z - pz)
      if (h < min) {
        min = h
      }
    }
    min = -min
    if (this.maintainY !== null) {
      min = min * 0.6 + GoalYLevel.calculate(this.maintainY, py) * 1.5
    }
    return min
  }

  heuristicAtGoal (): number { // TODO less hacky solution
    const distance = Math.ceil(Math.sqrt(this.distanceSq))
    let minX = Number.MAX_VALUE
    let minY = Number.MAX_VALUE
    let minZ = Number.MAX_VALUE
    let maxX = -Number.MAX_VALUE
    let maxY = -Number.MAX_VALUE
    let maxZ = -Number.MAX_VALUE
    for (const p of this.from) {
      minX = Math.min(minX, p.x - distance)
      minY = Math.min(minY, p.y - distance)
      minZ = Math.min(minZ, p.z - distance)
      maxX = Math.max(maxX, p.x + distance)
      maxY = Math.max(maxY, p.y + distance)
      maxZ = Math.max(maxZ, p.z + distance)
    }
    const maybeAlwaysInside = new Set<number>() // see pull request #1978
    let minOutside = Number.POSITIVE_INFINITY
    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        for (let z = minZ; z <= maxZ; z++) {
          const h = this.heuristic(x, y, z)
          if (h < minOutside && this.isInGoal(x, y, z)) {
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

  equals (o: unknown): boolean {
    if (this === o) {
      return true
    }
    if (!(o instanceof GoalRunAway) || o.constructor !== this.constructor) {
      return false
    }

    if (this.distanceSq !== o.distanceSq) {
      return false
    }
    if (!(this.maintainY === null ? o.maintainY === null : this.maintainY === o.maintainY)) {
      return false
    }
    if (this.from.length !== o.from.length) {
      return false
    }
    for (let i = 0; i < this.from.length; i++) {
      if (!this.from[i]!.equals(o.from[i]!)) {
        return false
      }
    }
    return true
  }

  toString (): string {
    const positions = '[' + this.from.map(pos => pos.toString()).join(', ') + ']'
    if (this.maintainY !== null) {
      return `GoalRunAwayFromMaintainY y=${maybeCensor(this.maintainY)}, ${positions}`
    } else {
      return 'GoalRunAwayFrom' + positions
    }
  }

  toJSON (): GoalJSON {
    return {
      type: 'GoalRunAway',
      distance: this.distance,
      maintainY: this.maintainY,
      from: this.from.map(pos => ({ x: pos.x, y: pos.y, z: pos.z }))
    }
  }
}

registerGoalCodec('GoalRunAway', json => {
  return new GoalRunAway(
    jsonNumber(json, 'distance'),
    jsonNullableNumber(json, 'maintainY'),
    jsonBlockPositions(json, 'from')
  )
})
