// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/NetherPathfinderContext.java
//
// Threading adaptation: the native library context is a single in-process object guarded by a
// read/write lock. Here the authoritative pathfinder and all terrain generation / region IO / A*
// searches live in a dedicated worker thread (elytraWorker), while a main-thread mirror context
// (NetherPathfinder) serves the synchronous per-tick raytrace and octree queries.
//   * Caller chunks, block updates, cache culling and pathfinder-initiated cache-region loads /
//     generated chunks are mirrored to both contexts in order.
//   * Worker world updates are queued behind a running search (message loop), giving Java's
//     snapshot semantics; cancellation uses a shared Atomics flag because messages cannot reach
//     a worker blocked in a synchronous search.
//   * The Java read/write lock becomes no-op acquire/release methods: JavaScript runs the main
//     mirror reads and writes on one thread, and the worker has its own heap, so a tick callback
//     is never concurrent with a mirror write.

import { Vec3 } from 'vec3'
import { Settings } from '../../api/Settings'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import type { BlockPos } from '../../api/utils/BlockPos'
import type { BlockChangeEvent } from '../../api/event/events/BlockChangeEvent'
import type { WorldLike } from '../../api/utils/WorldLike'
import type { IWorldData } from '../../api/cache/IWorldData'
import { Chunk } from './pathfinder/Chunk'
import { CacheMiss, Dimension, NetherPathfinder } from './pathfinder/NetherPathfinder'
import { PathSegment } from './pathfinder/PathSegment'
import { Raytracer } from './pathfinder/Raytracer'
import { BlockStateOctreeInterface } from './BlockStateOctreeInterface'
import { PathCalculationException } from './PathCalculationException'
import { UnpackedSegment } from './UnpackedSegment'
import { ElytraWorkerClient, type ElytraWorkerLike } from './elytraWorkerClient'
import { writeChunkDataFromSnapshot } from './elytraChunks'
import { isVec3Like, worldHeightOf } from './elytraWorld'
import { seedToBigInt } from './seed'
import { dimensionInfoFor, type DimensionInfo, type DimensionName } from '../../cache/DimensionInfo'
import { BaritoneRegion } from './pathfinder/BaritoneRegion'
import type { ElytraWorkerInitData, PathFindResultMessage } from './elytraProtocol'
import type { IElytraPathFinder } from './IElytraPathFinder'
import type { ChunkSnapshot } from '../../utils/WorldView'

const VISIBILITY = Object.freeze({
  ALL: 0,
  NONE: 1,
  ANY: 2
})

// Scheduling quantum for the write queue: limits how long one setImmediate turn spends packing
// chunks, yielding to ticks/events between batches without changing or dropping any work.
const WRITE_BATCH_SIZE = 8

export interface NetherPathfinderContextOptions {
  settings?: Settings
  dimension?: DimensionInfo
  worldData?: IWorldData | null
  /** Test hook: replace the node:worker_threads Worker. */
  createWorker?: (data: ElytraWorkerInitData) => ElytraWorkerLike
}

function resolveDimensionInfo (
  world: WorldLike,
  options: NetherPathfinderContextOptions,
  cache: string | null = null
): DimensionInfo {
  if (options.dimension !== undefined) {
    return options.dimension
  }
  const data = options.worldData as (IWorldData & { dimension?: DimensionInfo }) | null | undefined
  if (data !== null && data !== undefined && data.dimension !== undefined) {
    return data.dimension
  }
  const extended = world as WorldLike & {
    dimension?(): string
    dimensionType?(): { ultraWarm(): boolean }
  }
  const minY = world.getMinY()
  if (typeof extended.dimension === 'function') {
    const name = extended.dimension().replace(/^minecraft:/, '').replace(/^the_/, '') as DimensionName
    if (name === 'overworld' || name === 'nether' || name === 'end') {
      return dimensionInfoFor(name, { minY })
    }
  }
  if (extended.dimensionType !== undefined) {
    const ultraWarm = extended.dimensionType().ultraWarm()
    const height = worldHeightOf(world)
    const name: DimensionName = ultraWarm ? 'nether' : (height === 256 ? 'end' : 'overworld')
    return dimensionInfoFor(name, { minY })
  }
  if (cache !== null) {
    const cacheDimension = BaritoneRegion.dimensionOf(cache)
    if (cacheDimension === Dimension.NETHER) {
      return dimensionInfoFor('nether', { minY })
    }
    if (cacheDimension === Dimension.END) {
      return dimensionInfoFor('end', { minY })
    }
    if (cacheDimension === Dimension.OVERWORLD) {
      return dimensionInfoFor('overworld', { minY })
    }
  }
  throw new Error(
    'Cannot determine dimension: provide NetherPathfinderContextOptions.dimension or worldData.dimension'
  )
}

