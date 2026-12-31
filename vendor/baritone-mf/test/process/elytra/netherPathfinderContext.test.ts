import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import { Settings } from '../../../src/api/Settings'
import { BetterBlockPos } from '../../../src/api/utils/BetterBlockPos'
import { BlockPos } from '../../../src/api/utils/BlockPos'
import { MissHitResult, type HitResult } from '../../../src/api/utils/HitResult'
import { BlockState } from '../../../src/utils/BlockState'
import { BlockChangeEvent } from '../../../src/api/event/events/BlockChangeEvent'
import { Pair } from '../../../src/api/utils/Pair'
import { NETHER, OVERWORLD, type DimensionInfo } from '../../../src/cache/DimensionInfo'
import { CachedRegion } from '../../../src/cache/CachedRegion'
import { Dimension } from '../../../src/process/elytra/pathfinder/NetherPathfinder'
import { NetherPathfinderContext } from '../../../src/process/elytra/NetherPathfinderContext'
import { PathCalculationException } from '../../../src/process/elytra/PathCalculationException'
import type { ChunkSnapshot } from '../../../src/utils/WorldView'
import type { WorldLike } from '../../../src/api/utils/WorldLike'
import type {
  ElytraWorkerToMainMessage,
  MainToElytraWorkerMessage
} from '../../../src/process/elytra/elytraProtocol'
import type { Settings as SettingsType } from '../../../src/api/Settings'
import { createFakeElytraWorkerFactory, inlineElytraHandler } from './fakeElytraWorker'

const AIR = BlockState.fromName('air')
const STONE = BlockState.fromName('stone')
const WATER = BlockState.fromName('water')
const RED_MUSHROOM = BlockState.fromName('red_mushroom')

class FakeWorld implements WorldLike {
  readonly minY: number
  readonly height: number
  readonly dimension: DimensionInfo
  private readonly chunks = new Map<string, ChunkSnapshot>()
  private readonly overrides = new Map<string, BlockState>()

  constructor (dimension: DimensionInfo = NETHER, height = dimension.name === 'nether' ? 256 : (dimension.name === 'end' ? 256 : 384)) {
    this.dimension = dimension
    this.minY = dimension.minY
    this.height = height
  }

  addChunk (chunkX: number, chunkZ: number, setup?: (snapshot: ChunkSnapshot) => void): ChunkSnapshot {
    const states = new Uint16Array(this.height * 256).fill(AIR.stateId)
    const snapshot: ChunkSnapshot = { chunkX, chunkZ, minY: this.minY, height: this.height, states }
    setup?.(snapshot)
    this.chunks.set(`${chunkX},${chunkZ}`, snapshot)
    return snapshot
  }

  setOverrides (x: number, y: number, z: number, state: BlockState): void {
    this.overrides.set(`${x},${y},${z}`, state)
  }

  getState (x: number, y: number, z: number): BlockState | null {
    const override = this.overrides.get(`${x},${y},${z}`)
    if (override !== undefined) return override
    const chunk = this.chunks.get(`${x >> 4},${z >> 4}`)
    if (chunk === undefined) return null
    const relY = y - chunk.minY
    if (relY < 0 || relY >= chunk.height) return null
    return BlockState.fromStateId(chunk.states[(relY * 256) + ((z & 15) * 16) + (x & 15)]!)
  }

  hasChunk (chunkX: number, chunkZ: number): boolean {
    return this.chunks.has(`${chunkX},${chunkZ}`)
  }

  getBlockState (pos: BlockPos): BlockState {
    return this.getState(pos.x, pos.y, pos.z) ?? AIR
  }

  getMinY (): number { return this.minY }
  getMaxY (): number { return this.minY + this.height - 1 }
  getHeight (): number { return this.height }
  isLoaded (x: number, z: number): boolean { return this.hasChunk(x >> 4, z >> 4) }
  clip (): HitResult { return new MissHitResult() }
  getChunk (x: number, z: number): ChunkSnapshot | null {
    return this.chunks.get(`${x},${z}`) ?? null
  }
}

function setBlock (snapshot: ChunkSnapshot, x: number, y: number, z: number, state: BlockState): void {
  const relY = y - snapshot.minY
  snapshot.states[(relY * 256) + ((z & 15) * 16) + (x & 15)] = state.stateId
}

function makeContext (
  world: FakeWorld,
  options: {
    settings?: SettingsType
    dimension?: DimensionInfo
    seed?: number
    cache?: string | null
    handler?: Parameters<typeof createFakeElytraWorkerFactory>[0]
  } = {}
) {
  const settings = options.settings ?? new Settings()
  const factory = createFakeElytraWorkerFactory(options.handler ?? inlineElytraHandler)
  const context = new NetherPathfinderContext(
    options.seed ?? 146008555100680,
    options.cache ?? null,
    world,
    {
      settings,
      dimension: options.dimension ?? world.dimension,
      createWorker: factory.createWorker
    }
  )
  return { context, settings, factory }
}

