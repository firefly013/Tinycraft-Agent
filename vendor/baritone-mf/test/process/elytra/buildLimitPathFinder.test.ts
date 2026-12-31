import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import { Settings } from '../../../src/api/Settings'
import { IPlayerContext } from '../../../src/api/utils/IPlayerContext'
import { BetterBlockPos } from '../../../src/api/utils/BetterBlockPos'
import { BlockPos } from '../../../src/api/utils/BlockPos'
import { BlockState } from '../../../src/utils/BlockState'
import { MissHitResult, type HitResult } from '../../../src/api/utils/HitResult'
import { NETHER } from '../../../src/cache/DimensionInfo'
import { BuildLimitPathFinder } from '../../../src/process/elytra/BuildLimitPathFinder'
import { UnpackedSegment } from '../../../src/process/elytra/UnpackedSegment'
import type { WorldLike } from '../../../src/api/utils/WorldLike'
import type { NetherPathfinderContext } from '../../../src/process/elytra/NetherPathfinderContext'
import type { PlayerLike } from '../../../src/api/utils/PlayerLike'
import type { IPlayerController } from '../../../src/api/utils/IPlayerController'
import type { IWorldData } from '../../../src/api/cache/IWorldData'
import type { WorldBorderLike } from '../../../src/api/utils/WorldBorderLike'
import type { BlockChangeEvent } from '../../../src/api/event/events/BlockChangeEvent'
import type { ChunkSnapshot } from '../../../src/utils/WorldView'

const AIR = BlockState.fromName('air')
const STONE = BlockState.fromName('stone')

class FlatWorld implements WorldLike {
  readonly minY = 0
  readonly height = 256
  private readonly blocks = new Map<string, BlockState>()
  private readonly loaded = new Set<string>()

  load (cx: number, cz: number): void {
    this.loaded.add(`${cx},${cz}`)
  }

  setBlock (x: number, y: number, z: number, state: BlockState): void {
    this.blocks.set(`${x},${y},${z}`, state)
  }

  getState (x: number, y: number, z: number): BlockState | null {
    if (!this.hasChunk(x >> 4, z >> 4)) return null
    return this.blocks.get(`${x},${y},${z}`) ?? AIR
  }

  hasChunk (cx: number, cz: number): boolean { return this.loaded.has(`${cx},${cz}`) }
  getBlockState (pos: BlockPos): BlockState { return this.getState(pos.x, pos.y, pos.z) ?? AIR }
  getMinY (): number { return 0 }
  getMaxY (): number { return 255 }
  getHeight (): number { return 256 }
  isLoaded (x: number, z: number): boolean { return this.hasChunk(x >> 4, z >> 4) }
  clip (): HitResult { return new MissHitResult() }
  getChunk (cx: number, cz: number): ChunkSnapshot | null {
    return null
  }
}

class FakeNetherCtx {
  maxHeight = 256
  calls: Array<{ src: BlockPos; dst: BlockPos }> = []
  responder: (src: BlockPos, dst: BlockPos) => UnpackedSegment = () =>
    new UnpackedSegment([new BetterBlockPos(0, 0, 0)], true)

  getMaxHeight (): number { return this.maxHeight }

  async pathFindAsync (src: BlockPos, dst: BlockPos): Promise<UnpackedSegment> {
    this.calls.push({ src, dst })
    return this.responder(src, dst)
  }
}

function makeCtx (world: FlatWorld, settings: Settings): IPlayerContext {
  const player = {
    position: () => new Vec3(0.5, 64, 0.5),
    getEyeHeight: () => 1.62,
    getYRot: () => 0,
    getXRot: () => 0
  } as unknown as PlayerLike
  const worldData = {} as IWorldData
  class Ctx extends IPlayerContext {
    player (): PlayerLike { return player }
    playerController (): IPlayerController { return {} as IPlayerController }
    world (): WorldLike { return world }
    worldData (): IWorldData { return worldData }
    objectMouseOver (): HitResult | null { return null }
    viewerPos (): BetterBlockPos { return new BetterBlockPos(0, 64, 0) }
    entities (): Iterable<never> { return [] }
    settings (): Settings { return settings }
  }
  return new Ctx()
}

function makeFinder (options: {
  settings?: Settings
  maxHeight?: number
  world?: FlatWorld
} = {}) {
  const settings = options.settings ?? new Settings()
  const world = options.world ?? new FlatWorld()
  const ctx = makeCtx(world, settings)
  const nether = new FakeNetherCtx()
  if (options.maxHeight !== undefined) nether.maxHeight = options.maxHeight
  const finder = new BuildLimitPathFinder(ctx, nether as unknown as NetherPathfinderContext)
  return { finder, world, settings, nether, ctx }
}

function allCoords (positions: BetterBlockPos[]): Array<[number, number, number]> {
  return positions.map(pos => [pos.x, pos.y, pos.z])
}