function isAirLike (state: { getBlock(): { name: string }; isAir?: () => boolean }): boolean {
  if (typeof state.isAir === 'function') {
    return state.isAir()
  }
  const name = state.getBlock().name
  return name === 'air' || name === 'cave_air' || name === 'void_air'
}

/**
 * @author Brady
 */
export class NetherPathfinderContext implements IElytraPathFinder {
  static readonly Visibility = VISIBILITY

  readonly minY: number
  private readonly maxHeight: number
  readonly context: NetherPathfinder
  private readonly seed: bigint
  private readonly dimension: Dimension
  private readonly settings: Settings
  private readonly worker: ElytraWorkerClient
  private readonly writeQueue: Array<() => void> = []
  private drainScheduled = false
  private drainWaiters: Array<() => void> = []
  private destroyed = false

  constructor (seed: number | bigint, cache: string | null, world: WorldLike, options: NetherPathfinderContextOptions = {}) {
    this.settings = options.settings ?? new Settings()
    const info = resolveDimensionInfo(world, options, cache)
    let dim: Dimension
    if (info.name === 'nether') {
      dim = Dimension.NETHER
    } else if (info.name === 'end') {
      dim = Dimension.END
    } else {
      dim = Dimension.OVERWORLD
    }
    this.dimension = dim
    this.minY = world.getMinY()
    let height = Math.min(worldHeightOf(world), 384)
    if (!this.settings.elytraAllowAboveRoof.value && dim === Dimension.NETHER) {
      height = Math.min(height, 128)
    }
    this.maxHeight = height
    const exactSeed = seedToBigInt(seed)
    this.context = new NetherPathfinder(exactSeed, cache, dim, height)
    this.seed = exactSeed
    this.worker = new ElytraWorkerClient({
      seed: exactSeed,
      cacheDir: cache,
      dimension: dim,
      maxHeight: height,
      minY: this.minY,
      ...(options.createWorker === undefined ? {} : { createWorker: options.createWorker }),
      onRegionLoaded: (regionX, regionZ) => {
        this.enqueueWrite(() => {
          this.context.tryLoadRegion(regionX << 5, regionZ << 5)
        })
      },
      onChunkGenerated: (chunkX, chunkZ, bytes) => {
        this.enqueueWrite(() => {
          if (!this.context.hasChunk(chunkX, chunkZ)) {
            const chunk = new Chunk()
            chunk.loadBytes(bytes)
            this.context.insertGeneratedChunk(chunkX, chunkZ, chunk)
          }
        })
      }
    })
  }

  /** Access for BlockStateOctreeInterface (package-private field in upstream). */
  getPathfinderContext (): NetherPathfinder {
    return this.context
  }

  hasChunk (pos: { readonly x: number; readonly z: number }): boolean {
    return this.context.hasChunkFromCaller(pos.x, pos.z)
  }

  private enqueueWrite (operation: () => void): void {
    if (this.destroyed) {
      return
    }
    this.writeQueue.push(operation)
    this.scheduleDrain()
  }

  private scheduleDrain (): void {
    if (this.drainScheduled || this.destroyed) {
      return
    }
    this.drainScheduled = true
    setImmediate(() => {
      this.drainBatch()
    })
  }

  private drainBatch (): void {
    if (this.destroyed) {
      this.drainScheduled = false
      this.writeQueue.length = 0
      this.resolveDrainWaiters()
      return
    }
    let processed = 0
    while (this.writeQueue.length > 0 && processed < WRITE_BATCH_SIZE) {
      const operation = this.writeQueue.shift()!
      operation()
      processed++
    }
    if (this.writeQueue.length > 0) {
      // Keep drainScheduled true and continue in the next immediate turn.
      setImmediate(() => {
        this.drainBatch()
      })
      return
    }
    this.drainScheduled = false
    this.resolveDrainWaiters()
  }

  private resolveDrainWaiters (): void {
    const waiters = this.drainWaiters
    this.drainWaiters = []
    for (const resolve of waiters) {
      resolve()
    }
  }