describe('NetherPathfinderContext', () => {
  it('caps the nether pathfinder height at 128 unless elytraAllowAboveRoof is enabled', () => {
    const world = new FakeWorld(NETHER, 256)
    const { context: capped } = makeContext(world)
    expect(capped.getMaxHeight()).toBe(128)
    expect(capped.minY).toBe(0)

    const settings = new Settings()
    settings.elytraAllowAboveRoof.value = true
    const { context: roof } = makeContext(world, { settings })
    expect(roof.getMaxHeight()).toBe(256)

    const overworld = new FakeWorld(OVERWORLD, 384)
    const { context: ow } = makeContext(overworld)
    expect(ow.getMaxHeight()).toBe(384)
    expect(ow.minY).toBe(-64)
  })

  it('packs chunks into the mirror and worker, applies block updates and culls far chunks', async () => {
    const world = new FakeWorld(NETHER, 256)
    const chunk = world.addChunk(0, 0, snapshot => {
      setBlock(snapshot, 5, 64, 5, STONE)
      setBlock(snapshot, 6, 64, 5, WATER)
      setBlock(snapshot, 7, 64, 5, RED_MUSHROOM)
    })
    world.addChunk(3, 0, snapshot => setBlock(snapshot, 1, 64, 1, STONE))
    const { context, factory } = makeContext(world)

    context.queueForPacking(chunk)
    context.queueForPacking(() => null)
    await context.whenWritesDrained()

    expect(context.hasChunk({ x: 0, z: 0 })).toBe(true)
    expect(context.hasChunk({ x: 3, z: 0 })).toBe(false)
    const packedMessages = factory.posted.filter(m => m.type === 'chunkPacked')
    expect(packedMessages).toHaveLength(1)
    if (packedMessages[0]!.type !== 'chunkPacked') throw new Error('unreachable')
    expect(packedMessages[0]!.bytes.length).toBe(12288)

    const boi = context.getBoi()
    expect(boi.get0(5, 64, 5)).toBe(true) // stone solid
    expect(boi.get0(6, 64, 5)).toBe(true) // water counted solid
    expect(boi.get0(7, 64, 5)).toBe(false) // red mushroom excluded
    expect(boi.get0(8, 64, 5)).toBe(false) // air
    expect(boi.get0(5, -1, 5)).toBe(false) // out of y range
    expect(boi.get0(5, 384, 5)).toBe(false)

    context.queueBlockUpdate(new BlockChangeEvent(
      { x: 0, z: 0 },
      [
        new Pair(new BlockPos(5, 64, 5), AIR),
        new Pair(new BlockPos(7, 64, 5), STONE)
      ]
    ))
    await context.whenWritesDrained()
    expect(boi.get0(5, 64, 5)).toBe(false)
    expect(boi.get0(7, 64, 5)).toBe(true)
    const updates = factory.posted.filter(m => m.type === 'blockUpdate')
    expect(updates).toHaveLength(2)
    expect(updates).toContainEqual({
      type: 'blockUpdate', chunkX: 0, chunkZ: 0, x: 5, y: 64, z: 5, solid: false
    })

    // Pack a far chunk and cull it (maxDistanceBlocks=16 -> 1 chunk radius, 3 away is culled).
    context.queueForPacking(world.getChunk(3, 0)!)
    await context.whenWritesDrained()
    expect(context.hasChunk({ x: 3, z: 0 })).toBe(true)
    context.queueCacheCulling(0, 0, 16)
    await context.whenWritesDrained()
    expect(context.hasChunk({ x: 3, z: 0 })).toBe(false)
    expect(context.hasChunk({ x: 0, z: 0 })).toBe(true)
    expect(factory.posted.some(m => m.type === 'cacheCull')).toBe(true)
  })

  it('raytraces and batches visibility against the mirror chunks', async () => {
    const world = new FakeWorld(NETHER, 256)
    const chunk = world.addChunk(0, 0, snapshot => {
      setBlock(snapshot, 5, 64, 5, STONE)
    })
    const { context } = makeContext(world)
    context.queueForPacking(chunk)
    await context.whenWritesDrained()

    expect(context.raytrace(5.5, 64.5, 0.5, 5.5, 64.5, 15.5)).toBe(false)
    expect(context.raytrace(new Vec3(6.5, 64.5, 0.5), new Vec3(6.5, 64.5, 15.5))).toBe(true)
    // Structural {x,y,z} works across duplicate vec3 module copies.
    expect(context.raytrace({ x: 5.5, y: 64.5, z: 0.5 } as unknown as Vec3, { x: 5.5, y: 64.5, z: 15.5 } as unknown as Vec3)).toBe(false)
    expect(context.raytrace({ x: 6.5, y: 64.5, z: 0.5 } as unknown as Vec3, { x: 6.5, y: 64.5, z: 15.5 } as unknown as Vec3)).toBe(true)

    const src = [5.5, 64.5, 0.5, 6.5, 64.5, 0.5]
    const dst = [5.5, 64.5, 15.5, 6.5, 64.5, 15.5]
    expect(context.raytrace(2, [...src], [...dst], NetherPathfinderContext.Visibility.ALL)).toBe(false)
    expect(context.raytrace(2, [...src], [...dst], NetherPathfinderContext.Visibility.ANY)).toBe(true)
    expect(context.raytrace(2, [...src], [...dst], NetherPathfinderContext.Visibility.NONE)).toBe(false)

    // Batch hit output reports the hit position in world Y.
    const hits = [false, false]
    const hitPos = [0, 0, 0, 0, 0, 0]
    const srcCopy = [...src]
    const dstCopy = [...dst]
    context.raytrace(2, srcCopy, dstCopy, hits, hitPos)
    expect(hits).toEqual([true, false])
    expect(hitPos[0]).toBeCloseTo(5.5)
    expect(hitPos[1]).toBeCloseTo(64.5)
    expect(hitPos[2]).toBeCloseTo(5.0)
    // Upstream mutates the input arrays in place by subtracting minY (0 here).
    expect(srcCopy).toEqual(src)

    expect(() => context.raytrace(1, [1, 2], [1, 2], 0)).toThrow('Bad array lengths')
  })

  it('adjusts raytrace Y by minY in the overworld and maps hit positions back', async () => {
    const world = new FakeWorld(OVERWORLD, 384)
    // World y=0 is block in overworld; packed y is 64.
    const chunk = world.addChunk(0, 0, snapshot => setBlock(snapshot, 8, 0, 8, STONE))
    const { context } = makeContext(world)
    context.queueForPacking(chunk)
    await context.whenWritesDrained()
    expect(context.raytrace(8.5, 0.5, 4.5, 8.5, 0.5, 12.5)).toBe(false)
    const hits = [false]
    const hitPos = [0, 0, 0]
    const src = [8.5, 0.5, 4.5]
    const dst = [8.5, 0.5, 12.5]
    context.raytrace(1, src, dst, hits, hitPos)
    expect(hits).toEqual([true])
    expect(hitPos[1]).toBeCloseTo(0.5)
    expect(src[1]).toBeCloseTo(0.5 - -64) // in-place minY adjustment matches upstream
  })

  it('pathFindAsync adjusts coordinates, collapses backtracks and maps back above minY', async () => {
    const world = new FakeWorld(OVERWORLD, 384)
    const settings = new Settings()
    settings.elytraAllowTightSpaces.value = true
    let request: MainToElytraWorkerMessage | null = null
    const { context } = makeContext(world, {
      settings,
      handler: (_data, emit) => message => {
        if (message.type !== 'pathFind') return
        request = message
        emit({
          type: 'pathFindResult',
          id: message.id,
          segment: {
            finished: true,
            blocks: [
              [0, 128, 0], [1, 128, 0], [0, 128, 0], [1, 128, 0], [2, 128, 0]
            ]
          }
        } satisfies ElytraWorkerToMainMessage)
      }
    })

    const result = await context.pathFindAsync(new BlockPos(0, 64, 0), new BlockPos(2, 64, 0))
    expect(request).not.toBeNull()
    if (request === null || (request as MainToElytraWorkerMessage).type !== 'pathFind') throw new Error('unreachable')
    const req = request as Extract<MainToElytraWorkerMessage, { type: 'pathFind' }>
    expect([req.x1, req.y1, req.z1]).toEqual([0, 128, 0])
    expect([req.x2, req.y2, req.z2]).toEqual([2, 128, 0])
    expect(req.atLeastX4).toBe(false) // !elytraAllowTightSpaces
    expect(req.refine).toBe(false)
    expect(req.failTimeoutInMillis).toBe(10000)
    expect(req.defaultAirElseGenerate).toBe(true) // overworld never predicts terrain
    expect(req.fakeChunkCost).toBe(8.0)
    expect(result.isFinished()).toBe(true)
    expect(result.collect()).toEqual([
      new BetterBlockPos(0, 64, 0),
      new BetterBlockPos(1, 64, 0),
      new BetterBlockPos(2, 64, 0)
    ])
  })

  it('predicts nether terrain when enabled and uses tight spaces flag', async () => {
    const world = new FakeWorld(NETHER, 256)
    const settings = new Settings()
    settings.elytraPredictTerrain.value = true
    settings.elytraAllowTightSpaces.value = false
    let req: Extract<MainToElytraWorkerMessage, { type: 'pathFind' }> | null = null
    const { context } = makeContext(world, {
      settings,
      handler: (_data, emit) => message => {
        if (message.type !== 'pathFind') return
        req = message
        emit({
          type: 'pathFindResult',
          id: message.id,
          segment: { finished: false, blocks: [[0, 64, 0]] }
        })
      }
    })
    const result = await context.pathFindAsync(new BlockPos(0, 64, 0), new BlockPos(10, 64, 0))
    expect(req).not.toBeNull()
    expect(req!.atLeastX4).toBe(true)
    expect(req!.defaultAirElseGenerate).toBe(false)
    expect(result.isFinished()).toBe(false)
    expect(result.collect()).toEqual([new BetterBlockPos(0, 64, 0)])
  })

  it('rejects with PathCalculationException on null segment and propagates worker errors', async () => {
    const world = new FakeWorld(NETHER, 256)
    const { context: nullCtx } = makeContext(world, {
      handler: (_d, emit) => message => {
        if (message.type !== 'pathFind') return
        emit({ type: 'pathFindResult', id: message.id, segment: null })
      }
    })
    await expect(nullCtx.pathFindAsync(new BlockPos(0, 64, 0), new BlockPos(1, 64, 0)))
      .rejects.toBeInstanceOf(PathCalculationException)

    const { context: errCtx } = makeContext(world, {
      handler: (_d, emit) => message => {
        if (message.type !== 'pathFind') return
        emit({ type: 'pathFindResult', id: message.id, segment: null, error: 'boom' })
      }
    })
    await expect(errCtx.pathFindAsync(new BlockPos(0, 64, 0), new BlockPos(1, 64, 0)))
      .rejects.toThrow('boom')
  })

  it('mirrors cache regions loaded by the worker into the main context before resolving', async () => {
    const root = mkdtempSync(join(tmpdir(), 'baritone-elytra-cache-'))
    try {
      const worldDir = join(root, 'the_nether_128')
      const cacheDir = join(worldDir, 'cache')
      const region = new CachedRegion(0, 0, NETHER, new Settings())
      const snapshot: ChunkSnapshot = {
        chunkX: 0,
        chunkZ: 0,
        minY: 0,
        height: 256,
        states: new Uint16Array(256 * 256).fill(AIR.stateId)
      }
      setBlock(snapshot, 8, 64, 8, STONE)
      region.packChunk(snapshot)
      region.save(cacheDir)

      const world = new FakeWorld(NETHER, 256)
      const { context } = makeContext(world, { cache: cacheDir })
      expect(context.hasChunk({ x: 0, z: 0 })).toBe(false)
      const result = await context.pathFindAsync(new BlockPos(2, 64, 2), new BlockPos(6, 64, 2))
      expect(result.isFinished()).toBe(true)
      // Worker PathFinder called tryLoadRegion; the main mirror loaded the same region.
      expect(context.hasChunk({ x: 0, z: 0 })).toBe(true)
      expect(context.getBoi().get0(8, 64, 8)).toBe(true)
      expect(context.getBoi().get0(2, 64, 2)).toBe(false)
      context.destroy()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('cancel sets the shared flag and destroy terminates pending searches with PathCalculationException', async () => {
    const world = new FakeWorld(NETHER, 256)
    const { context, factory } = makeContext(world, {
      handler: () => () => {
        // Never replies; keeps the promise pending.
      }
    })
    const pending = context.pathFindAsync(new BlockPos(0, 64, 0), new BlockPos(1, 64, 0))
    // Let the write barrier resolve and the pathFind message reach the fake worker.
    await new Promise(resolve => setImmediate(resolve))
    expect(factory.posted.some(m => m.type === 'pathFind')).toBe(true)
    context.cancel()
    expect(Atomics.load(new Int32Array(factory.initData()!.cancelBuffer), 0)).toBe(1)
    context.destroy()
    await expect(pending).rejects.toBeInstanceOf(PathCalculationException)
    expect(factory.terminated()).toBe(true)
  })

  it('drains long write queues in setImmediate batches without dropping writes', async () => {
    const world = new FakeWorld(NETHER, 256)
    const { context, factory } = makeContext(world, { handler: () => () => {} })
    let done = false
    const observed: number[] = []
    const sample = (): void => {
      observed.push(factory.posted.length)
      if (!done) setImmediate(sample)
    }
    for (let i = 0; i < 25; i++) {
      context.queueCacheCulling(0, 0, 5000)
    }
    setImmediate(sample)
    await context.whenWritesDrained()
    done = true
    expect(factory.posted.filter(m => m.type === 'cacheCull')).toHaveLength(25)
    expect(new Set(observed).size).toBeGreaterThan(1)
    expect(observed.some(count => count > 0 && count < 25)).toBe(true)
    context.destroy()
  })
})
