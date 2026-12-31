import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import { VecUtils } from '../../src/utils/VecUtils'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { BlockState } from '../../src/utils/BlockState'
import type { WorldLike, ClipOptions } from '../../src/api/utils/WorldLike'
import type { HitResult } from '../../src/api/utils/HitResult'
import type { EntityLike } from '../../src/api/utils/EntityLike'
import type { PlayerLike } from '../../src/api/utils/PlayerLike'

class MapWorld implements WorldLike {
  readonly minY = -64
  readonly height = 384
  lastPos: BlockPos | null = null

  constructor (private readonly states: Map<string, BlockState>) {}

  getState (): BlockState | null {
    return null
  }

  hasChunk (): boolean {
    return true
  }

  getBlockState (pos: BlockPos): BlockState {
    this.lastPos = pos
    return this.states.get(`${pos.x},${pos.y},${pos.z}`) ?? BlockState.fromName('air')
  }

  getMinY (): number { return this.minY }
  getMaxY (): number { return this.minY + this.height - 1 }
  getHeight (): number { return this.height }
  isLoaded (): boolean { return true }
  clip (_start: Vec3, _end: Vec3, _options: ClipOptions): HitResult {
    throw new Error('not used in VecUtils tests')
  }
}

function worldWith (x: number, y: number, z: number, state: BlockState): MapWorld {
  return new MapWorld(new Map([[`${x},${y},${z}`, state]]))
}

describe('VecUtils', () => {
  it('getBlockPosCenter adds 0.5 to each coordinate', () => {
    expect(VecUtils.getBlockPosCenter(new BlockPos(2, -3, 4))).toEqual(new Vec3(2.5, -2.5, 4.5))
  })

  it('calculateBlockCenter returns the center of a full cube collision shape', () => {
    const world = worldWith(2, 3, 4, BlockState.fromName('stone'))
    expect(VecUtils.calculateBlockCenter(world, new BlockPos(2, 3, 4))).toEqual(new Vec3(2.5, 3.5, 4.5))
  })

  it('calculateBlockCenter uses the union bounds of every shape box', () => {
    const slab = worldWith(0, 0, 0, BlockState.fromName('oak_slab', { type: 'bottom' }))
    expect(VecUtils.calculateBlockCenter(slab, new BlockPos(0, 0, 0))).toEqual(new Vec3(0.5, 0.25, 0.5))

    const chest = worldWith(1, 2, 3, BlockState.fromName('chest'))
    // chest shape is [0.0625, 0, 0.0625, 0.9375, 0.875, 0.9375]
    expect(VecUtils.calculateBlockCenter(chest, new BlockPos(1, 2, 3))).toEqual(new Vec3(1.5, 2.4375, 3.5))

    const fence = worldWith(0, 0, 0, BlockState.fromName('oak_fence'))
    // fence collision shape extends to y = 1.5: union bounds are [0.375, 0, 0.375]..[0.625, 1.5, 0.625]
    expect(VecUtils.calculateBlockCenter(fence, new BlockPos(0, 0, 0))).toEqual(new Vec3(0.5, 0.75, 0.5))
  })

  it('calculateBlockCenter falls back to the block position center for empty shapes', () => {
    const air = worldWith(0, 0, 0, BlockState.fromName('air'))
    expect(VecUtils.calculateBlockCenter(air, new BlockPos(0, 0, 0))).toEqual(new Vec3(0.5, 0.5, 0.5))

    const torch = worldWith(0, 0, 0, BlockState.fromName('torch'))
    expect(VecUtils.calculateBlockCenter(torch, new BlockPos(0, 0, 0))).toEqual(new Vec3(0.5, 0.5, 0.5))
  })

  it('calculateBlockCenter converts BetterBlockPos to a plain BlockPos before lookup', () => {
    const world = worldWith(2, 3, 4, BlockState.fromName('stone'))
    expect(VecUtils.calculateBlockCenter(world, new BetterBlockPos(2, 3, 4))).toEqual(new Vec3(2.5, 3.5, 4.5))
    expect(world.lastPos).toBeInstanceOf(BlockPos)
    expect(world.lastPos).not.toBeInstanceOf(BetterBlockPos)
  })

  it('distanceToCenter measures to the assumed center of the block', () => {
    const pos = new BlockPos(0, 0, 0)
    expect(VecUtils.distanceToCenter(pos, 0.5, 0.5, 0.5)).toBe(0)
    expect(VecUtils.distanceToCenter(pos, 0, 0, 0)).toBeCloseTo(Math.sqrt(0.75), 12)
    expect(VecUtils.distanceToCenter(pos, 1.5, 0.5, 0.5)).toBe(1)
    expect(VecUtils.distanceToCenter(new BlockPos(2, -1, 4), 2.5, -0.5, 4.5)).toBe(0)
  })

  it('entity distance helpers accept both EntityLike position properties and PlayerLike position methods', () => {
    const pos = new BlockPos(0, 5, 0)
    const entityLike = {
      position: new Vec3(1.5, 5.5, 0.5)
    } as EntityLike
    const playerLike = {
      position: () => new Vec3(1.5, 0.5, 0.5)
    } as PlayerLike

    expect(VecUtils.entityDistanceToCenter(entityLike, pos)).toBe(1)
    expect(VecUtils.entityDistanceToCenter(playerLike, pos)).toBeCloseTo(Math.sqrt(1 + 25), 12)
    expect(VecUtils.entityFlatDistanceToCenter(entityLike, pos)).toBe(1)
    expect(VecUtils.entityFlatDistanceToCenter(playerLike, pos)).toBe(1)
  })
})
