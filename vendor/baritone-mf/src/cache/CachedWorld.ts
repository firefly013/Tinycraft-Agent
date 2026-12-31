// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/CachedWorld.java
//
// Packing runs off the main thread through a CachedWorldPacker. Production uses the
// thread-backed PackerClient (src/worker/packerClient.ts + packerWorker); unit tests can inject
// an inline packer through CachedWorldOptions. queueForPacking() follows upstream's
// PackerThread semantics: one logical packer task at a time, latest snapshot per chunk wins
// while queued, queue overflow drops the oldest entries, and getCachedChunk() returns null until
// the pack completes. whenIdle() / flush() await pending packs; save() saves completed chunks
// and schedules another save once pending packs finish so shutdown/world-change cannot drop
// queued chunks. Call close() to drain, save and terminate the packer owned by this world.

import { mkdirSync } from 'node:fs'
import { BlockPos } from '../api/utils/BlockPos'
import { Settings } from '../api/Settings'
import type { ICachedWorld } from '../api/cache/ICachedWorld'
import type { ChunkSnapshot } from '../utils/WorldView'
import { CachedChunk } from './CachedChunk'
import { CachedRegion } from './CachedRegion'
import type { DimensionInfo } from './DimensionInfo'
import { PackerClient } from '../worker/packerClient'
import { cacheMessageToChunk } from '../worker/cacheSerialize'
import type { CacheChunkMessage } from '../worker/protocol'

function chunkKey (chunkX: number, chunkZ: number): bigint {
  return BigInt.asUintN(64, (BigInt(chunkX >>> 0) << 32n) | BigInt(chunkZ >>> 0))
}

function isPromiseLike<T> (value: T | Promise<T>): value is Promise<T> {
  return typeof (value as { then?: unknown }).then === 'function'
}

/** Eviction events emitted when CachedWorld drops chunks or whole regions from memory. */
export type CachedWorldEviction =
  | { type: 'chunk'; chunkX: number; chunkZ: number }
  | { type: 'region'; regionX: number; regionZ: number }

/** Packer contract used by CachedWorld. Inline implementations may return synchronously. */
export interface CachedWorldPacker {
  pack(snapshot: ChunkSnapshot): CacheChunkMessage | Promise<CacheChunkMessage>
  terminate?(): Promise<void> | void
}

export interface CachedWorldOptions {
  /**
   * Packer for queueForPacking(). Defaults to a worker-backed PackerClient; tests may inject an
   * InlineChunkPacker for deterministic synchronous packing.
   */
  packer?: CachedWorldPacker | null
}

/**
 * @author Brady
 * @since 8/4/2018
 */
export class CachedWorld implements ICachedWorld {
  /**
   * The maximum number of regions in any direction from (0,0)
   */
  private static readonly REGION_MAX = Math.floor(30_000_000 / 512) + 1

  /** A map of all of the cached regions. */
  private readonly cachedRegions = new Map<bigint, CachedRegion>()

  /** Regions with a background load already on the way, see tryLoadFromDiskAsync */
  private readonly pendingLoads = new Set<bigint>()

  /** The directory that the cached region files are saved to */
  private readonly directory: string

  /** Queue of chunk keys to pack; every element is also a key in toPackMap. */
  private readonly toPackQueue: bigint[] = []

  /** All chunk snapshots pending packing; updated in place if a newer snapshot arrives. */
  private readonly toPackMap = new Map<bigint, ChunkSnapshot>()

  private readonly dimension: DimensionInfo

  private readonly settings: Settings

  /** Optional provider for the player's position used by prune(); upstream reads it from BaritoneAPI. */
  private positionProvider: (() => BlockPos | null) | null = null

  /**
   * Called whenever a chunk is cached (fresh pack, tracked-block repack, repack command) or a
   * region is loaded from disk. Baritone forwards these CachedChunks to the path worker mirror.
   */
  private chunkListener: ((chunk: CachedChunk) => void) | null = null

  /** Called when prune/expiry drops chunks or regions from memory (Baritone mirrors evictions). */
  private evictionListener: ((event: CachedWorldEviction) => void) | null = null

  private packer: CachedWorldPacker | null

  /** True when the current packer was created/owned by this CachedWorld and must be terminated by close(). */
  private ownsPacker: boolean

  /** Owned packers retired by setPacker() while pending work was still draining. */
  private readonly retiredOwnedPackers: CachedWorldPacker[] = []

  /** True while the drain loop is running (including while awaiting an async pack). */
  private draining = false

  private readonly idleResolvers: Array<() => void> = []

  /** Set when save() runs while packs are still pending; the drain loop saves again. */
  private pendingSave = false

