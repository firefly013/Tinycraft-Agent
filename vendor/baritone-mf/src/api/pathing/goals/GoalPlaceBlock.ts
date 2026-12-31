// Placement-stand goal equivalent to mineflayer-pathfinder's GoalPlaceBlock(target, world,
// { range }). The target block position is the cell where a block will be placed; a node is in
// goal when the feet are within `range` blocks of the target (and not standing in/below it) and
// the player can reach and see at least one placeable face of an adjacent reference block.
//
// The goal is world-aware: A* and the pathing arrival checks evaluate it through
// `isInGoalWithWorld`/`goalIsInGoal`, passing the search/main-thread world. `isInGoal` remains a
// range/standing-only fallback for callers without a world.

import { Vec3 } from 'vec3'
import { BlockPos } from '../../utils/BlockPos'
import { Direction } from '../../utils/Direction'
import {
  HitResultType,
  type BlockHitResult
} from '../../utils/HitResult'
import { getGoalSettings, jsonNumber, maybeCensor, registerGoalCodec, resolvePosition } from './goalSupport'
import { GoalBlock } from './GoalBlock'
import type { IGoalRenderPos } from '../../utils/interfaces/IGoalRenderPos'
import type { Goal, GoalJSON } from './Goal'
import type { WorldLike } from '../../utils/WorldLike'
import type { BlockState } from '../../../utils/BlockState'

export interface GoalPlaceBlockOptions {
  /** Maximum block distance from the feet (node) to the target block. Default 3. */
  range?: number
  /** Directions from the target to adjacent reference blocks to consider. Default all six. */
  faces?: Direction[]
  /** Require line of sight to the placement face. Default true. */
  LOS?: boolean
  /** Optional bound world for direct isInGoal calls; A* / arrival checks pass the world explicitly. */
  world?: WorldLike
}

const DEFAULT_RANGE = 3
const HEAD_HEIGHT = 1.62

function faceDirections (options: GoalPlaceBlockOptions): Direction[] {
  if (options.faces === undefined) {
    return [...Direction.values()]
  }
  return [...options.faces]
}

function shapeFaceCenters (state: BlockState, faceDir: Direction): Vec3[] {
  const centers: Vec3[] = []
  for (const shape of state.getShapes()) {
    if (shape.length !== 6) {
      continue
    }
    const x1 = shape[0]!
    const y1 = shape[1]!
    const z1 = shape[2]!
    const x2 = shape[3]!
    const y2 = shape[4]!
    const z2 = shape[5]!
    const halfX = (x2 - x1) / 2
    const halfY = (y2 - y1) / 2
    const halfZ = (z2 - z1) / 2
    const cx = (x1 + x2) / 2 + halfX * faceDir.getStepX()
    const cy = (y1 + y2) / 2 + halfY * faceDir.getStepY()
    const cz = (z1 + z2) / 2 + halfZ * faceDir.getStepZ()
    centers.push(new Vec3(cx, cy, cz))
  }
  return centers
}

export class GoalPlaceBlock implements Goal, IGoalRenderPos {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly range: number
  readonly rangeSq: number
  readonly LOS: boolean
  readonly faces: Direction[]
  private readonly boundWorld: WorldLike | null

  constructor (pos: BlockPos, options?: GoalPlaceBlockOptions)
  constructor (pos: BlockPos, world: WorldLike, options?: GoalPlaceBlockOptions)
  constructor (x: number, y: number, z: number, options?: GoalPlaceBlockOptions)
  constructor (
    a: BlockPos | number,
    b?: number | GoalPlaceBlockOptions | WorldLike,
    c?: number | GoalPlaceBlockOptions,
    d?: GoalPlaceBlockOptions
  ) {
    let options: GoalPlaceBlockOptions
    if (typeof a === 'number') {
      this.x = Math.floor(a)
      this.y = Math.floor(b as number)
      this.z = Math.floor(c as number)
      options = d ?? {}
    } else {
      this.x = a.x
      this.y = a.y
      this.z = a.z
      if (b !== undefined && typeof (b as WorldLike).getBlockState === 'function') {
        const world = b as WorldLike
        const explicit = (c as GoalPlaceBlockOptions | undefined) ?? {}
        options = { ...explicit, world: explicit.world ?? world }
      } else {
        options = (b as GoalPlaceBlockOptions | undefined) ?? {}
      }
    }
    const range = options.range ?? DEFAULT_RANGE
    if (!Number.isFinite(range) || range < 0) {
      throw new Error(`Invalid GoalPlaceBlock range: ${String(range)}`)
    }
    this.range = range
    this.rangeSq = range * range
    this.LOS = options.LOS ?? true
    this.faces = faceDirections(options)
    this.boundWorld = options.world ?? null
  }

  getGoalPos (): BlockPos {
    return new BlockPos(this.x, this.y, this.z)
  }

