import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import { RotationUtils } from '../../src/utils/RotationUtils'
import { RayTraceUtils } from '../../src/utils/RayTraceUtils'
import { VecUtils } from '../../src/utils/VecUtils'
import { clip } from '../../src/utils/BlockClip'
import { BlockState } from '../../src/utils/BlockState'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { Direction } from '../../src/api/utils/Direction'
import { Rotation } from '../../src/api/utils/Rotation'
import { BlockHitResult, HitResultType, type HitResult } from '../../src/api/utils/HitResult'
import { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import { Settings } from '../../src/api/Settings'
import type { PlayerLike } from '../../src/api/utils/PlayerLike'
import type { EntityLike } from '../../src/api/utils/EntityLike'
import type { IPlayerController } from '../../src/api/utils/IPlayerController'
import type { IWorldData } from '../../src/api/cache/IWorldData'
import type { ClipOptions, WorldLike } from '../../src/api/utils/WorldLike'
import type { IAimProcessor } from '../../src/api/behavior/look/IAimProcessor'
import type { ITickableAimProcessor } from '../../src/api/behavior/look/ITickableAimProcessor'

class MapWorld implements WorldLike {
  readonly minY = -64
  readonly height = 384

  constructor (private readonly states: Map<string, BlockState>) {}

  getState (): BlockState | null {
    return null
  }

  hasChunk (): boolean {
    return true
  }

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

const STONE = BlockState.fromName('stone')

interface FakePlayerOptions {
  x: number
  y: number
  z: number
  yaw?: number
  pitch?: number
}

class FakePlayer {
  constructor (public x: number, public y: number, public z: number, public yaw = 0, public pitch = 0) {}

  position (): Vec3 { return new Vec3(this.x, this.y, this.z) }
  getX (): number { return this.x }
  getY (): number { return this.y }
  getZ (): number { return this.z }
  getYRot (): number { return this.yaw }
  getXRot (): number { return this.pitch }
  setYRot (yaw: number): void { this.yaw = yaw }
  setXRot (pitch: number): void { this.pitch = pitch }
  getEyeHeight (pose?: string): number {
    return pose !== undefined && pose.toLowerCase() === 'crouching' ? 1.27 : 1.62
  }

  getEyePosition (_partialTicks?: number): Vec3 {
    return new Vec3(this.x, this.y + this.getEyeHeight(), this.z)
  }
}

interface FakeContextOptions {
  player?: FakePlayerOptions
  world?: MapWorld
  reach?: number
  settings?: Settings
  aimPeek?: (rotation: Rotation) => Rotation
  mouseOver?: HitResult | null
}

class FakeContext extends IPlayerContext {
  readonly fakePlayer: FakePlayer
  readonly mapWorld: MapWorld
  private readonly reach: number
  private readonly settingsObj: Settings
  private readonly mouseOverResult: HitResult | null
  aimProcessor?: () => IAimProcessor
  peekCalls = 0

  constructor (opts: FakeContextOptions = {}) {
    super()
    const p = opts.player ?? { x: 3.5, y: 0, z: 0.5 }
    this.fakePlayer = new FakePlayer(p.x, p.y, p.z, p.yaw ?? 0, p.pitch ?? 0)
    this.mapWorld = opts.world ?? new MapWorld(new Map())
    this.reach = opts.reach ?? 4.5
    this.settingsObj = opts.settings ?? new Settings()
    this.mouseOverResult = opts.mouseOver ?? null
    if (opts.aimPeek !== undefined) {
      const peek = opts.aimPeek
      const processor: IAimProcessor = {
        peekRotation: (rotation: Rotation) => {
          this.peekCalls++
          return peek(rotation)
        },
        fork: (): ITickableAimProcessor => {
          throw new Error('not used')
        }
      }
      this.aimProcessor = () => processor
    }
  }

  player (): PlayerLike {
    return this.fakePlayer as unknown as PlayerLike
  }

  playerController (): IPlayerController {
    return {
      getBlockReachDistance: () => this.reach
    } as unknown as IPlayerController
  }

  world (): WorldLike {
    return this.mapWorld
  }

  worldData (): IWorldData {
    return {} as IWorldData
  }

  objectMouseOver (): HitResult | null {
    return this.mouseOverResult
  }

  viewerPos (): BetterBlockPos {
    return new BetterBlockPos(this.fakePlayer.x, this.fakePlayer.y, this.fakePlayer.z)
  }

  entities (): Iterable<EntityLike> {
    return []
  }

  settings (): Settings {
    return this.settingsObj
  }
}

function wallWorld (): MapWorld {
  return new MapWorld(new Map([['0,0,0', STONE]]))
}

function expectRotationsClose (a: Rotation | null, b: Rotation | null, tolerance = 1e-9): void {
  expect(a).not.toBeNull()
  expect(b).not.toBeNull()
  expect(a!.getYaw()).toBeCloseTo(b!.getYaw(), 7)
  expect(a!.getPitch()).toBeCloseTo(b!.getPitch(), 7)
}

function expectRotationClose (actual: Rotation, yaw: number, pitch: number): void {
  expect(actual.getYaw()).toBeCloseTo(yaw, 9)
  expect(actual.getPitch()).toBeCloseTo(pitch, 9)
}

function angleClose (a: number, b: number, tolerance = 1e-7): void {
  const diff = Math.abs(Rotation.normalizeYaw(a) - Rotation.normalizeYaw(b))
  expect(Math.min(diff, 360 - diff)).toBeLessThan(tolerance)
}

describe('RotationUtils constants', () => {
  it('exposes the degree/radian conversion constants', () => {
    expect(RotationUtils.DEG_TO_RAD).toBeCloseTo(Math.PI / 180, 15)
    expect(RotationUtils.RAD_TO_DEG).toBeCloseTo(180 / Math.PI, 15)
    expect(RotationUtils.DEG_TO_RAD_F).toBeCloseTo(RotationUtils.DEG_TO_RAD, 7)
    expect(RotationUtils.RAD_TO_DEG_F).toBeCloseTo(RotationUtils.RAD_TO_DEG, 7)
  })
})

describe('RotationUtils.calcRotationFromVec3d', () => {
  it('calculates cardinal and vertical rotations', () => {
    const origin = new Vec3(0, 0, 0)
    expectRotationClose(RotationUtils.calcRotationFromVec3d(origin, new Vec3(0, 0, 1)), 0, 0) // south
    expectRotationClose(RotationUtils.calcRotationFromVec3d(origin, new Vec3(0, 0, -1)), 180, 0) // north
    expectRotationClose(RotationUtils.calcRotationFromVec3d(origin, new Vec3(1, 0, 0)), -90, 0) // east
    expectRotationClose(RotationUtils.calcRotationFromVec3d(origin, new Vec3(-1, 0, 0)), 90, 0) // west
    // straight up/down: atan2(+0, -0) = pi, matching Java Math.atan2
    expectRotationClose(RotationUtils.calcRotationFromVec3d(origin, new Vec3(0, 1, 0)), 180, -90) // up
    expectRotationClose(RotationUtils.calcRotationFromVec3d(origin, new Vec3(0, -1, 0)), 180, 90) // down
  })

  it('calculates the raw angle to a diagonal target', () => {
    const rotation = RotationUtils.calcRotationFromVec3d(new Vec3(0, 0, 0), new Vec3(1, 1, 1))
    // delta = orig - dest = (-1, -1, -1); yaw = atan2(-1, 1) = -45, pitch = atan2(-1, sqrt(2))
    expect(rotation.getYaw()).toBeCloseTo(-45, 9)
    expect(rotation.getPitch()).toBeCloseTo((Math.atan2(-1, Math.sqrt(2)) * 180) / Math.PI, 9)
  })

  it('wraps the target relative to the current rotation when provided', () => {
    const origin = new Vec3(0, 0, 0)
    const dest = new Vec3(0, 0, 1) // raw rotation 0, 0
    const current = new Rotation(10, 20)
    expectRotationClose(RotationUtils.calcRotationFromVec3d(origin, dest, current), 0, 0)

    const wrappedCurrent = new Rotation(170, 0)
    const wrapped = RotationUtils.calcRotationFromVec3d(origin, new Vec3(0, 0, 1), wrappedCurrent)
    expect(wrapped.getYaw()).toBeCloseTo(0, 9)
  })

  it('calcRotationFromCoords converts block positions to vec rotations', () => {
    expectRotationsClose(
      RotationUtils.calcRotationFromCoords(new BlockPos(0, 0, 0), new BlockPos(0, 0, 1)),
      new Rotation(0, 0)
    )
    expectRotationsClose(
      RotationUtils.calcRotationFromCoords(new BlockPos(0, 5, 0), new BlockPos(0, 4, 0)),
      new Rotation(180, 90)
    )
  })
})

describe('RotationUtils.wrapAnglesToRelative', () => {
  it('returns the target pitch and current yaw when yaws are already really close', () => {
    const current = new Rotation(359.995, 10)
    const target = new Rotation(0, 20)
    const wrapped = RotationUtils.wrapAnglesToRelative(current, target)
    expect(wrapped.getYaw()).toBe(359.995)
    expect(wrapped.getPitch()).toBe(20)
  })

  it('normalizes the difference and adds the current angles back', () => {
    const wrapped = RotationUtils.wrapAnglesToRelative(new Rotation(170, 0), new Rotation(-170, 10))
    expect(wrapped.getYaw()).toBeCloseTo(190, 9)
    expect(wrapped.getPitch()).toBeCloseTo(10, 9)
  })
})

describe('RotationUtils.calcLookDirectionFromRotation', () => {
  it('produces look vectors matching Minecraft yaw and pitch conventions', () => {
    const south = RotationUtils.calcLookDirectionFromRotation(new Rotation(0, 0))
    expect(south.x).toBeCloseTo(0, 9)
    expect(south.y).toBeCloseTo(0, 9)
    expect(south.z).toBeCloseTo(1, 9)

    const west = RotationUtils.calcLookDirectionFromRotation(new Rotation(90, 0))
    expect(west.x).toBeCloseTo(-1, 9)
    expect(west.y).toBeCloseTo(0, 9)
    expect(west.z).toBeCloseTo(0, 9)

    const east = RotationUtils.calcLookDirectionFromRotation(new Rotation(-90, 0))
    expect(east.x).toBeCloseTo(1, 9)
    expect(east.z).toBeCloseTo(0, 9)

    const up = RotationUtils.calcLookDirectionFromRotation(new Rotation(0, -90))
    expect(up.y).toBeCloseTo(1, 9)

    const down = RotationUtils.calcLookDirectionFromRotation(new Rotation(0, 90))
    expect(down.y).toBeCloseTo(-1, 9)
  })

  it('round-trips with calcRotationFromVec3d for arbitrary rotations', () => {
    const origin = new Vec3(0, 0, 0)
    for (const [yaw, pitch] of [[0, 0], [90, 0], [-90, 0], [180, 0], [45, -30], [-135, 60], [179, 89]] as const) {
      const rotation = new Rotation(yaw, pitch)
      const direction = RotationUtils.calcLookDirectionFromRotation(rotation)
      const back = RotationUtils.calcRotationFromVec3d(origin, direction)
      angleClose(back.getYaw(), rotation.getYaw())
      expect(back.getPitch()).toBeCloseTo(rotation.getPitch(), 7)
    }
  })

  it('calcVec3dFromRotation is a deprecated alias', () => {
    const rotation = new Rotation(37, -12)
    expect(RotationUtils.calcVec3dFromRotation(rotation)).toEqual(RotationUtils.calcLookDirectionFromRotation(rotation))
  })
})

describe('RotationUtils.reachable', () => {
  it('returns the rotation to a reachable block center', () => {
    const ctx = new FakeContext({ world: wallWorld(), reach: 4.5 })
    const pos = new BlockPos(0, 0, 0)
    const rotation = RotationUtils.reachable(ctx, pos)
    expect(rotation).not.toBeNull()

    const eye = ctx.fakePlayer.getEyePosition(1)
    const expected = RotationUtils.calcRotationFromVec3d(eye, VecUtils.calculateBlockCenter(ctx.world(), pos), ctx.playerRotations())
    expectRotationsClose(rotation, expected)
    const hit = RayTraceUtils.rayTraceTowards(ctx, rotation!, 4.5)
    expect(hit.getType()).toBe(HitResultType.BLOCK)
    expect((hit as BlockHitResult).getBlockPos().equals(pos)).toBe(true)
  })

  it('returns the same center rotation through reachableCenter and reachableOffset', () => {
    const ctx = new FakeContext({ world: wallWorld(), reach: 4.5 })
    const pos = new BlockPos(0, 0, 0)
    const center = RotationUtils.reachableCenter(ctx, pos, 4.5, false)
    const offset = RotationUtils.reachableOffset(ctx, pos, VecUtils.getBlockPosCenter(pos), 4.5, false)
    const reachable = RotationUtils.reachable(ctx, pos, 4.5, false)
    expectRotationsClose(center, offset)
    expectRotationsClose(center, reachable)
  })

  it('returns null when the block is out of reach', () => {
    const ctx = new FakeContext({ player: { x: 10.5, y: 0, z: 0.5 }, world: wallWorld(), reach: 4.5 })
    expect(RotationUtils.reachable(ctx, new BlockPos(0, 0, 0))).toBeNull()
    expect(RotationUtils.reachable(ctx, new BlockPos(0, 0, 0), 4.5)).toBeNull()
    expect(RotationUtils.reachable(ctx, new BlockPos(0, 0, 0), false)).toBeNull()
  })

  it('rejects a rotation when random looking offsets would miss the block', () => {
    // at 100 blocks, +-1.005 degrees is ~1.75 blocks sideways, outside the 1x1 target
    const world = wallWorld()
    const near = new FakeContext({ world, reach: 4.5 })
    expect(RotationUtils.reachable(near, new BlockPos(0, 0, 0))).not.toBeNull()

    const far = new FakeContext({ player: { x: 100.5, y: 0, z: 0.5 }, world, reach: 200 })
    expect(RotationUtils.reachable(far, new BlockPos(0, 0, 0), 200, false)).toBeNull()
  })

  it('uses the aim processor peekRotation hook when the context provides one', () => {
    const pos = new BlockPos(0, 0, 0)
    let calls = 0
    const ok = new FakeContext({
      world: wallWorld(),
      aimPeek: rotation => {
        calls++
        return rotation
      }
    })
    expect(RotationUtils.reachable(ok, pos)).not.toBeNull()
    expect(calls).toBeGreaterThan(0)

    const broken = new FakeContext({
      world: wallWorld(),
      aimPeek: rotation => rotation.add(new Rotation(90, 0))
    })
    expect(RotationUtils.reachable(broken, pos)).toBeNull()
  })

  it('respects remainWithExistingLookDirection when already looking at the block', () => {
    const world = wallWorld()
    const pos = new BlockPos(0, 0, 0)
    const ctx = new FakeContext({
      world,
      player: { x: 3.5, y: 0, z: 0.5, yaw: 90, pitch: 20.47 }
    })
    const exact = RotationUtils.calcRotationFromVec3d(
      ctx.fakePlayer.getEyePosition(1),
      VecUtils.calculateBlockCenter(ctx.world(), pos),
      new Rotation(0, 0)
    )
    ctx.fakePlayer.yaw = exact.getYaw()
    ctx.fakePlayer.pitch = exact.getPitch()
    ;(ctx as unknown as { mouseOverResult: HitResult | null }).mouseOverResult =
      new BlockHitResult(VecUtils.calculateBlockCenter(world, pos), Direction.WEST, pos)

    const stayed = RotationUtils.reachable(ctx, pos)
    expect(stayed).not.toBeNull()
    expect(stayed!.getYaw()).toBe(exact.getYaw())
    expect(stayed!.getPitch()).toBeCloseTo(exact.getPitch() + 0.0001, 9)

    const settings = new Settings()
    settings.remainWithExistingLookDirection.value = false
    const disabled = new FakeContext({
      world,
      player: { x: 3.5, y: 0, z: 0.5, yaw: exact.getYaw(), pitch: exact.getPitch() },
      settings
    })
    ;(disabled as unknown as { mouseOverResult: HitResult | null }).mouseOverResult =
      new BlockHitResult(VecUtils.calculateBlockCenter(world, pos), Direction.WEST, pos)
    const calculated = RotationUtils.reachable(disabled, pos)
    expect(calculated).not.toBeNull()
    expect(calculated!.getPitch()).toBeCloseTo(exact.getPitch(), 9)
  })

  it('uses the sneaking eye height when wouldSneak is true', () => {
    const world = wallWorld()
    const pos = new BlockPos(0, 0, 0)
    const ctx = new FakeContext({ world })
    const offsetPos = VecUtils.calculateBlockCenter(world, pos)
    const normal = RotationUtils.reachableOffset(ctx, pos, offsetPos, 4.5, false)
    const sneaking = RotationUtils.reachableOffset(ctx, pos, offsetPos, 4.5, true)
    expect(normal).not.toBeNull()
    expect(sneaking).not.toBeNull()

    const sneakingEye = new Vec3(3.5, 1.27, 0.5)
    const expected = RotationUtils.calcRotationFromVec3d(sneakingEye, offsetPos, ctx.playerRotations())
    expectRotationsClose(sneaking, expected)
    expect(Math.abs(sneaking!.getPitch() - normal!.getPitch())).toBeGreaterThan(0.1)
  })

  it('hits a BaseFireBlock target through its vanilla 1/16 outline plate', () => {
    const fire = BlockState.fromName('fire')
    const world = new MapWorld(new Map([['0,0,0', fire], ['0,-1,0', STONE]]))
    const ctx = new FakeContext({ player: { x: 0.5, y: 0, z: 0.5 }, world })
    const pos = new BlockPos(0, 0, 0)
    const rotation = RotationUtils.reachable(ctx, pos)
    expect(rotation).not.toBeNull()
    const hit = RayTraceUtils.rayTraceTowards(ctx, rotation!, 4.5)
    expect(hit.getType()).toBe(HitResultType.BLOCK)
    // 1.21.4 BaseFireBlock#getShape returns the 1-block-wide, 1/16-high base plate when no
    // side/up faces are set, so a downward ray hits the fire state itself above the floor.
    expect((hit as BlockHitResult).getBlockPos().equals(pos)).toBe(true)
    expect((hit as BlockHitResult).getDirection()).toBe(Direction.UP)
  })

  it('targets small outline blocks using their outline center (wheat age 0)', () => {
    const wheat = BlockState.fromName('wheat', { age: 0 })
    const world = new MapWorld(new Map([['0,0,0', wheat]]))
    const ctx = new FakeContext({ player: { x: 0.5, y: 0, z: 0.5 }, world })
    const pos = new BlockPos(0, 0, 0)
    const rotation = RotationUtils.reachable(ctx, pos)
    expect(rotation).not.toBeNull()
    const hit = RayTraceUtils.rayTraceTowards(ctx, rotation!, 4.5)
    expect(hit.getType()).toBe(HitResultType.BLOCK)
    expect((hit as BlockHitResult).getBlockPos().equals(pos)).toBe(true)
    expect((hit as BlockHitResult).getDirection()).toBe(Direction.UP)
  })

  it('uses the reach distance overloads consistently', () => {
    const ctx = new FakeContext({ world: wallWorld(), reach: 2.5 })
    // eye to block center is ~3.2 blocks away, beyond the controller reach of 2.5
    expect(RotationUtils.reachable(ctx, new BlockPos(0, 0, 0))).toBeNull()
    expect(RotationUtils.reachable(ctx, new BlockPos(0, 0, 0), false)).toBeNull()
    // explicit reach reaches it
    expect(RotationUtils.reachable(ctx, new BlockPos(0, 0, 0), 4.5)).not.toBeNull()
    expect(RotationUtils.reachable(ctx, new BlockPos(0, 0, 0), 4.5, false)).not.toBeNull()
  })

  it('aims at the visible face of a block near other blocks', () => {
    // block 0,0,0 is targeted from the west; the center ray is unobstructed
    const world = new MapWorld(new Map([['0,0,0', STONE]]))
    const ctx = new FakeContext({ player: { x: -2.5, y: 0, z: 0.5 }, world })
    const pos = new BlockPos(0, 0, 0)
    const rotation = RotationUtils.reachable(ctx, pos)
    expect(rotation).not.toBeNull()
    const hit = RayTraceUtils.rayTraceTowards(ctx, rotation!, 4.5)
    expect(hit.getType()).toBe(HitResultType.BLOCK)
    expect((hit as BlockHitResult).getBlockPos().equals(pos)).toBe(true)
    expect((hit as BlockHitResult).getDirection()).toBe(Direction.WEST)
  })
})