  /** Resolves once all currently queued mirror/worker writes have been processed (tests and path barriers). */
  whenWritesDrained (): Promise<void> {
    if (this.writeQueue.length === 0 && !this.drainScheduled) {
      return Promise.resolve()
    }
    return new Promise<void>(resolve => {
      this.drainWaiters.push(resolve)
    })
  }

  queueCacheCulling (chunkX: number, chunkZ: number, maxDistanceBlocks: number): void {
    this.enqueueWrite(() => {
      this.context.cullFarChunks(chunkX, chunkZ, maxDistanceBlocks)
      this.worker.postCacheCull(chunkX, chunkZ, maxDistanceBlocks)
    })
  }

  /**
   * Queues a loaded chunk for packing. Accepts either an already captured snapshot (the chunk
   * event path) or a lazy provider (repackChunks reads the chunk when the write runs, matching
   * upstream's SoftReference to LevelChunk).
   */
  queueForPacking (chunk: ChunkSnapshot | (() => ChunkSnapshot | null)): void {
    this.enqueueWrite(() => {
      const snapshot = typeof chunk === 'function' ? chunk() : chunk
      if (snapshot === null || snapshot === undefined) {
        return
      }
      const packed = this.context.allocateAndInsertChunk(snapshot.chunkX, snapshot.chunkZ)
      writeChunkDataFromSnapshot(snapshot, packed, this.minY)
      const bytes = packed.toBytes()
      this.worker.postChunkPacked(snapshot.chunkX, snapshot.chunkZ, bytes)
    })
  }

  queueBlockUpdate (event: BlockChangeEvent): void {
    this.enqueueWrite(() => {
      const chunkPos = event.getChunkPos()
      const chunk = this.context.getChunk(chunkPos.x, chunkPos.z)
      if (chunk === null) {
        return // this shouldn't ever happen
      }
      for (const pair of event.getBlocks()) {
        const pos = pair.first().below(this.minY)
        if (pos.getY() < 0 || pos.getY() >= 384) {
          continue
        }
        const solid = !isAirLike(pair.second() as unknown as { getBlock(): { name: string }; isAir?: () => boolean })
        const localX = pos.getX() & 15
        const localY = pos.getY()
        const localZ = pos.getZ() & 15
        chunk.setBlock(localX, localY, localZ, solid)
        this.worker.postBlockUpdate(chunkPos.x, chunkPos.z, localX, localY, localZ, solid)
      }
    })
  }

  pathFindAsync (src: BlockPos, dst: BlockPos): Promise<UnpackedSegment> {
    const adjustedSrc = src.below(this.minY)
    const adjustedDst = dst.below(this.minY)
    const generate = this.settings.elytraPredictTerrain.value && this.dimension === Dimension.NETHER
    return this.whenWritesDrained().then(async () => {
      if (this.destroyed) {
        throw new PathCalculationException('Path calculation failed')
      }
      const atLeastX4 = !this.settings.elytraAllowTightSpaces.value
      let result: PathFindResultMessage
      try {
        result = await this.worker.pathFind({
          x1: adjustedSrc.getX(),
          y1: adjustedSrc.getY(),
          z1: adjustedSrc.getZ(),
          x2: adjustedDst.getX(),
          y2: adjustedDst.getY(),
          z2: adjustedDst.getZ(),
          atLeastX4,
          refine: false,
          failTimeoutInMillis: 10000,
          defaultAirElseGenerate: !generate,
          fakeChunkCost: 8.0
        })
      } catch (error) {
        if (this.destroyed) {
          throw new PathCalculationException('Path calculation failed')
        }
        throw error
      }
      if (result.error !== undefined) {
        if (this.destroyed) {
          throw new PathCalculationException('Path calculation failed')
        }
        throw new Error(result.error)
      }
      if (result.segment === null) {
        throw new PathCalculationException('Path calculation failed')
      }
      // Cache regions / generated chunks reported before the result are applied to the main mirror first.
      await this.whenWritesDrained()
      const segment = new PathSegment(
        result.segment.finished,
        result.segment.blocks.map(([x, y, z]) => new BetterBlockPos(x, y, z))
      )
      return new UnpackedSegment(
        UnpackedSegment.from(segment).collect().map(pos => pos.above(this.minY)),
        segment.finished
      )
    })
  }

