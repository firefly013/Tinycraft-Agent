// Vanilla 1.21.4 net.minecraft.world.level.BlockGetter#clip / #traverseBlocks,
// net.minecraft.world.phys.shapes.VoxelShape#clip and net.minecraft.world.phys.AABB#clip,
// ported to operate on WorldLike / BlockState.
//
// Notes on adaptation:
// - Vanilla ClipContext.Block maps COLLIDER to BlockState#getCollisionShape and OUTLINE to
//   BlockState#getShape (outline shape). BlockClip uses BlockState#getShapes() (prismarine-block
//   collision shapes) for `collider` and BlockState#getOutlineShapes() (the vanilla getShape
//   boxes generated per state from the 1.21.4 server jar) for `outline`; `none` ignores blocks.
//   BlockState#getInteractionShape is a separate placement-side hook and is not part of
//   ClipContext.
// - Fluid shapes are derived from the block state's `level` property/waterlogged state and the
//   fluid type of the block above, matching FlowingFluid#getShape for water/lava.
// - `hit at t == 1` (exactly at the end point) is not a hit because vanilla AABB#clip requires
//   0 < t < bestT and initializes bestT to 1.0.
// - Zero-length rays (from.equals(to)) go straight to the miss result without testing blocks;
//   vectors shorter than lengthSqr 1e-7 produce no shape hit.

import { Vec3 } from 'vec3'
import { BlockPos } from '../api/utils/BlockPos'
import { Direction } from '../api/utils/Direction'
import { BlockHitResult, MissHitResult, type HitResult } from '../api/utils/HitResult'
import { Mth } from './Mth'
import type { ClipOptions, WorldLike } from '../api/utils/WorldLike'
import type { BlockState } from './BlockState'

type Box = readonly [number, number, number, number, number, number]

// Java Float.MIN_VALUE (smallest positive nonzero float), used to seed Direction.getNearest.
const FLOAT_MIN_VALUE = 1.401298464324817e-45
// Java's VoxelShape/AABB clip epsilon/threshold literals.
const CLIP_EPSILON = 1.0e-7

function lerp (t: number, start: number, end: number): number {
  return start + t * (end - start)
}

function sign (value: number): number {
  if (value === 0.0) return 0
  return value > 0.0 ? 1 : -1
}

function frac (value: number): number {
  return value - Mth.floor(value)
}

function toBox (raw: readonly number[]): Box {
  // Both prismarine collision shapes and generated outline shapes are [x1, y1, z1, x2, y2, z2].
  return [raw[0]!, raw[1]!, raw[2]!, raw[3]!, raw[4]!, raw[5]!]
}

/**
 * Direction.getNearest(x, y, z): picks the direction whose unit vector has the largest dot
 * product with the vector; ties keep the earlier direction in enum order and non-positive dots
 * are ignored (float math like the original).
 */
function nearestDirection (delta: Vec3): Direction {
  const fx = Math.fround(delta.x)
  const fy = Math.fround(delta.y)
  const fz = Math.fround(delta.z)
  let result = Direction.NORTH
  let best = FLOAT_MIN_VALUE
  for (const direction of Direction.values()) {
    const dot = Math.fround(
      Math.fround(
        Math.fround(fx * direction.getStepX()) + Math.fround(fy * direction.getStepY())
      ) + Math.fround(fz * direction.getStepZ())
    )
    if (dot > best) {
      best = dot
      result = direction
    }
  }
  return result
}

/**
 * VoxelShape#contains for a shape represented by unit box bounds: half-open voxel intervals
 * [min, max) on every axis, matching the discrete voxel grid in vanilla.
 */
function shapeContains (boxes: readonly Box[], x: number, y: number, z: number): boolean {
  for (const box of boxes) {
    if (
      box[0] <= x && x < box[3] &&
      box[1] <= y && y < box[4] &&
      box[2] <= z && z < box[5]
    ) {
      return true
    }
  }
  return false
}

/**
 * AABB#clip for one face. Reproduces the parameter order of the decompiled helper:
 * crossing `plane` along dCoord, checking the other two coordinates stay within [min, max] +/- 1e-7,
 * and requiring 0 < t < bestT.
 */
function clipFace (
  bestT: { value: number },
  current: Direction | null,
  dCoord: number,
  dPerp1: number,
  dPerp2: number,
  plane: number,
  min1: number,
  max1: number,
  min2: number,
  max2: number,
  direction: Direction,
  startCoord: number,
  startPerp1: number,
  startPerp2: number
): Direction | null {
  const t = (plane - startCoord) / dCoord
  const hit1 = startPerp1 + t * dPerp1
  const hit2 = startPerp2 + t * dPerp2
  if (
    0.0 < t && t < bestT.value &&
    min1 - CLIP_EPSILON < hit1 && hit1 < max1 + CLIP_EPSILON &&
    min2 - CLIP_EPSILON < hit2 && hit2 < max2 + CLIP_EPSILON
  ) {
    bestT.value = t
    return direction
  }
  return current
}

