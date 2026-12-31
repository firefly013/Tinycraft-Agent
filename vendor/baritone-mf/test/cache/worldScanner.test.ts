import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import { FasterWorldScanner } from '../../src/cache/FasterWorldScanner'
import { WorldScanner } from '../../src/cache/WorldScanner'
import { BlockOptionalMeta } from '../../src/api/utils/BlockOptionalMeta'
import { BlockOptionalMetaLookup } from '../../src/api/utils/BlockOptionalMetaLookup'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { BlockState } from '../../src/utils/BlockState'
import { stateIndex, type ChunkSnapshot, type LoadedChunkSource } from '../../src/utils/WorldView'
import { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import { MissHitResult, type HitResult } from '../../src/api/utils/HitResult'
import type { ClipOptions, WorldLike } from '../../src/api/utils/WorldLike'
import type { PlayerLike } from '../../src/api/utils/PlayerLike'
import type { IPlayerController } from '../../src/api/utils/IPlayerController'
import type { IWorldData } from '../../src/api/cache/IWorldData'
import type { ICachedWorld } from '../../src/api/cache/ICachedWorld'
import type { IWaypointCollection } from '../../src/api/cache/IWaypointCollection'
import type { EntityLike } from '../../src/api/utils/EntityLike'

const AIR = BlockState.fromName('air')
const STONE = BlockState.fromName('stone')

function chunkKey (chunkX: number, chunkZ: number): string {
  return `${chunkX},${chunkZ}`
}

class ScannerWorld implements WorldLike, LoadedChunkSource {
  readonly minY: number
  readonly height: number
  private readonly blocks = new Map<string, BlockState>()
  private readonly loaded = new Set<string>()

  constructor (opts: { minY?: number; height?: number } = {}) {
    this.minY = opts.minY ?? 0
    this.height = opts.height ?? 32
  }

  set (x: number, y: number, z: number, state: BlockState): this {
    this.blocks.set(`${x},${y},${z}`, state)
    return this
  }

  loadChunk (chunkX: number, chunkZ: number): this {
    this.loaded.add(chunkKey(chunkX, chunkZ))
    return this
  }

  loadSquare (radius: number): this {
    for (let x = -radius; x <= radius; x++) {
      for (let z = -radius; z <= radius; z++) {
        this.loaded.add(chunkKey(x, z))
      }
    }
    return this
  }

  getState (x: number, y: number, z: number): BlockState | null {
    if (y < this.minY || y >= this.minY + this.height) return null
    if (!this.hasChunk(x >> 4, z >> 4)) return null
    return this.blocks.get(`${x},${y},${z}`) ?? AIR
  }

  hasChunk (chunkX: number, chunkZ: number): boolean {
    return this.loaded.has(chunkKey(chunkX, chunkZ))
  }

  getBlockState (pos: BlockPos): BlockState {
    return this.getState(pos.x, pos.y, pos.z) ?? AIR
  }

  getMinY (): number { return this.minY }
  getMaxY (): number { return this.minY + this.height - 1 }
  getHeight (): number { return this.height }
  isLoaded (x: number, z: number): boolean { return this.hasChunk(x >> 4, z >> 4) }
  clip (_start: Vec3, _end: Vec3, _options: ClipOptions): HitResult { return new MissHitResult() }
  dimensionType (): { ultraWarm(): boolean } { return { ultraWarm: () => false } }
}

class SnapshotWorld extends ScannerWorld {
  private readonly snapshots = new Map<string, ChunkSnapshot>()

  setSnapshot (snapshot: ChunkSnapshot): this {
    this.loadChunk(snapshot.chunkX, snapshot.chunkZ)
    this.snapshots.set(chunkKey(snapshot.chunkX, snapshot.chunkZ), snapshot)
    return this
  }

  getChunk (chunkX: number, chunkZ: number): ChunkSnapshot | null {
    return this.snapshots.get(chunkKey(chunkX, chunkZ)) ?? null
  }
}

interface ScannerTestContext {
  ctx: IPlayerContext
  queued: ChunkSnapshot[]
}

function makeContext (world: ScannerWorld, feet: BetterBlockPos): ScannerTestContext {
  const queued: ChunkSnapshot[] = []
  const cachedWorld: ICachedWorld = {
    getRegion: () => null,
    queueForPacking: (chunk) => { queued.push(chunk) },
    isCached: () => false,
    getLocationsOf: () => [],
    reloadAllFromDisk: () => {},
    save: () => {}
  }
  const waypoints: IWaypointCollection = {
    addWaypoint: () => {},
    removeWaypoint: () => {},
    getMostRecentByTag: () => null,
    getByTag: () => new Set(),
    getAllWaypoints: () => new Set()
  }
  const worldData: IWorldData = {
    getCachedWorld: () => cachedWorld,
    getWaypoints: () => waypoints
  }
  const player = {
    position: () => new Vec3(feet.x + 0.5, feet.y, feet.z + 0.5)
  } as unknown as PlayerLike
  const controller = {} as IPlayerController
  class Ctx extends IPlayerContext {
    player (): PlayerLike { return player }
    playerController (): IPlayerController { return controller }
    world (): WorldLike { return world }
    worldData (): IWorldData { return worldData }
    objectMouseOver (): HitResult | null { return null }
    viewerPos (): BetterBlockPos { return feet }
    entities (): Iterable<EntityLike> { return [] }
  }
  return { ctx: new Ctx(), queued }
}

describe('FasterWorldScanner', () => {
  it('orders chunks with the upstream spiral getChunkRange', () => {
    expect(FasterWorldScanner.getChunkRange(0, 0, 1)).toEqual([{ x: 0, z: 0 }])
    expect(FasterWorldScanner.getChunkRange(0, 0, 2)).toEqual([
      { x: 0, z: 0 },
      { x: 0, z: -1 },
      { x: 0, z: 1 },
      { x: -1, z: 0 },
      { x: 1, z: 0 },
      { x: -1, z: -1 },
      { x: 1, z: -1 },
      { x: -1, z: 1 },
      { x: 1, z: 1 }
    ])
    expect(FasterWorldScanner.INSTANCE).toBeInstanceOf(FasterWorldScanner)
  })

  it('scans loaded chunks in chunk-range order and skips unloaded chunks', () => {
    const world = new ScannerWorld()
      .loadChunk(0, 0)
      .loadChunk(0, -1)
      .loadChunk(1, 0)
      .set(5, 5, 5, STONE)
      .set(1, 5, -1, STONE)
      .set(17, 5, 5, STONE)
      .set(33, 5, 5, STONE) // chunk (2,0), not loaded
    const { ctx } = makeContext(world, new BetterBlockPos(8, 5, 8))
    const filter = new BlockOptionalMetaLookup(new BlockOptionalMeta('stone'))
    const res = FasterWorldScanner.INSTANCE.scanChunkRadius(ctx, filter, -1, 10, 3)
    expect(res.map(p => [p.x, p.y, p.z])).toEqual([
      [5, 5, 5],
      [1, 5, -1],
      [17, 5, 5]
    ])
    expect(FasterWorldScanner.INSTANCE.scanChunk(ctx, filter, { x: 2, z: 0 }, -1, 10)).toEqual([])
  })

  it('respects maxSearchRadius in chunks and yLevelThreshold is not used (upstream)', () => {
    const world = new ScannerWorld()
      .loadChunk(0, 0)
      .loadChunk(-1, 0)
      .set(5, 5, 5, STONE)
      .set(-1, 29, 5, STONE) // chunk (-1,0), section 1
    const { ctx } = makeContext(world, new BetterBlockPos(8, 5, 8))
    const filter = new BlockOptionalMetaLookup(new BlockOptionalMeta('stone'))

    // radius 1: only the center chunk (getChunkRange adds i < chunkRadius)
    const radiusOne = FasterWorldScanner.INSTANCE.scanChunkRadius(ctx, filter, -1, 10, 1)
    expect(radiusOne.map(p => [p.x, p.y, p.z])).toEqual([[5, 5, 5]])

    const radiusTwo = FasterWorldScanner.INSTANCE.scanChunkRadius(ctx, filter, -1, 10, 2)
    expect(radiusTwo).toHaveLength(2)

    // yLevelThreshold is accepted but ignored by FasterWorldScanner
    const ignored = FasterWorldScanner.INSTANCE.scanChunk(ctx, filter, { x: 0, z: 0 }, -1, 0)
    expect(ignored).toHaveLength(1)

    expect(() => FasterWorldScanner.INSTANCE.scanChunkRadius(ctx, filter, 10, 10, -1)).toThrow('chunkRange must be >= 0')
  })

  it('caps results at max, per chunk and overall', () => {
    const world = new ScannerWorld()
      .loadChunk(0, 0)
      .set(1, 5, 1, STONE)
      .set(2, 5, 2, STONE)
      .set(3, 5, 3, STONE)
    const { ctx } = makeContext(world, new BetterBlockPos(8, 5, 8))
    const filter = new BlockOptionalMetaLookup(new BlockOptionalMeta('stone'))

    expect(FasterWorldScanner.INSTANCE.scanChunkRadius(ctx, filter, 2, 10, 2).map(p => p.x)).toEqual([1, 2])
    expect(FasterWorldScanner.INSTANCE.scanChunkRadius(ctx, filter, 0, 10, 2)).toEqual([])
    expect(FasterWorldScanner.INSTANCE.scanChunk(ctx, filter, { x: 0, z: 0 }, 1, 10).map(p => p.x)).toEqual([1])
    expect(FasterWorldScanner.INSTANCE.scanChunk(ctx, filter, { x: 0, z: 0 }, 0, 10)).toEqual([])
    expect(FasterWorldScanner.INSTANCE.scanChunk(ctx, filter, { x: 0, z: 0 }, -1, 10).map(p => p.x)).toEqual([1, 2, 3])
  })

  it('visits sections outward from the player (j then i order)', () => {
    const world = new ScannerWorld({ minY: 0, height: 64 })
      .loadChunk(0, 0)
      .set(1, 18, 1, STONE) // section 1 (player section)
      .set(1, 5, 1, STONE) // section 0
      .set(1, 40, 1, STONE) // section 2
    const { ctx } = makeContext(world, new BetterBlockPos(8, 20, 8))
    const filter = new BlockOptionalMetaLookup(new BlockOptionalMeta('stone'))
    const res = FasterWorldScanner.INSTANCE.scanChunk(ctx, filter, { x: 0, z: 0 }, 2, 10)
    expect(res.map(p => p.y)).toEqual([18, 5])
  })

  it('repack queues non-empty loaded chunks in range and passes full snapshots', () => {
    const world = new ScannerWorld({ minY: 0, height: 32 })
      .loadChunk(0, 0)
      .loadChunk(1, 0) // loaded but empty, must be skipped
      .loadChunk(2, 0)
      .set(2, 5, 3, STONE)
      .set(33, 5, 1, STONE)
    const { ctx, queued } = makeContext(world, new BetterBlockPos(8, 5, 8))

    expect(FasterWorldScanner.INSTANCE.repack(ctx, 1)).toBe(1)
    expect(queued).toHaveLength(1)
    const snapshot = queued[0]!
    expect(snapshot.chunkX).toBe(0)
    expect(snapshot.chunkZ).toBe(0)
    expect(snapshot.minY).toBe(0)
    expect(snapshot.height).toBe(32)
    expect(snapshot.states[stateIndex(0, 2, 5, 3)]).toBe(STONE.stateId)

    // default range is 40 and includes the chunk at (2,0)
    queued.length = 0
    expect(FasterWorldScanner.INSTANCE.repack(ctx)).toBe(2)
    expect(queued.map(s => [s.chunkX, s.chunkZ])).toEqual([[0, 0], [2, 0]])
  })

  it('scans ChunkSnapshot state ids without calling world.getState', () => {
    class SnapshotOnlyWorld extends SnapshotWorld {
      getStateCalls = 0
      override getState (x: number, y: number, z: number): BlockState | null {
        this.getStateCalls++
        throw new Error(`unexpected getState(${x},${y},${z})`)
      }

      // IPlayerContext.playerFeet() probes world.getBlockState for slabs; keep that path off getState.
      override getBlockState (): BlockState {
        return AIR
      }
    }
    const snapshot: ChunkSnapshot = {
      chunkX: 0,
      chunkZ: 0,
      minY: 0,
      height: 32,
      states: new Uint16Array(256 * 32)
    }
    snapshot.states[stateIndex(0, 5, 5, 5)] = STONE.stateId
    const world = new SnapshotOnlyWorld({ minY: 0, height: 32 }).setSnapshot(snapshot)
    const { ctx, queued } = makeContext(world, new BetterBlockPos(8, 5, 8))
    const filter = new BlockOptionalMetaLookup(new BlockOptionalMeta('stone'))
    const viaChunk = FasterWorldScanner.INSTANCE.scanChunk(ctx, filter, { x: 0, z: 0 }, 10, 10)
    expect(viaChunk.map(p => [p.x, p.y, p.z])).toEqual([[5, 5, 5]])
    const viaRadius = FasterWorldScanner.INSTANCE.scanChunkRadius(ctx, filter, 10, 10, 2)
    expect(viaRadius.map(p => [p.x, p.y, p.z])).toEqual([[5, 5, 5]])
    expect(FasterWorldScanner.INSTANCE.repack(ctx, 0)).toBe(1)
    expect(queued).toEqual([snapshot])
    expect(world.getStateCalls).toBe(0)
  })

  it('visits all-same sections in x,y,z order, skips all-air sections, and keeps storage order otherwise', () => {
    // Section 0: all stone (single-value palette shape); section 1: mixed stone/air.
    const snapshot: ChunkSnapshot = {
      chunkX: 0,
      chunkZ: 0,
      minY: 0,
      height: 32,
      states: new Uint16Array(256 * 32)
    }
    snapshot.states.fill(STONE.stateId, 0, 4096)
    snapshot.states[4096 + stateIndex(0, 1, 2, 3)] = STONE.stateId
    snapshot.states[4096 + stateIndex(0, 2, 0, 1)] = STONE.stateId
    const world = new SnapshotWorld({ minY: 0, height: 32 }).setSnapshot(snapshot)
    const { ctx } = makeContext(world, new BetterBlockPos(8, 4, 8))

    const stone = new BlockOptionalMetaLookup(new BlockOptionalMeta('stone'))
    const firstFive = FasterWorldScanner.INSTANCE.scanChunk(ctx, stone, { x: 0, z: 0 }, 5, 10)
    expect(firstFive.map(p => [p.x, p.y, p.z])).toEqual([
      [0, 0, 0],
      [0, 0, 1],
      [0, 0, 2],
      [0, 0, 3],
      [0, 0, 4]
    ])

    // With a limit past section 0, section 1 blocks follow in storage (y,z,x) order.
    const sectionOne = FasterWorldScanner.INSTANCE.scanChunk(ctx, stone, { x: 0, z: 0 }, 4098, 10)
      .slice(-2)
      .map(p => [p.x, p.y, p.z])
    expect(sectionOne).toEqual([[2, 16, 1], [1, 18, 3]])

    // An all-air section is skipped even when filtering for air.
    const allAir: ChunkSnapshot = {
      chunkX: 1,
      chunkZ: 0,
      minY: 0,
      height: 32,
      states: new Uint16Array(256 * 32)
    }
    world.setSnapshot(allAir)
    const air = new BlockOptionalMetaLookup(new BlockOptionalMeta('air'))
    expect(FasterWorldScanner.INSTANCE.scanChunk(ctx, air, { x: 1, z: 0 }, -1, 10)).toEqual([])
    // Mixed section 1 contains air but section 0's all-stone section does not.
    const mixedAir = FasterWorldScanner.INSTANCE.scanChunk(ctx, air, { x: 0, z: 0 }, 1, 10)
    expect(mixedAir.map(p => [p.x, p.y, p.z])).toEqual([[0, 16, 0]])
  })

  it('repack uses the world adapter getChunk snapshot when available', () => {
    const world = new SnapshotWorld({ minY: 0, height: 32 })
    const snapshot: ChunkSnapshot = {
      chunkX: 0,
      chunkZ: 0,
      minY: 0,
      height: 32,
      states: new Uint16Array(256 * 32)
    }
    snapshot.states[stateIndex(0, 1, 5, 1)] = STONE.stateId
    world.setSnapshot(snapshot)
    const { ctx, queued } = makeContext(world, new BetterBlockPos(8, 5, 8))
    expect(FasterWorldScanner.INSTANCE.repack(ctx, 0)).toBe(1)
    expect(queued).toEqual([snapshot])
  })
})

describe('WorldScanner', () => {
  it('returns nothing for an empty filter and finds blocks in loaded chunks', () => {
    const world = new ScannerWorld()
      .loadChunk(0, 0)
      .set(5, 5, 5, STONE)
      .set(1, 7, 1, STONE)
    const { ctx } = makeContext(world, new BetterBlockPos(8, 5, 8))
    const empty = new BlockOptionalMetaLookup()
    expect(WorldScanner.INSTANCE.scanChunkRadius(ctx, empty, 10, 10, 2)).toEqual([])
    expect(WorldScanner.INSTANCE.scanChunk(ctx, empty, { x: 0, z: 0 }, 10, 10)).toEqual([])

    const filter = new BlockOptionalMetaLookup(new BlockOptionalMeta('stone'))
    const chunkRes = WorldScanner.INSTANCE.scanChunk(ctx, filter, { x: 0, z: 0 }, 10, 10)
    expect(chunkRes.map(p => [p.x, p.y, p.z])).toEqual([
      [5, 5, 5],
      [1, 7, 1]
    ])
  })

  it('walks rings in increasing squared distance and stops when a ring is fully unloaded', () => {
    const world = new ScannerWorld()
      .loadChunk(0, 0)
    world.loadChunk(1, 0).set(17, 5, 5, STONE)
    // chunk (0,0) is loaded and empty; ring 1 has adjacent chunks loaded/unloaded.
    // Load cardinal chunks so the scan reaches ring 2, then leave diagonals unloaded.
    world.loadChunk(0, 1).loadChunk(-1, 0).loadChunk(0, -1)
    const { ctx } = makeContext(world, new BetterBlockPos(8, 5, 8))
    const filter = new BlockOptionalMetaLookup(new BlockOptionalMeta('stone'))
    const res = WorldScanner.INSTANCE.scanChunkRadius(ctx, filter, 10, 10, 2)
    expect(res.map(p => [p.x, p.z])).toEqual([[17, 5]])
  })

  it('returns empty when the player chunk is unloaded (allUnloaded && foundChunks)', () => {
    const world = new ScannerWorld()
    world.loadChunk(1, 0).set(17, 5, 5, STONE)
    const { ctx } = makeContext(world, new BetterBlockPos(8, 5, 8))
    const filter = new BlockOptionalMetaLookup(new BlockOptionalMeta('stone'))
    expect(WorldScanner.INSTANCE.scanChunkRadius(ctx, filter, 10, 10, 2)).toEqual([])
    expect(WorldScanner.INSTANCE.scanChunk(ctx, filter, { x: 0, z: 0 }, 10, 10)).toEqual([])
  })

  it('honors yLevelThreshold when deciding whether to keep scanning outer rings', () => {
    const world = new ScannerWorld({ minY: 0, height: 32 }).loadSquare(3)
    world.set(1, 5, 1, STONE)
    world.set(2, 5, 2, STONE)
    world.set(33, 25, 1, STONE) // chunk (2,0), far section
    const { ctx } = makeContext(world, new BetterBlockPos(8, 5, 8))
    const filter = new BlockOptionalMetaLookup(new BlockOptionalMeta('stone'))

    const withThreshold = WorldScanner.INSTANCE.scanChunkRadius(ctx, filter, 1, 10, 3)
    expect(withThreshold.some(p => p.equals(new BlockPos(33, 25, 1)))).toBe(false)
    expect(withThreshold.some(p => p.equals(new BlockPos(1, 5, 1)))).toBe(true)

    const noThreshold = WorldScanner.INSTANCE.scanChunkRadius(ctx, filter, 1, -1, 3)
    expect(noThreshold.some(p => p.equals(new BlockPos(33, 25, 1)))).toBe(true)
  })

  it('repack queues loaded non-empty chunks (shared repack semantics)', () => {
    const world = new ScannerWorld({ minY: 0, height: 32 })
      .loadChunk(0, 0)
      .loadChunk(1, 0)
      .loadChunk(2, 0)
      .set(2, 5, 3, STONE)
      .set(33, 5, 1, STONE)
    const { ctx, queued } = makeContext(world, new BetterBlockPos(8, 5, 8))
    expect(WorldScanner.INSTANCE.repack(ctx, 1)).toBe(1)
    expect(queued.map(s => [s.chunkX, s.chunkZ])).toEqual([[0, 0]])
    queued.length = 0
    expect(WorldScanner.INSTANCE.repack(ctx)).toBe(2)
    expect(queued.map(s => [s.chunkX, s.chunkZ])).toEqual([[0, 0], [2, 0]])
  })
})

describe('WorldScanner per-section all-air semantics', () => {
  it('skips all-air sections inside a non-empty chunk even when filtering air', () => {
    const snapshot: ChunkSnapshot = {
      chunkX: 0,
      chunkZ: 0,
      minY: 0,
      height: 32,
      states: new Uint16Array(256 * 32)
    }
    snapshot.states[stateIndex(0, 5, 5, 5)] = STONE.stateId
    const world = new SnapshotWorld({ minY: 0, height: 32 }).setSnapshot(snapshot)
    const { ctx } = makeContext(world, new BetterBlockPos(2, 5, 2))
    const air = new BlockOptionalMetaLookup(new BlockOptionalMeta('air'))

    const all = WorldScanner.INSTANCE.scanChunk(ctx, air, { x: 0, z: 0 }, 5000, 10)
    expect(all).toHaveLength(4096 - 1) // section 0 mixed (air found), section 1 all-air skipped
    expect(all.every(p => p.y < 16)).toBe(true)
    expect(all.some(p => p.equals(new BlockPos(5, 5, 5)))).toBe(false)

    // yLevelThreshold still terminates the scan within the mixed section.
    const thresholded = WorldScanner.INSTANCE.scanChunk(ctx, air, { x: 0, z: 0 }, 5000, 2)
    expect(thresholded.length).toBeGreaterThan(0)
    expect(thresholded.every(p => p.y < 16)).toBe(true)
  })

  it('keeps the getState fallback path identical for all-air sections', () => {
    const world = new ScannerWorld({ minY: 0, height: 32 })
      .loadChunk(0, 0)
      .set(1, 5, 1, STONE)
    const { ctx } = makeContext(world, new BetterBlockPos(2, 5, 2))
    const air = new BlockOptionalMetaLookup(new BlockOptionalMeta('air'))
    const res = WorldScanner.INSTANCE.scanChunk(ctx, air, { x: 0, z: 0 }, 5000, 10)
    expect(res).toHaveLength(4096 - 1)
    expect(res.every(p => p.y < 16)).toBe(true)
  })
})

describe('WorldScanner empty-chunk semantics', () => {
  it('skips loaded all-air chunks like LevelChunk#isEmpty even when filtering air', () => {
    const world = new ScannerWorld()
      .loadChunk(0, 0)
      .set(5, 5, 5, STONE)
      .loadChunk(1, 0)
    const { ctx } = makeContext(world, new BetterBlockPos(2, 5, 2))
    const air = new BlockOptionalMetaLookup(new BlockOptionalMeta('air'))
    // non-empty chunk: air blocks are found
    expect(WorldScanner.INSTANCE.scanChunk(ctx, air, { x: 0, z: 0 }, 1, 10).length).toBeGreaterThan(0)
    // all-air chunk: upstream LevelChunk#isEmpty() skips it entirely
    expect(WorldScanner.INSTANCE.scanChunk(ctx, air, { x: 1, z: 0 }, 1, 10)).toEqual([])
    const radius = WorldScanner.INSTANCE.scanChunkRadius(ctx, air, 5, -1, 0)
    expect(radius.length).toBeGreaterThan(0)
    expect(radius.every(p => (p.x >> 4) === 0 && (p.z >> 4) === 0)).toBe(true)
  })
})