  constructor (
    directory: string,
    dimension: DimensionInfo,
    settings?: Settings,
    options: CachedWorldOptions = {}
  ) {
    try {
      mkdirSync(directory, { recursive: true })
    } catch {
      // upstream ignores directory creation failure here; later saves surface the real error
    }
    this.directory = directory
    this.dimension = dimension
    this.settings = settings ?? new Settings()
    this.packer = options.packer !== undefined
      ? options.packer
      : new PackerClient(dimension, undefined, this.settings)
    // Constructor-provided default/explicit packers belong to this CachedWorld; packers attached
    // later via setPacker() (Baritone's per-world client) are owned and terminated by their caller.
    this.ownsPacker = this.packer !== null
  }

  /**
   * Lets the owner of this world supply the player position used by guessPosition()
   * (upstream scans BaritoneAPI.getProvider().getAllBaritones() for it).
   */
  setPositionProvider (provider: (() => BlockPos | null) | null): void {
    this.positionProvider = provider
  }

  /** Register a listener for newly packed or disk-loaded chunks (null to clear). */
  setChunkListener (listener: ((chunk: CachedChunk) => void) | null): void {
    this.chunkListener = listener
  }

  /** Register a listener for prune/expiry evictions (null to clear). */
  setEvictionListener (listener: ((event: CachedWorldEviction) => void) | null): void {
    this.evictionListener = listener
  }

  private notifyEviction (event: CachedWorldEviction): void {
    this.evictionListener?.(event)
  }

  /**
   * Replace the packer used for pending/future packs (Baritone attaches its per-world
   * PackerClient). The new packer is owned by the caller; an owned previous packer is terminated
   * after any in-flight/queued packs finish so nothing leaks.
   */
  setPacker (packer: CachedWorldPacker | null): void {
    if (this.packer === packer) {
      return
    }
    const previous = this.packer
    const previousOwned = this.ownsPacker
    this.packer = packer
    this.ownsPacker = false
    if (previousOwned && previous !== null) {
      if (this.hasPendingWork()) {
        this.retiredOwnedPackers.push(previous)
      } else {
        this.terminatePacker(previous)
      }
    }
    this.pump()
  }

  private terminatePacker (packer: CachedWorldPacker): void {
    if (packer.terminate === undefined) {
      return
    }
    void Promise.resolve(packer.terminate()).catch(error => {
      console.error('CachedWorld: failed to terminate packer: ' + String(error))
    })
  }

  /**
   * Drains pending packs, saves completed chunks, and terminates the packer owned by this
   * CachedWorld (the default worker client or a constructor-injected packer). External packers
   * attached through setPacker() are not terminated here. The synchronous fast path saves before
   * returning so WorldData.onClose keeps its synchronous save behavior when idle.
   */
  close (): Promise<void> {
    const finish = async (): Promise<void> => {
      if (this.ownsPacker && this.packer !== null) {
        const owned = this.packer
        this.packer = null
        this.ownsPacker = false
        if (owned.terminate !== undefined) {
          await owned.terminate()
        }
      }
      for (const retired of this.retiredOwnedPackers.splice(0)) {
        if (retired.terminate !== undefined) {
          await retired.terminate()
        }
      }
    }
    if (!this.hasPendingWork()) {
      this.save()
      return finish()
    }
    return (async () => {
      await this.whenIdle()
      this.save()
      await finish()
    })()
  }

  queueForPacking (chunk: ChunkSnapshot): void {
    const key = chunkKey(chunk.chunkX, chunk.chunkZ)
    if (!this.toPackMap.has(key)) {
      this.toPackQueue.push(key)
    }
    this.toPackMap.set(key, chunk)
    this.pump()
  }

  /** Resolves after every snapshot queued so far has been packed (or dropped by queue overflow). */
  whenIdle (): Promise<void> {
    if (!this.draining && this.toPackQueue.length === 0) {
      return Promise.resolve()
    }
    return new Promise(resolve => {
      this.idleResolvers.push(resolve)
    })
  }

  /** Alias of whenIdle(): drains pending packer work before a save or teardown. */
  flush (): Promise<void> {
    return this.whenIdle()
  }

  /** True while queued or in-flight packs remain. */
  hasPendingWork (): boolean {
    return this.draining || this.toPackQueue.length > 0
  }

  private pump (): void {
    if (this.draining) {
      return
    }
    if (this.packer === null || this.toPackQueue.length === 0) {
      if (this.toPackQueue.length === 0) {
        this.finishIdle()
      }
      return
    }
    this.draining = true
    void this.drainLoop()
  }