/**
 * AABB.clip(Iterable<AABB>, start, end, pos) for the given local shape boxes.
 */
function clipBoxes (
  boxes: readonly Box[],
  start: Vec3,
  end: Vec3,
  pos: BlockPos,
  delta: Vec3
): BlockHitResult | null {
  const dx = delta.x
  const dy = delta.y
  const dz = delta.z
  const bestT = { value: 1.0 }
  let hitDirection: Direction | null = null
  for (const box of boxes) {
    const minX = box[0] + pos.x
    const minY = box[1] + pos.y
    const minZ = box[2] + pos.z
    const maxX = box[3] + pos.x
    const maxY = box[4] + pos.y
    const maxZ = box[5] + pos.z

    if (dx > CLIP_EPSILON) {
      hitDirection = clipFace(bestT, hitDirection, dx, dy, dz, minX, minY, maxY, minZ, maxZ, Direction.WEST, start.x, start.y, start.z)
    } else if (dx < -CLIP_EPSILON) {
      hitDirection = clipFace(bestT, hitDirection, dx, dy, dz, maxX, minY, maxY, minZ, maxZ, Direction.EAST, start.x, start.y, start.z)
    }
    if (dy > CLIP_EPSILON) {
      hitDirection = clipFace(bestT, hitDirection, dy, dz, dx, minY, minZ, maxZ, minX, maxX, Direction.DOWN, start.y, start.z, start.x)
    } else if (dy < -CLIP_EPSILON) {
      hitDirection = clipFace(bestT, hitDirection, dy, dz, dx, maxY, minZ, maxZ, minX, maxX, Direction.UP, start.y, start.z, start.x)
    }
    if (dz > CLIP_EPSILON) {
      hitDirection = clipFace(bestT, hitDirection, dz, dx, dy, minZ, minX, maxX, minY, maxY, Direction.NORTH, start.z, start.x, start.y)
    } else if (dz < -CLIP_EPSILON) {
      hitDirection = clipFace(bestT, hitDirection, dz, dx, dy, maxZ, minX, maxX, minY, maxY, Direction.SOUTH, start.z, start.x, start.y)
    }
  }
  if (hitDirection === null) {
    return null
  }
  const t = bestT.value
  return new BlockHitResult(
    new Vec3(start.x + t * dx, start.y + t * dy, start.z + t * dz),
    hitDirection,
    pos,
    false
  )
}

/**
 * VoxelShape#clip(start, end, pos) over local shape boxes.
 */
function clipShape (boxes: readonly Box[], start: Vec3, end: Vec3, pos: BlockPos, delta: Vec3): BlockHitResult | null {
  if (boxes.length === 0) {
    return null
  }
  if (delta.x * delta.x + delta.y * delta.y + delta.z * delta.z < CLIP_EPSILON) {
    return null
  }
  const vec32 = new Vec3(
    start.x + delta.x * 0.001,
    start.y + delta.y * 0.001,
    start.z + delta.z * 0.001
  )
  if (shapeContains(boxes, vec32.x - pos.x, vec32.y - pos.y, vec32.z - pos.z)) {
    return new BlockHitResult(vec32, nearestDirection(delta), pos, true)
  }
  return clipBoxes(boxes, start, end, pos, delta)
}

function sameFluidKind (a: BlockState, b: BlockState): boolean {
  const fa = a.getFluidState()
  const fb = b.getFluidState()
  if (fa.isEmpty() || fb.isEmpty()) return false
  return (fa.isWater() && fb.isWater()) || (fa.isLava() && fb.isLava())
}

function isFluidSourceBlock (state: BlockState): boolean {
  const name = state.getName()
  if (name === 'water' || name === 'lava') {
    return Number(state.getValue('level') ?? 0) === 0
  }
  // Waterlogged blocks and LiquidBlockContainer plants hold source fluid.
  return !state.getFluidState().isEmpty()
}

/**
 * FlowingFluid#getShape: source fluid is 8/9 high unless the fluid continues above (then the
 * column fills the block); flowing level L (1..7) has amount 8 - L, falling (level >= 8) has
 * amount 8. The shape is a single box the size of the fluid column.
 */