describe('BuildLimitPathFinder', () => {
  it('validates constructor arguments and computes the flight level', () => {
    const settings = new Settings()
    const world = new FlatWorld()
    const ctx = makeCtx(world, settings)
    expect(() => new BuildLimitPathFinder(null as unknown as IPlayerContext, new FakeNetherCtx() as unknown as NetherPathfinderContext))
      .toThrow('IPlayerContext cannot be null')
    expect(() => new BuildLimitPathFinder(ctx, null as unknown as NetherPathfinderContext))
      .toThrow('NetherPathfinderContext cannot be null')
    const tooShort = new FakeNetherCtx()
    tooShort.maxHeight = 128
    expect(() => new BuildLimitPathFinder(ctx, tooShort as unknown as NetherPathfinderContext))
      .toThrow('Nether pathfinder max height is below world build limit, cannot proceed')

    const exactLimit = new FakeNetherCtx()
    exactLimit.maxHeight = 255 // nether pathfinder reaches world.getMaxY() (inclusive 255)
    expect(() => new BuildLimitPathFinder(ctx, exactLimit as unknown as NetherPathfinderContext)).not.toThrow()

    const nether = new FakeNetherCtx()
    const finder = new BuildLimitPathFinder(ctx, nether as unknown as NetherPathfinderContext)
    expect(finder.flightLevel).toBe(271) // world.getMaxY() (inclusive 255) + 16
  })

  it('generates direct paths at the flight level with step size and buffer distance', () => {
    const { finder } = makeFinder()
    const start = new BetterBlockPos(0, 64, 0)
    const dest = new BetterBlockPos(64, 80, 0)

    const full = finder.generateDirectPath(start, dest, 0, 500)
    expect(full.second()).toBe(true)
    expect(allCoords(full.first())).toEqual([[0, 271, 0], [32, 271, 0], [64, 271, 0]])

    const buffered = finder.generateDirectPath(start, dest, 40, 500)
    expect(buffered.second()).toBe(true)
    expect(allCoords(buffered.first())).toEqual([[0, 271, 0], [32, 271, 0]])

    const limited = finder.generateDirectPath(start, dest, 0, 2)
    expect(limited.second()).toBe(false)
    expect(limited.first()).toHaveLength(2)
    expect(limited.first()[1]).toEqual(new BetterBlockPos(32, 271, 0))

    const atDest = finder.generateDirectPath(new BetterBlockPos(5, 271, 5), new BetterBlockPos(5, 64, 5), 0, 500)
    expect(atDest.second()).toBe(true)
    expect(allCoords(atDest.first())).toEqual([[5, 271, 5]])

    const diagonal = finder.generateDirectPath(new BetterBlockPos(0, 271, 0), new BetterBlockPos(30, 271, 40), 0, 500)
    expect(diagonal.second()).toBe(true)
    expect(diagonal.first()[diagonal.first().length - 1]).toEqual(new BetterBlockPos(30, 271, 40))
  })

  it('generates transition up/down points when the sky column is clear', () => {
    const { finder, world } = makeFinder()
    world.load(0, 0)
    const up = finder.generateTransitionUp(new BetterBlockPos(0, 64, 0), new BetterBlockPos(64, 64, 0))
    expect(up.second()).toBe(true)
    expect(allCoords(up.first())).toEqual([[24, 271, 8]])

    const down = finder.generateTransitionDown(new BetterBlockPos(0, 100, 0))
    expect(down.second()).toBe(true)
    expect(allCoords(down.first())).toEqual([[8, 247, 8]])

    // A block above the y level makes the sky not clear.
    world.setBlock(8, 70, 8, STONE)
    expect(finder.isSkyClear({ x: 0, z: 0 } as never, 64)).toBe(false)
    expect(finder.generateTransitionUp(new BetterBlockPos(0, 64, 0), new BetterBlockPos(64, 64, 0)).second()).toBe(false)
    expect(finder.isSkyClear({ x: 1, z: 1 } as never, 64)).toBe(false) // unloaded chunk
    expect(finder.isSkyClear({ x: 0, z: 0 } as never, 71)).toBe(true)
  })

  it('returns a direct path when both endpoints are above supported height', async () => {
    const { finder, nether } = makeFinder()
    const src = new BlockPos(0, 255, 0)
    const dst = new BlockPos(64, 270, 0)
    const seg = await finder.pathFindAsync(src, dst)
    expect(seg.isFinished()).toBe(true)
    expect(seg.collect().map(p => [p.x, p.y, p.z])).toEqual([[0, 271, 0], [32, 271, 0], [64, 271, 0]])
    expect(nether.calls).toHaveLength(0)
  })

  it('delegates short paths to the nether pathfinder', async () => {
    const { finder, nether } = makeFinder()
    const marker = new UnpackedSegment([new BetterBlockPos(1, 64, 1)], false)
    nether.responder = () => marker
    const src = new BlockPos(0, 64, 0)
    const dst = new BlockPos(10, 64, 0)
    const seg = await finder.pathFindAsync(src, dst)
    expect(nether.calls).toHaveLength(1)
    expect(nether.calls[0]!.src).toEqual(src)
    expect(nether.calls[0]!.dst).toEqual(dst)
    expect(seg.collect()).toEqual([new BetterBlockPos(1, 64, 1)])
    expect(seg.isFinished()).toBe(false)
  })

  it('transitions up for a far below destination and stops short of it', async () => {
    const settings = new Settings()
    settings.elytraLongDistanceThreshold.value = 32
    const world = new FlatWorld()
    world.load(0, 0)
    const { finder, nether } = makeFinder({ settings, world })
    const seg = await finder.pathFindAsync(new BlockPos(0, 64, 0), new BlockPos(100, 64, 0))
    expect(nether.calls).toHaveLength(0)
    expect(seg.isFinished()).toBe(false)
    const path = seg.collect()
    expect(path[0]).toEqual(new BetterBlockPos(24, 271, 8))
    expect(path.every(pos => pos.y === 271)).toBe(true) // no 271 -> 272 step after transition-up
    expect(path[path.length - 1]!.y).toBe(271)
    expect(path[path.length - 1]!.x).toBeLessThan(100)
  })

  it('navigates partially when the up transition is blocked on a long trip', async () => {
    const settings = new Settings()
    settings.elytraLongDistanceThreshold.value = 40
    const world = new FlatWorld()
    world.load(0, 0)
    const { finder, nether } = makeFinder({ settings, world })
    world.setBlock(8, 70, 8, STONE)

    nether.responder = () => new UnpackedSegment([new BetterBlockPos(1, 255, 1)], true)
    const seg = await finder.pathFindAsync(new BlockPos(0, 64, 0), new BlockPos(100, 64, 0))
    expect(nether.calls).toHaveLength(1)
    expect(nether.calls[0]!.dst).toEqual(new BlockPos(20, 255, 0))
    expect(seg.isFinished()).toBe(false)
    expect(seg.collect()).toEqual([new BetterBlockPos(1, 255, 1)])
  })

  it('builds a direct path when above build limit and the destination is below on a long trip', async () => {
    const settings = new Settings()
    settings.elytraLongDistanceThreshold.value = 32
    const world = new FlatWorld()
    world.load(0, 0)
    const { finder } = makeFinder({ settings, world })
    const seg = await finder.pathFindAsync(new BlockPos(0, 270, 0), new BlockPos(100, 64, 0))
    expect(seg.isFinished()).toBe(false)
    const path = seg.collect()
    expect(path[0]).toEqual(new BetterBlockPos(0, 271, 0))
    expect(path[path.length - 1]!.y).toBe(271)
    expect(path[path.length - 1]!.x).toBe(96)
  })

  it('transitions down successfully and pathfinds from the transition point', async () => {
    const { finder, nether, world } = makeFinder()
    world.load(0, 0)
    const last = new BetterBlockPos(9, 64, 9)
    const finalSeg = new UnpackedSegment([last], true)
    nether.responder = () => finalSeg
    const seg = await finder.pathFindAsync(new BlockPos(0, 255, 0), new BlockPos(5, 64, 0))
    expect(nether.calls).toHaveLength(1)
    expect(nether.calls[0]!.src).toEqual(new BetterBlockPos(8, 247, 8))
    expect(seg.collect()).toEqual([new BetterBlockPos(8, 247, 8), last])
    expect(seg.isFinished()).toBe(true)
  })

  it('falls back to a two-point direct path when transition down is blocked', async () => {
    const { finder, world } = makeFinder()
    world.load(0, 0)
    world.setBlock(8, 240, 8, STONE) // blocks isSkyClear at netherMaxHeight - 16 (239)
    const seg = await finder.pathFindAsync(new BlockPos(0, 255, 0), new BetterBlockPos(2, 64, 0))
    expect(seg.isFinished()).toBe(true)
    const path = seg.collect()
    expect(path[0]).toEqual(new BetterBlockPos(0, 271, 0))
    expect(path[path.length - 1]!.y).toBe(271)
  })

  it('transitions up when only the destination is above supported height', async () => {
    const { finder, nether, world } = makeFinder()
    world.load(0, 0)
    const dst = new BlockPos(64, 270, 0)
    const seg = await finder.pathFindAsync(new BlockPos(0, 64, 0), dst)
    expect(nether.calls).toHaveLength(0)
    expect(seg.isFinished()).toBe(true)
    const path = seg.collect()
    expect(path[0]).toEqual(new BetterBlockPos(24, 271, 8))
    expect(path[path.length - 1]).toEqual(new BetterBlockPos(64, 271, 0))

    // When transition up fails, delegate to pathfinding at the nether max height.
    const world2 = new FlatWorld()
    world2.load(0, 0)
    world2.setBlock(8, 70, 8, STONE)
    const second = makeFinder({ world: world2 })
    second.nether.responder = () => new UnpackedSegment([new BetterBlockPos(3, 255, 3)], true)
    const seg2 = await second.finder.pathFindAsync(new BlockPos(0, 64, 0), dst)
    expect(second.nether.calls).toHaveLength(1)
    expect(second.nether.calls[0]!.dst).toEqual(new BetterBlockPos(64, 255, 0))
    expect(seg2.isFinished()).toBe(true)
  })
})