  private async drainLoop (): Promise<void> {
    try {
      while (this.toPackQueue.length > 0) {
        const packer = this.packer
        if (packer === null) {
          break
        }
        const key = this.toPackQueue.shift()!
        const chunk = this.toPackMap.get(key)
        this.toPackMap.delete(key)
        if (chunk === undefined) {
          continue
        }
        if (this.toPackQueue.length > this.settings.chunkPackerQueueMaxSize.value) {
          continue
        }
        try {
          const result = packer.pack(chunk)
          const message = isPromiseLike(result) ? await result : result
          this.updateCachedChunk(cacheMessageToChunk(message))
        } catch (error) {
          // in the case of an exception, keep consuming from the queue so as not to leak memory
          console.error(`Failed to pack chunk (${chunk.chunkX},${chunk.chunkZ}): ${String(error)}`)
        }
      }
    } finally {
      this.draining = false
      if (this.toPackQueue.length > 0) {
        this.pump()
      } else {
        this.finishIdle()
      }
    }
  }

  private finishIdle (): void {
    if (this.toPackQueue.length > 0) {
      return
    }
    if (this.pendingSave) {
      this.pendingSave = false
      this.saveRegions()
    }
    for (const retired of this.retiredOwnedPackers.splice(0)) {
      this.terminatePacker(retired)
    }
    for (const resolve of this.idleResolvers.splice(0)) {
      resolve()
    }
  }

  isCached (blockX: number, blockZ: number): boolean {
    const region = this.getRegion(blockX >> 9, blockZ >> 9)
    if (region === null) {
      return false
    }
    return region.isCached(blockX & 511, blockZ & 511)
  }

  regionLoaded (blockX: number, blockZ: number): boolean {
    return this.getRegion(blockX >> 9, blockZ >> 9) !== null
  }

  getLocationsOf (
    block: string,
    maximum: number,
    centerX: number,
    centerZ: number,
    maxRegionDistanceSq: number
  ): BlockPos[] {
    const res: BlockPos[] = []
    const centerRegionX = centerX >> 9
    const centerRegionZ = centerZ >> 9

    let searchRadius = 0
    while (searchRadius <= maxRegionDistanceSq) {
      for (let xoff = -searchRadius; xoff <= searchRadius; xoff++) {
        for (let zoff = -searchRadius; zoff <= searchRadius; zoff++) {
          const distance = xoff * xoff + zoff * zoff
          if (distance !== searchRadius) {
            continue
          }
          const regionX = xoff + centerRegionX
          const regionZ = zoff + centerRegionZ
          const region = this.getOrCreateRegion(regionX, regionZ)
          res.push(...region.getLocationsOf(block))
        }
      }
      if (res.length >= maximum) {
        return res
      }
      searchRadius++
    }
    return res
  }

  /** Stores a packed chunk in its region (used by the main thread when a pack result arrives). */
  updateCachedChunk (chunk: CachedChunk): void {
    const region = this.getOrCreateRegion(chunk.x >> 5, chunk.z >> 5)
    region.updateCachedChunk(chunk.x & 31, chunk.z & 31, chunk)
    this.chunkListener?.(chunk)
  }

  /** Directory of the region files (used by the scan worker to load cached regions off-thread). */
  getDirectory (): string {
    return this.directory
  }

  /** All cached chunks currently in memory (used to seed a freshly created worker mirror). */
  getAllCachedChunks (): CachedChunk[] {
    const res: CachedChunk[] = []
    for (const region of this.allRegions()) {
      res.push(...region.allChunks())
    }
    return res
  }

  getCachedChunk (chunkX: number, chunkZ: number): CachedChunk | null {
    const region = this.getRegion(chunkX >> 5, chunkZ >> 5)
    if (region === null) {
      return null
    }
    return region.getChunk(chunkX, chunkZ)
  }

  save (): void {
    this.saveRegions()
    if (this.draining || this.toPackQueue.length > 0) {
      // Pending packs will land after this save; write them out once the drain loop finishes.
      this.pendingSave = true
    }
  }

  private saveRegions (): void {
    if (!this.settings.chunkCaching.value) {
      // even if we aren't saving to disk, still delete expired old chunks from RAM
      for (const region of this.allRegions()) {
        for (const chunk of region.removeExpired()) {
          this.notifyEviction({ type: 'chunk', chunkX: chunk.x, chunkZ: chunk.z })
        }
      }
      this.prune()
      return
    }
    for (const region of this.allRegions()) {
      for (const chunk of region.removeExpired()) {
        this.notifyEviction({ type: 'chunk', chunkX: chunk.x, chunkZ: chunk.z })
      }
      region.save(this.directory)
    }
    this.prune()
  }