  raytrace (startX: number, startY: number, startZ: number, endX: number, endY: number, endZ: number): boolean
  raytrace (start: Vec3, end: Vec3): boolean
  raytrace (count: number, src: number[], dst: number[], visibility: number): boolean
  raytrace (count: number, src: number[], dst: number[], hitsOut: boolean[], hitPosOut: number[] | null): void
  raytrace (...args: unknown[]): boolean | void {
    if (args.length === 6 && typeof args[0] === 'number') {
      return this.raytracePoint(
        args[0] as number, args[1] as number, args[2] as number,
        args[3] as number, args[4] as number, args[5] as number
      )
    }
    if (args.length === 2 && isVec3Like(args[0]) && isVec3Like(args[1])) {
      const start = args[0]
      const end = args[1]
      return this.raytracePoint(start.x, start.y, start.z, end.x, end.y, end.z)
    }
    if (args.length === 4) {
      const count = args[0] as number
      const src = args[1] as number[]
      const dst = args[2] as number[]
      const visibility = args[3] as number
      if (src.length !== count * 3 || dst.length !== count * 3) {
        throw new Error('Bad array lengths')
      }
      for (let i = 1; i < src.length; i += 3) {
        src[i] = src[i]! - this.minY
        dst[i] = dst[i]! - this.minY
      }
      switch (visibility) {
        case VISIBILITY.ALL:
          for (let i = 0; i < count; i++) {
            if (!this.clearRay(src, dst, i)) {
              return false
            }
          }
          return true
        case VISIBILITY.NONE:
          for (let i = 0; i < count; i++) {
            if (this.clearRay(src, dst, i)) {
              return false
            }
          }
          return true
        case VISIBILITY.ANY:
          for (let i = 0; i < count; i++) {
            if (this.clearRay(src, dst, i)) {
              return true
            }
          }
          return false
        default:
          throw new Error('lol')
      }
    }
    if (args.length === 5) {
      const count = args[0] as number
      const src = args[1] as number[]
      const dst = args[2] as number[]
      const hitsOut = args[3] as boolean[]
      const hitPosOut = args[4] as number[] | null
      if (src.length !== count * 3 || dst.length !== count * 3) {
        throw new Error('Bad array lengths')
      }
      for (let i = 1; i < src.length; i += 3) {
        src[i] = src[i]! - this.minY
        dst[i] = dst[i]! - this.minY
      }
      for (let i = 0; i < count; i++) {
        const o = i * 3
        const hit = Raytracer.raytrace(
          this.context,
          src[o]!, src[o + 1]!, src[o + 2]!,
          dst[o]!, dst[o + 1]!, dst[o + 2]!,
          CacheMiss.SOLID
        )
        hitsOut[i] = hit !== null
        if (hit !== null && hitPosOut !== null) {
          hitPosOut[o] = hit.x
          hitPosOut[o + 1] = hit.y + this.minY
          hitPosOut[o + 2] = hit.z
        }
      }
      return
    }
    throw new TypeError('Invalid raytrace arguments')
  }

  /** Whether ray i of a batch already in the pathfinder's y range reaches its end. */
  private clearRay (src: number[], dst: number[], i: number): boolean {
    const o = i * 3
    return Raytracer.raytrace(
      this.context,
      src[o]!, src[o + 1]!, src[o + 2]!,
      dst[o]!, dst[o + 1]!, dst[o + 2]!,
      CacheMiss.SOLID
    ) === null
  }

  private raytracePoint (
    startX: number, startY: number, startZ: number,
    endX: number, endY: number, endZ: number
  ): boolean {
    return Raytracer.raytrace(
      this.context,
      startX, startY - this.minY, startZ,
      endX, endY - this.minY, endZ,
      CacheMiss.SOLID
    ) === null
  }

  getBoi (): BlockStateOctreeInterface {
    return new BlockStateOctreeInterface(this)
  }

  cancel (): void {
    this.worker.cancel()
  }

  destroy (): void {
    if (this.destroyed) {
      return
    }
    this.cancel()
    this.destroyed = true
    this.writeQueue.length = 0
    this.resolveDrainWaiters()
    this.context.close()
    void this.worker.terminate().catch((error: unknown) => {
      // Explicitly reported: terminating the worker should not fail, but a failure must not be silent.
      console.error('baritone-mf: failed to terminate elytra worker', error)
    })
  }

  getSeed (): bigint {
    return this.seed
  }

  /**
   * No-op on the main thread: mirror updates run between ticks, and the worker has its own
   * copy (see the header comment). Kept so ElytraBehavior/ElytraProcess match upstream's lock
   * usage.
   */
  acquireReadLock (): void {}

  tryAcquireReadLock (): boolean {
    return true
  }

  releaseReadLock (): void {}

  getMaxHeight (): number {
    return this.maxHeight
  }
}
