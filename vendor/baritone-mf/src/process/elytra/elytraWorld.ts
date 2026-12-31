// Adapter helpers shared by ElytraProcess / ElytraBehavior / BuildLimitPathFinder:
// dimension lookup, loaded chunk snapshots, and the vanilla MOTION_BLOCKING heightmap query.

import { BlockState } from '../../utils/BlockState'
import { dimensionInfoFor, type DimensionInfo, type DimensionName } from '../../cache/DimensionInfo'
import { getChunkSnapshot, snapshotIsEmpty } from './elytraChunks'
import type { IPlayerContext } from '../../api/utils/IPlayerContext'
import type { WorldLike } from '../../api/utils/WorldLike'

export interface Vec3Like {
  readonly x: number
  readonly y: number
  readonly z: number
}

/** Structural Vec3 check so overloads work across duplicate vec3 module copies. */
export function isVec3Like (value: unknown): value is Vec3Like {
  if (value === null || typeof value !== 'object') {
    return false
  }
  const v = value as Record<string, unknown>
  return typeof v.x === 'number' && typeof v.y === 'number' && typeof v.z === 'number'
}

/** Java (int) cast of a double: truncates toward zero, NaN -> 0, clamps to int32. */
export function javaInt (value: number): number {
  if (Number.isNaN(value)) {
    return 0
  }
  if (value >= 2147483647) {
    return 2147483647
  }
  if (value <= -2147483648) {
    return -2147483648
  }
  return Math.trunc(value)
}

export function worldHeightOf (world: WorldLike): number {
  const height = world.getHeight()
  if (!Number.isFinite(height)) {
    throw new Error('WorldLike.getHeight() did not return a finite height')
  }
  return height
}

/**
 * Upstream `ctx.world().dimension()` / `dimensionType().minY()` / `.height()` / `.hasCeiling()`.
 * The per-bot WorldData carries DimensionInfo; WorldLike's optional dimensionType() is a fallback.
 */
export function getDimensionInfo (ctx: IPlayerContext): DimensionInfo {
  const worldData = ctx.worldData() as { dimension?: DimensionInfo } | null
  if (worldData !== null && worldData !== undefined && worldData.dimension !== undefined) {
    return worldData.dimension
  }
  const world = ctx.world() as WorldLike & {
    dimension?(): string
    dimensionType?(): { ultraWarm(): boolean }
  }
  const minY = world.getMinY()
  if (typeof world.dimension === 'function') {
    const raw = world.dimension()
    const name = raw.replace(/^minecraft:/, '').replace(/^the_/, '') as DimensionName
    if (name === 'overworld' || name === 'nether' || name === 'end') {
      return dimensionInfoFor(name, { minY })
    }
  }
  if (world.dimensionType !== undefined) {
    const ultraWarm = world.dimensionType().ultraWarm()
    const height = worldHeightOf(world)
    const name: DimensionName = ultraWarm ? 'nether' : (height === 256 ? 'end' : 'overworld')
    return dimensionInfoFor(name, { minY })
  }
  throw new Error(
    'Cannot determine dimension: provide WorldData.dimension or WorldLike#dimension()/dimensionType()'
  )
}

export function getChunkSnapshotAt (world: WorldLike, chunkX: number, chunkZ: number) {
  return getChunkSnapshot(world, chunkX, chunkZ)
}

export function isChunkSnapshotEmpty (snapshot: { states: Uint16Array }): boolean {
  return snapshotIsEmpty(snapshot as Parameters<typeof snapshotIsEmpty>[0])
}

/** Vanilla Heightmap.Types.MOTION_BLOCKING predicate. */
export function isMotionBlockingState (state: BlockState): boolean {
  if (state.isAir()) {
    return false
  }
  if (!state.getFluidState().isEmpty()) {
    return true
  }
  const shapes = state.getShapes()
  for (const box of shapes) {
    if (box.length !== 6) {
      continue
    }
    if (box[0]! < box[3]! && box[1]! < box[4]! && box[2]! < box[5]!) {
      return true
    }
  }
  return false
}

/**
 * Loaded chunk heightmap query equivalent to
 * `world.getHeight(Heightmap.Types.MOTION_BLOCKING, x, z)`: the y of the first non-motion-blocking
 * block above the highest motion-blocking block (minY when the column is empty/unloaded).
 */
export function getHeightMotionBlocking (world: WorldLike, x: number, z: number): number {
  if (!world.hasChunk(x >> 4, z >> 4)) {
    return world.getMinY()
  }
  const minY = world.getMinY()
  const maxY = world.getMaxY()
  for (let y = maxY; y >= minY; y--) {
    const state = world.getState(x, y, z)
    if (state !== null && isMotionBlockingState(state)) {
      return y + 1
    }
  }
  return minY
}