  /**
   * Delete regions that are too far from the player
   */
  private prune (): void {
    if (!this.settings.pruneRegionsFromRAM.value) {
      return
    }
    const pruneCenter = this.guessPosition()
    for (const region of this.allRegions()) {
      // doubles, not ints: past ~46k blocks away distX * distX overflowed, so far away regions could stay in ram forever
      const distX = ((region.getX() << 9) + 256) - pruneCenter.x
      const distZ = ((region.getZ() << 9) + 256) - pruneCenter.z
      const dist = Math.sqrt(distX * distX + distZ * distZ)
      if (dist > 1024) {
        this.cachedRegions.delete(this.getRegionID(region.getX(), region.getZ()))
        this.notifyEviction({ type: 'region', regionX: region.getX(), regionZ: region.getZ() })
      }
    }
  }

  /**
   * If we are still in this world and dimension, return player feet, otherwise return most recently modified chunk
   */
  private guessPosition (): BlockPos {
    if (this.positionProvider !== null) {
      const pos = this.positionProvider()
      if (pos !== null) {
        return pos
      }
    }
    let mostRecentlyModified: CachedChunk | null = null
    for (const region of this.allRegions()) {
      const chunk = region.mostRecentlyModified()
      if (chunk === null) {
        continue
      }
      if (mostRecentlyModified === null || mostRecentlyModified.cacheTimestamp < chunk.cacheTimestamp) {
        mostRecentlyModified = chunk
      }
    }
    if (mostRecentlyModified === null) {
      return new BlockPos(0, 0, 0)
    }
    return new BlockPos((mostRecentlyModified.x << 4) + 8, 0, (mostRecentlyModified.z << 4) + 8)
  }

  private allRegions (): CachedRegion[] {
    return [...this.cachedRegions.values()]
  }

  reloadAllFromDisk (): void {
    for (const region of this.allRegions()) {
      for (const chunk of region.load(this.directory)) {
        this.notifyEviction({ type: 'chunk', chunkX: chunk.x, chunkZ: chunk.z })
      }
      if (this.chunkListener !== null) {
        for (const chunk of region.allChunks()) {
          this.chunkListener(chunk)
        }
      }
    }
  }

  getRegion (regionX: number, regionZ: number): CachedRegion | null {
    return this.cachedRegions.get(this.getRegionID(regionX, regionZ)) ?? null
  }

  /**
   * Returns the region at the specified region coordinates. If a
   * region is not found, then a new one is created and loaded from disk.
   */
  private getOrCreateRegion (regionX: number, regionZ: number): CachedRegion {
    const existing = this.getRegion(regionX, regionZ)
    if (existing !== null) {
      return existing
    }
    const newRegion = new CachedRegion(regionX, regionZ, this.dimension, this.settings)
    newRegion.load(this.directory)
    const id = this.getRegionID(regionX, regionZ)
    // another synchronous caller cannot interleave here while load() is on the stack,
    // but keep the re-check for exact upstream parity.
    const raced = this.getRegion(regionX, regionZ)
    if (raced !== null) {
      return raced
    }
    this.cachedRegions.set(id, newRegion)
    if (this.chunkListener !== null) {
      for (const chunk of newRegion.allChunks()) {
        this.chunkListener(chunk)
      }
    }
    return newRegion
  }

  tryLoadFromDisk (regionX: number, regionZ: number): void {
    this.getOrCreateRegion(regionX, regionZ)
  }

  // ExploreProcess asks about every chunk it's considering every tick, and each one in a region that isn't loaded
  // yet used to get its own executor task. one per region is plenty.
  tryLoadFromDiskAsync (regionX: number, regionZ: number): void {
    const id = this.getRegionID(regionX, regionZ)
    if (this.pendingLoads.has(id)) {
      return
    }
    this.pendingLoads.add(id)
    queueMicrotask(() => {
      try {
        this.getOrCreateRegion(regionX, regionZ)
      } finally {
        this.pendingLoads.delete(id)
      }
    })
  }

  /**
   * Returns the region ID based on the region coordinates. 0 will be
   * returned if the specified region coordinates are out of bounds.
   */
  private getRegionID (regionX: number, regionZ: number): bigint {
    if (!this.isRegionInWorld(regionX, regionZ)) {
      return 0n
    }
    return BigInt.asIntN(
      64,
      (BigInt(regionX >>> 0) & 0xffffffffn) | ((BigInt(regionZ >>> 0) & 0xffffffffn) << 32n)
    )
  }

  private isRegionInWorld (regionX: number, regionZ: number): boolean {
    return regionX <= CachedWorld.REGION_MAX &&
      regionX >= -CachedWorld.REGION_MAX &&
      regionZ <= CachedWorld.REGION_MAX &&
      regionZ >= -CachedWorld.REGION_MAX
  }
}
