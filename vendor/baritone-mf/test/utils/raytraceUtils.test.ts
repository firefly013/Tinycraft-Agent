import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import { RayTraceUtils } from '../../src/utils/RayTraceUtils'
import { RotationUtils } from '../../src/utils/RotationUtils'
import { clip } from '../../src/utils/BlockClip'
import { BlockState } from '../../src/utils/BlockState'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { Direction } from '../../src/api/utils/Direction'
import { Rotation } from '../../src/api/utils/Rotation'
import { BlockHitResult, HitResultType, MissHitResult, type HitResult } from '../../src/api/utils/HitResult'
import { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import type { PlayerLike } from '../../src/api/utils/PlayerLike'
import type { EntityLike } from '../../src/api/utils/EntityLike'
import type { IPlayerController } from '../../src/api/utils/IPlayerController'
import type { IWorldData } from '../../src/api/cache/IWorldData'
import type { ClipOptions, WorldLike } from '../../src/api/utils/WorldLike'

class MapWorld implements WorldLike {
  readonly minY = -64
  readonly height = 384

  constructor (private readonly states: Map<string, BlockState>) {}

  getState (): BlockState | null { return null }
  hasChunk (): boolean { return true }
  getBlockState (pos: BlockPos): BlockState {
    return this.states.get(`${pos.x},${pos.y},${pos.z}`) ?? BlockState.fromName('air')
  }

  getMinY (): number { return this.minY }
  getMaxY (): number { return this.minY + this.height - 1 }
  getHeight (): number { return this.height }
  isLoaded (): boolean { return true }
  clip (start: Vec3, end: Vec3, options: ClipOptions): HitResult {
    return clip(this, start, end, options)
  }
}

class FakePlayer {
  constructor (
    public x: number,
    public y: number,
    public z: number,
    public yaw = 0,
    public pitch = 0
  ) {}

  position (): Vec3 { return new Vec3(this.x, this.y, this.z) }
  getX (): number { return this.x }
  getY (): number { return this.y }
  getZ (): number { return this.z }
  getYRot (): number { return this.yaw }
  getXRot (): number { return this.pitch }
  getEyeHeight (pose?: string): number {
    return pose !== undefined && pose.toLowerCase() === 'crouching' ? 1.27 : 1.62
  }

  getEyePosition (_partialTicks?: number): Vec3 {
    return new Vec3(this.x, this.y + this.getEyeHeight(), this.z)
  }
}

class FakeContext extends IPlayerContext {
  readonly fakePlayer: FakePlayer
  constructor (private readonly mapWorld: MapWorld, player: FakePlayer) {
    super()
    this.fakePlayer = player
  }

  player (): PlayerLike { return this.fakePlayer as unknown as PlayerLike }
  playerController (): IPlayerController {
    return { getBlockReachDistance: () => 4.5 } as unknown as IPlayerController
  }

  world (): WorldLike { return this.mapWorld }
  worldData (): IWorldData { return {} as IWorldData }
  objectMouseOver (): HitResult | null { return null }
  viewerPos (): BetterBlockPos { return new BetterBlockPos(this.fakePlayer.x, this.fakePlayer.y, this.fakePlayer.z) }
  entities (): Iterable<EntityLike> { return [] }
}

const STONE = BlockState.fromName('stone')

describe('RayTraceUtils', () => {
  it('inferSneakingEyePosition uses the crouching eye height', () => {
    const player = new FakePlayer(1.5, 2, 3.5)
    const eye = RayTraceUtils.inferSneakingEyePosition(player as unknown as EntityLike)
    expect(eye.x).toBe(1.5)
    expect(eye.y).toBeCloseTo(2 + 1.27, 9)
    expect(eye.z).toBe(3.5)
  })

  it('ray traces towards a block and reports the hit face', () => {
    const world = new MapWorld(new Map([['0,0,0', STONE]]))
    const player = new FakePlayer(0.5, 0, 3.5)
    const ctx = new FakeContext(world, player)
    const rotation = RotationUtils.calcRotationFromVec3d(
      player.getEyePosition(1),
      new Vec3(0.5, 0.5, 0.5),
      new Rotation(0, 0)
    )
    const result = RayTraceUtils.rayTraceTowards(ctx, rotation, 4.5)
    expect(result.getType()).toBe(HitResultType.BLOCK)
    expect(result).toBeInstanceOf(BlockHitResult)
    const hit = result as BlockHitResult
    expect(hit.getBlockPos().equals(new BlockPos(0, 0, 0))).toBe(true)
    expect(hit.getDirection()).toBe(Direction.SOUTH)
    expect(hit.getLocation().z).toBeCloseTo(1, 6)
  })

  it('supports the explicit world + entity overload', () => {
    const world = new MapWorld(new Map([['0,0,0', STONE]]))
    const player = new FakePlayer(0.5, 0, 3.5)
    const rotation = RotationUtils.calcRotationFromVec3d(
      player.getEyePosition(1),
      new Vec3(0.5, 0.5, 0.5),
      new Rotation(0, 0)
    )
    const result = RayTraceUtils.rayTraceTowards(world, player as unknown as EntityLike, rotation, 4.5, false)
    expect(result.getType()).toBe(HitResultType.BLOCK)
    expect((result as BlockHitResult).getBlockPos().equals(new BlockPos(0, 0, 0))).toBe(true)
  })

  it('supports the upstream entity-first overload when the entity exposes its world', () => {
    const world = new MapWorld(new Map([['0,0,0', STONE]]))
    const player = new FakePlayer(0.5, 0, 3.5) as FakePlayer & { level(): WorldLike }
    player.level = () => world
    const rotation = RotationUtils.calcRotationFromVec3d(
      player.getEyePosition(1),
      new Vec3(0.5, 0.5, 0.5),
      new Rotation(0, 0)
    )
    const result = RayTraceUtils.rayTraceTowards(player, rotation, 4.5, false)
    expect(result.getType()).toBe(HitResultType.BLOCK)
    expect((result as BlockHitResult).getBlockPos().equals(new BlockPos(0, 0, 0))).toBe(true)
  })

  it('returns a miss with the ray end point when nothing is hit or out of reach', () => {
    const world = new MapWorld(new Map([['0,0,0', STONE]]))
    const player = new FakePlayer(0.5, 0, 3.5)
    const ctx = new FakeContext(world, player)
    const rotation = new Rotation(0, 0) // straight south, away from the block
    const result = RayTraceUtils.rayTraceTowards(ctx, rotation, 4.5, false)
    expect(result.getType()).toBe(HitResultType.MISS)
    expect(result).toBeInstanceOf(MissHitResult)
    const location = (result as MissHitResult).getLocation()
    expect(location).toBeDefined()
    expect(location!.x).toBeCloseTo(0.5, 9)
    expect(location!.y).toBeCloseTo(1.62, 9)
    expect(location!.z).toBeCloseTo(3.5 + 4.5, 9)

    // looking at the block but with a reach shorter than the distance
    const towardBlock = RotationUtils.calcRotationFromVec3d(
      player.getEyePosition(1),
      new Vec3(0.5, 0.5, 0.5),
      new Rotation(0, 0)
    )
    expect(RayTraceUtils.rayTraceTowards(ctx, towardBlock, 1).getType()).toBe(HitResultType.MISS)
  })

  it('ignores fluids (Fluid.NONE) and uses block outline clipping', () => {
    const water = BlockState.fromName('water')
    const world = new MapWorld(new Map([['0,0,0', water]]))
    const player = new FakePlayer(0.5, 0, 3.5)
    const ctx = new FakeContext(world, player)
    const rotation = new Rotation(180, 0) // north
    const result = RayTraceUtils.rayTraceTowards(ctx, rotation, 4.5)
    expect(result.getType()).toBe(HitResultType.MISS)
  })

  it('starts from the sneaking eye position when wouldSneak is true', () => {
    const world = new MapWorld(new Map([['0,0,0', STONE]]))
    const player = new FakePlayer(0.5, 0, 3.5)
    const ctx = new FakeContext(world, player)
    const lookAtCenter = RotationUtils.calcRotationFromVec3d(
      player.getEyePosition(1),
      new Vec3(0.5, 0.5, 0.5),
      new Rotation(0, 0)
    )
    // with the normal eye the ray hits; with sneaking eye position the y drops by 0.35,
    // so the same rotation aims lower and still hits the block face
    const sneakingHit = RayTraceUtils.rayTraceTowards(ctx, lookAtCenter, 4.5, true)
    expect(sneakingHit.getType()).toBe(HitResultType.BLOCK)
    const hit = sneakingHit as BlockHitResult
    expect(hit.getBlockPos().equals(new BlockPos(0, 0, 0))).toBe(true)
    expect(hit.getLocation().y).toBeLessThan(0.5)
  })
})