function fluidShape (world: WorldLike, state: BlockState, pos: BlockPos): readonly Box[] {
  const name = state.getName()
  let amount: number
  if (name === 'water' || name === 'lava') {
    const level = Number(state.getValue('level') ?? 0)
    if (!Number.isFinite(level) || level <= 0 || level >= 8) {
      amount = 8
    } else {
      amount = 8 - level
    }
  } else {
    // waterlogged block / water plant: source amount
    amount = 8
  }
  const above = world.getBlockState(pos.above())
  const height = sameFluidKind(state, above) ? 1.0 : amount / 9.0
  return [[0, 0, 0, 1, height, 1]]
}

function fluidShapeAt (
  world: WorldLike,
  state: BlockState,
  pos: BlockPos,
  mode: ClipOptions['fluid']
): readonly Box[] {
  if (mode === 'none') return []
  if (state.getFluidState().isEmpty()) return []
  if (mode === 'source' && !isFluidSourceBlock(state)) return []
  return fluidShape(world, state, pos)
}

/**
 * Vanilla BlockGetter#clip(ClipContext) equivalent.
 */
export function clip (world: WorldLike, start: Vec3, end: Vec3, options: ClipOptions): HitResult {
  const miss = (): HitResult => new MissHitResult(end)

  if (start.x === end.x && start.y === end.y && start.z === end.z) {
    return miss()
  }

  // traverseBlocks: test blocks from the point just before start to just past end in DDA order.
  const d0 = lerp(-1.0e-7, end.x, start.x)
  const d1 = lerp(-1.0e-7, end.y, start.y)
  const d2 = lerp(-1.0e-7, end.z, start.z)
  const d3 = lerp(-1.0e-7, start.x, end.x)
  const d4 = lerp(-1.0e-7, start.y, end.y)
  const d5 = lerp(-1.0e-7, start.z, end.z)
  let i = Mth.floor(d3)
  let j = Mth.floor(d4)
  let k = Mth.floor(d5)

  const delta = new Vec3(end.x - start.x, end.y - start.y, end.z - start.z)

  const tester = (pos: BlockPos): BlockHitResult | null => {
    const state = world.getBlockState(pos)
    let blockHit: BlockHitResult | null = null
    if (options.block !== 'none') {
      const rawShapes = options.block === 'outline' ? state.getOutlineShapes() : state.getShapes()
      if (rawShapes.length > 0) {
        blockHit = clipShape(rawShapes.map(toBox), start, end, pos, delta)
      }
    }
    const rawFluidShape = fluidShapeAt(world, state, pos, options.fluid)
    let fluidHit: BlockHitResult | null = null
    if (rawFluidShape.length > 0) {
      fluidHit = clipShape(rawFluidShape, start, end, pos, delta)
    }
    const blockDistance = blockHit === null ? Number.MAX_VALUE : start.distanceSquared(blockHit.getLocation())
    const fluidDistance = fluidHit === null ? Number.MAX_VALUE : start.distanceSquared(fluidHit.getLocation())
    // vanilla: `blockDistance <= fluidDistance ? blockHit : fluidHit`
    return blockDistance <= fluidDistance ? blockHit : fluidHit
  }

  let result = tester(new BlockPos(i, j, k))
  if (result !== null) {
    return result
  }

  const f0 = d0 - d3
  const f1 = d1 - d4
  const f2 = d2 - d5
  const stepX = sign(f0)
  const stepY = sign(f1)
  const stepZ = sign(f2)
  const tDeltaX = stepX === 0 ? Number.MAX_VALUE : stepX / f0
  const tDeltaY = stepY === 0 ? Number.MAX_VALUE : stepY / f1
  const tDeltaZ = stepZ === 0 ? Number.MAX_VALUE : stepZ / f2
  let tMaxX = tDeltaX * (stepX > 0 ? 1.0 - frac(d3) : frac(d3))
  let tMaxY = tDeltaY * (stepY > 0 ? 1.0 - frac(d4) : frac(d4))
  let tMaxZ = tDeltaZ * (stepZ > 0 ? 1.0 - frac(d5) : frac(d5))

  while (tMaxX <= 1.0 || tMaxY <= 1.0 || tMaxZ <= 1.0) {
    if (tMaxX < tMaxY) {
      if (tMaxX < tMaxZ) {
        i += stepX
        tMaxX += tDeltaX
      } else {
        k += stepZ
        tMaxZ += tDeltaZ
      }
    } else if (tMaxY < tMaxZ) {
      j += stepY
      tMaxY += tDeltaY
    } else {
      k += stepZ
      tMaxZ += tDeltaZ
    }
    result = tester(new BlockPos(i, j, k))
    if (result !== null) {
      return result
    }
  }
  return miss()
}