  private withinRange (px: number, py: number, pz: number): boolean {
    const dx = px - this.x
    const dy = py - this.y
    const dz = pz - this.z
    if (dx * dx + dy * dy + dz * dz > this.rangeSq) {
      return false
    }
    // Standing in the target (or directly below it, i.e. target at head level) blocks placement.
    return !(Math.abs(dx) + Math.abs(dy < 0 ? dy + 1 : dy) + Math.abs(dz) < 1)
  }

  isInGoal (x: number | BlockPos, y?: number, z?: number): boolean {
    const [px, py, pz] = resolvePosition(x, y, z)
    if (this.boundWorld !== null) {
      return this.isInGoalWithWorld(px, py, pz, this.boundWorld)
    }
    return this.withinRange(px, py, pz)
  }

  isInGoalWithWorld (x: number, y: number, z: number, world: WorldLike): boolean {
    if (!this.withinRange(x, y, z)) {
      return false
    }
    const head = new Vec3(x + 0.5, y + HEAD_HEIGHT, z + 0.5)
    const reach = getGoalSettings().blockReachDistance.value
    for (const dir of this.faces) {
      const ref = new BlockPos(this.x + dir.getStepX(), this.y + dir.getStepY(), this.z + dir.getStepZ())
      const refState = world.getState(ref.x, ref.y, ref.z)
      if (refState === null || refState.isAir()) {
        continue
      }
      const faceDir = dir.getOpposite()
      const centers = shapeFaceCenters(refState, faceDir)
      for (const localCenter of centers) {
        const faceCenter = new Vec3(
          ref.x + localCenter.x,
          ref.y + localCenter.y,
          ref.z + localCenter.z
        )
        const delta = faceCenter.minus(head)
        const dist = delta.norm()
        if (dist < 1e-6 || dist > reach) {
          continue
        }
        if (!this.LOS) {
          return true
        }
        // Extend the ray past the face point so the face intersection has t < 1.
        const endpoint = head.plus(delta.scaled(reach / dist))
        const hit = world.clip(head, endpoint, { block: 'outline', fluid: 'none' })
        if (hit.getType() !== HitResultType.BLOCK) {
          continue
        }
        const blockHit = hit as BlockHitResult
        if (blockHit.getBlockPos().equals(ref) && blockHit.getDirection() === faceDir) {
          return true
        }
      }
    }
    return false
  }

  heuristic (x: number | BlockPos, y?: number, z?: number): number {
    const [px, py, pz] = resolvePosition(x, y, z)
    const xDiff = px - this.x
    const yDiff = py - this.y
    const zDiff = pz - this.z
    return GoalBlock.calculate(xDiff, yDiff < 0 ? yDiff + 1 : yDiff, zDiff)
  }

  heuristicAtGoal (): number {
    return 0
  }

  equals (o: unknown): boolean {
    if (this === o) {
      return true
    }
    if (!(o instanceof GoalPlaceBlock) || o.constructor !== this.constructor) {
      return false
    }
    if (this.x !== o.x || this.y !== o.y || this.z !== o.z ||
      this.range !== o.range || this.LOS !== o.LOS ||
      this.faces.length !== o.faces.length) {
      return false
    }
    for (let i = 0; i < this.faces.length; i++) {
      if (this.faces[i] !== o.faces[i]) {
        return false
      }
    }
    return true
  }

  toString (): string {
    return `GoalPlaceBlock{x=${maybeCensor(this.x)},y=${maybeCensor(this.y)},z=${maybeCensor(this.z)},range=${this.range}}`
  }

  toJSON (): GoalJSON {
    return {
      type: 'GoalPlaceBlock',
      x: this.x,
      y: this.y,
      z: this.z,
      range: this.range,
      LOS: this.LOS,
      faces: this.faces.map(face => face.name)
    }
  }
}

registerGoalCodec('GoalPlaceBlock', json => {
  const rawFaces = json.faces
  let faces: Direction[] | undefined
  if (rawFaces !== undefined) {
    if (!Array.isArray(rawFaces) || rawFaces.some(face => typeof face !== 'string')) {
      throw new Error('Invalid GoalPlaceBlock JSON: faces must be an array of direction names')
    }
    faces = rawFaces.map(name => {
      const direction = Direction.byName(name as string)
      if (direction === null) {
        throw new Error(`Invalid GoalPlaceBlock JSON: unknown face direction ${String(name)}`)
      }
      return direction
    })
  }
  const los = json.LOS
  if (los !== undefined && typeof los !== 'boolean') {
    throw new Error('Invalid GoalPlaceBlock JSON: LOS must be a boolean')
  }
  const range = json.range === undefined ? DEFAULT_RANGE : jsonNumber(json, 'range')
  return new GoalPlaceBlock(
    new BlockPos(jsonNumber(json, 'x'), jsonNumber(json, 'y'), jsonNumber(json, 'z')),
    {
      range,
      ...(los === undefined ? {} : { LOS: los }),
      ...(faces === undefined ? {} : { faces })
    }
  )
})
