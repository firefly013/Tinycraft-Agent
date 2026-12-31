// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/goals/GoalXZ.java

import { Vec3 } from 'vec3'
import type { BlockPos } from '../../utils/BlockPos'
import { Mth } from '../../../utils/Mth'
import type { Goal, GoalJSON } from './Goal'
import { getGoalSettings, jsonNumber, maybeCensor, registerGoalCodec, resolvePosition } from './goalSupport'

const SQRT_2 = Math.sqrt(2)

// net.minecraft.util.Mth's float lookup tables, replicated bit for bit so fromDirection matches
// the Java original at block boundaries. Mth.sin/cos are used by upstream GoalXZ.fromDirection.
const MTH_SIN_SCALE = Math.fround(10430.378)
const MTH_COS_OFFSET = Math.fround(16384.0)
let mthSinTable: Float32Array | undefined

function sinTable (): Float32Array {
  if (mthSinTable === undefined) {
    const table = new Float32Array(65536)
    for (let i = 0; i < table.length; i++) {
      table[i] = Math.sin((i * Math.PI * 2.0) / 65536.0)
    }
    mthSinTable = table
  }
  return mthSinTable
}

function mthSin (value: number): number {
  const scaled = Math.fround(Math.fround(value) * MTH_SIN_SCALE)
  return sinTable()[Math.trunc(scaled) & 0xffff]!
}

function mthCos (value: number): number {
  const product = Math.fround(Math.fround(value) * MTH_SIN_SCALE)
  const scaled = Math.fround(product + MTH_COS_OFFSET)
  return sinTable()[Math.trunc(scaled) & 0xffff]!
}

/**
 * Useful for long-range goals that don't have a specific Y level.
 *
 * @author leijurv
 */
export class GoalXZ implements Goal {
  /** The X block position of this goal */
  private readonly x: number
  /** The Z block position of this goal */
  private readonly z: number

  constructor (x: number, z: number)
  constructor (pos: BlockPos)
  constructor (a: number | BlockPos, b?: number) {
    if (typeof a === 'number') {
      this.x = a
      this.z = b!
    } else {
      this.x = a.x
      this.z = a.z
    }
  }

  isInGoal (x: number | BlockPos, y?: number, z?: number): boolean {
    const [px, , pz] = resolvePosition(x, y, z)
    return px === this.x && pz === this.z
  }

  heuristic (x: number | BlockPos, y?: number, z?: number): number {
    const [px, , pz] = resolvePosition(x, y, z)
    const xDiff = px - this.x
    const zDiff = pz - this.z
    return GoalXZ.calculate(xDiff, zDiff)
  }

  heuristicAtGoal (): number {
    return 0
  }

  equals (o: unknown): boolean {
    if (this === o) {
      return true
    }
    if (!(o instanceof GoalXZ) || o.constructor !== this.constructor) {
      return false
    }

    return this.x === o.x && this.z === o.z
  }

  toString (): string {
    return `GoalXZ{x=${maybeCensor(this.x)},z=${maybeCensor(this.z)}}`
  }

  toJSON (): GoalJSON {
    return { type: 'GoalXZ', x: this.x, z: this.z }
  }

  static calculate (xDiff: number, zDiff: number): number {
    // This is a combination of pythagorean and manhattan distance
    // It takes into account the fact that pathing can either walk diagonally or forwards

    // It's not possible to walk forward 1 and right 2 in sqrt(5) time
    // It's really 1+sqrt(2) because it'll walk forward 1 then diagonally 1
    const x = Math.abs(xDiff)
    const z = Math.abs(zDiff)
    let straight: number
    let diagonal: number
    if (x < z) {
      straight = z - x
      diagonal = x
    } else {
      straight = x - z
      diagonal = z
    }
    diagonal *= SQRT_2
    return (diagonal + straight) * getGoalSettings().costHeuristic.value // big TODO tune
  }

  static fromDirection (origin: Vec3, yaw: number, distance: number): GoalXZ {
    const theta = Math.fround((Math.fround(yaw) / 180) * Math.PI)
    const x = origin.x - mthSin(theta) * distance
    const z = origin.z + mthCos(theta) * distance
    return new GoalXZ(Mth.floor(x), Mth.floor(z))
  }

  getX (): number {
    return this.x
  }

  getZ (): number {
    return this.z
  }
}

registerGoalCodec('GoalXZ', json => {
  return new GoalXZ(jsonNumber(json, 'x'), jsonNumber(json, 'z'))
})
