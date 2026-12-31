// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/pathfinder/NetherPathfinder.java
import { BaritoneRegion } from './BaritoneRegion'
import { Chunk } from './Chunk'
import { ChunkGeneratorHell } from './ChunkGeneratorHell'
import { PathFinder, PathType } from './PathFinder'
import { PathSegment } from './PathSegment'
import { Raytracer } from './Raytracer'
import { Size } from './Size'
import { seedToBigInt } from '../seed'

export enum CacheMiss {
  GENERATE = 'GENERATE',
  AIR = 'AIR',
  SOLID = 'SOLID'
}

export enum Dimension {
  OVERWORLD = 'OVERWORLD',
  NETHER = 'NETHER',
  END = 'END'
}

/** A chunk in the table, where it is, and whether it came from the game or was made up. */
export class Entry {
  constructor (
    public readonly fromCaller: boolean,
    public readonly chunk: Chunk,
    public readonly x: number,
    public readonly z: number
  ) {}
}

/**
 * A pathfinder and raytracer over a cache of one-bit-per-block chunks, for flying the nether by
 * elytra. One instance is what the native library called a context: a world's seed and dimension,
 * the chunks it has been given or has generated, and a search that can be cancelled.
 */
export class NetherPathfinder {
  static readonly CacheMiss = CacheMiss
  static readonly Dimension = Dimension

  private static readonly AIR_ENTRY = new Entry(false, Chunk.AIR, 0, 0)

  private readonly chunks = new Map<bigint, Entry>()
  private readonly checkedRegions = new Set<bigint>()
  private cancelFlag: Int32Array = new Int32Array(new SharedArrayBuffer(4))
  private regionLoadedListener: ((regionX: number, regionZ: number) => void) | null = null
  private chunkGeneratedListener: ((chunkX: number, chunkZ: number, chunk: Chunk) => void) | null = null
  private readonly generator: ChunkGeneratorHell
  private readonly baritoneCache: string | null
  private readonly seed: number | bigint
  private readonly dimension: Dimension
  readonly maxHeight: number

  /**
   * @param seed                      the world seed, for generating terrain where no chunk is known
   * @param baritoneCacheDirCanBeNull Baritone's region directory for the dimension, whose chunks a search loads as it reaches them; or null
   * @param dimension                 the dimension the chunks are from, which decides their height
   * @param maxHeight                 the height the search and rays stay under, 1 to 384
   */
  constructor (seed: number | bigint, baritoneCacheDirCanBeNull: string | null, dimension: Dimension, maxHeight: number) {
    if (dimension == null) {
      throw new TypeError('dimension')
    }
    if (maxHeight <= 0 || maxHeight > Chunk.HEIGHT) {
      throw new RangeError('Invalid max height (must be between 0 and 384)')
    }
    this.seed = seed
    this.baritoneCache = baritoneCacheDirCanBeNull
    this.dimension = dimension
    this.maxHeight = maxHeight
    this.generator = ChunkGeneratorHell.fromSeed(seedToBigInt(seed))
  }

  getSeed (): number | bigint {
    return this.seed
  }

  /**
   * Uses an externally shared cancellation flag (the worker boundary cannot deliver a message
   * while a synchronous search is running). The flag is cleared on the way out of a search,
   * matching the built-in flag's semantics.
   */
  setCancelFlag (flag: Int32Array): void {
    if (flag.length < 1) {
      throw new RangeError('cancelFlag must have at least one element')
    }
    this.cancelFlag = flag
  }

  /** Reports each Baritone cache region read from disk (the worker mirrors these into the main context). */
  setRegionLoadedListener (listener: ((regionX: number, regionZ: number) => void) | null): void {
    this.regionLoadedListener = listener
  }

  /** Reports each terrain chunk generated from the seed (the worker mirrors these into the main context). */
  setChunkGeneratedListener (listener: ((chunkX: number, chunkZ: number, chunk: Chunk) => void) | null): void {
    this.chunkGeneratedListener = listener
  }

  getDimension (): Dimension {
    return this.dimension
  }

  getMaxHeight (): number {
    return this.maxHeight
  }

  close (): void {
    this.cancel()
    this.chunks.clear()
    this.checkedRegions.clear()
  }

  /**
   * The table's key for chunk (x, z). The pair packed into a long would do, but the table hashes a
   * Long to its upper half xor its lower half, x ^ z, which over the chunks around a player takes
   * a few dozen values and turns the table's bins into trees that every lookup then walks; so the
   * packed pair is multiplied by an odd constant, a bijection that spreads every bit of both
   * halves over the upper one. The key is not decoded anywhere: an entry knows its own position.
   */
  static key (x: number, z: number): bigint {
    return BigInt.asIntN(64, (((BigInt(x) << 32n) | (BigInt(z) & 0xffffffffn)) * 0x9e3779b97f4a7c15n))
  }

  private static inBounds (y: number): boolean {
    return y >= 0 && y < Chunk.HEIGHT
  }

  // ---- the chunk table ----

  /** Inserts a new, empty chunk from the game at (x, z), replacing any chunk there, and returns it to be filled. */
  allocateAndInsertChunk (x: number, z: number): Chunk {
    const chunk = new Chunk()
    this.chunks.set(NetherPathfinder.key(x, z), new Entry(true, chunk, x, z))
    return chunk
  }

  /** The chunk at (x, z), or the shared all-solid or all-air chunk if there is none. Do not write to the shared ones. */
  getChunkOrDefault (x: number, z: number, solid: boolean): Chunk {
    const e = this.chunks.get(NetherPathfinder.key(x, z))
    return e !== undefined ? e.chunk : (solid ? Chunk.SOLID : Chunk.AIR)
  }

  /**
   * Inserts a chunk that was generated elsewhere (not given by the game) without replacing an
   * existing caller/cache chunk, matching getOrGenChunk's race handling.
   */
  insertGeneratedChunk (x: number, z: number, chunk: Chunk): void {
    const key = NetherPathfinder.key(x, z)
    if (!this.chunks.has(key)) {
      this.chunks.set(key, new Entry(false, chunk, x, z))
    }
  }

  /** The chunk at (x, z), or null. */
  getChunk (x: number, z: number): Chunk | null {
    const e = this.chunks.get(NetherPathfinder.key(x, z))
    return e !== undefined ? e.chunk : null
  }

  hasChunkFromCaller (x: number, z: number): boolean {
    const e = this.chunks.get(NetherPathfinder.key(x, z))
    return e !== undefined && e.fromCaller
  }

  /** Whether the table holds chunk (x, z), whichever way it got there. */
  hasChunk (x: number, z: number): boolean {
    return this.chunks.has(NetherPathfinder.key(x, z))
  }

  /**
   * Forgets every chunk more than maxDistanceBlocks (in whole chunks) from (chunkX, chunkZ), and that the Baritone
   * regions they were in have been read, so a search that comes back this way reads those regions again.
   */
  cullFarChunks (chunkX: number, chunkZ: number, maxDistanceBlocks: number): void {
    const distChunks = Math.trunc(maxDistanceBlocks / 16)
    const distSq = distChunks * distChunks
    // checkedRegions used to stay as it was, so once a region's chunks got culled, tryLoadRegion thought it had
    // already read that region and flying back over it saw nothing but fake chunks. reloading a region that
    // only lost some chunks is fine, the ones still here win (putIfAbsent)
    const culledRegions = new Set<bigint>()
    for (const [key, entry] of this.chunks) {
      const dx = entry.x - chunkX
      const dz = entry.z - chunkZ
      if (dx * dx + dz * dz > distSq) {
        culledRegions.add(NetherPathfinder.key(entry.x >> 5, entry.z >> 5))
        this.chunks.delete(key)
      }
    }
    for (const region of culledRegions) {
      this.checkedRegions.delete(region)
    }
  }

  /** How many chunks the table holds. */
  chunkCount (): number {
    return this.chunks.size
  }

  // ---- searching ----

  /**
   * A path from (x1, y1, z1) towards (x2, y2, z2), or null if none was found in time or the
   * search was cancelled. The segment is finished if it reached the goal.
   *
   * @param atLeastX4               do not squeeze through cubes smaller than 4 blocks
   * @param refine                  drop points that are visible from an earlier one
   * @param failTimeoutInMillis     give up after this long with nothing; 0 for 30 seconds
   * @param defaultAirElseGenerate  treat unknown chunks as air, instead of generating them from the seed
   * @param fakeChunkCost           the cost of a step through a chunk that was not given by the game, against 1 for one that was
   */
  pathFind (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, atLeastX4: boolean, refine: boolean, failTimeoutInMillis: number, defaultAirElseGenerate: boolean, fakeChunkCost: number): PathSegment | null {
    if (!NetherPathfinder.inBounds(y1) || !NetherPathfinder.inBounds(y2)) {
      throw new RangeError('Invalid y1 or y2')
    }
    // The flag is cleared when the search ends, not when one starts. Clearing it here would
    // drop a cancel that arrived while this call was still queued behind the lock -- which is
    // exactly the cancel that destroy() sends -- and that search would then run to its full
    // timeout holding the lock. Clearing on the way out instead means a cancellation is
    // honoured by the search it was aimed at and never leaks into the search after it.
    try {
      const size = atLeastX4 ? Size.X4 : Size.X2
      const start = PathFinder.findAir(this, size, x1, y1, z1, defaultAirElseGenerate)
      const goal = PathFinder.findAir(this, size, x2, y2, z2, defaultAirElseGenerate)
      const path = PathFinder.findPathSegment(this, start, goal, atLeastX4, failTimeoutInMillis, defaultAirElseGenerate, fakeChunkCost)
      if (path === null) {
        return null
      }
      return new PathSegment(path.type === PathType.FINISHED, refine ? Raytracer.refine(this, path.blocks) : path.blocks)
    } finally {
      Atomics.store(this.cancelFlag, 0, 0)
    }
  }

  /** Asks a running search to stop. Returns whether it had already been asked. */
  cancel (): boolean {
    return Atomics.exchange(this.cancelFlag, 0, 1) !== 0
  }

  isCancelled (): boolean {
    return Atomics.load(this.cancelFlag, 0) !== 0
  }

  clearCancelled (): boolean {
    return Atomics.exchange(this.cancelFlag, 0, 0) !== 0
  }

  // ---- for the search and the rays ----

  getChunkOrAir (cx: number, cz: number): Entry {
    const e = this.chunks.get(NetherPathfinder.key(cx, cz))
    return e !== undefined ? e : NetherPathfinder.AIR_ENTRY
  }

  getRealChunkOrDefault (cx: number, cz: number, solid: boolean): Chunk {
    const e = this.chunks.get(NetherPathfinder.key(cx, cz))
    if (e === undefined || !e.fromCaller) {
      return solid ? Chunk.SOLID : Chunk.AIR
    }
    return e.chunk
  }

  /** The chunk at (cx, cz), generated from the seed and inserted if there is none. */
  getOrGenChunk (cx: number, cz: number): Chunk {
    const key = NetherPathfinder.key(cx, cz)
    const e = this.chunks.get(key)
    if (e !== undefined) {
      return e.chunk
    }
    const chunk = this.generator.generateChunk(cx, cz)
    const previous = this.chunks.get(key)
    if (previous !== undefined) {
      return previous.chunk
    }
    this.chunks.set(key, new Entry(false, chunk, cx, cz))
    this.chunkGeneratedListener?.(cx, cz, chunk)
    // someone else generated this chunk while we were generating it
    return chunk
  }

  getRealChunkFromCacheOrFakeChunkMaybeGen (cx: number, cz: number, fakeChunkMode: CacheMiss): Chunk {
    if (fakeChunkMode === CacheMiss.GENERATE) {
      return this.getOrGenChunk(cx, cz)
    }
    return this.getRealChunkOrDefault(cx, cz, fakeChunkMode === CacheMiss.SOLID)
  }

  /**
   * Loads the Baritone region holding chunk (cx, cz) the first time it is asked about. A chunk
   * that is already in the table wins over the file's. Returns the milliseconds spent on the file.
   */
  tryLoadRegion (cx: number, cz: number): number {
    if (this.baritoneCache === null) {
      return 0
    }
    const regionX = cx >> 5
    const regionZ = cz >> 5
    const regionKey = NetherPathfinder.key(regionX, regionZ)
    if (this.checkedRegions.has(regionKey)) {
      return 0
    }
    this.checkedRegions.add(regionKey)
    const t1 = Date.now()
    const read = BaritoneRegion.load(this.baritoneCache, regionX, regionZ,
      (x, z, chunk) => {
        const k = NetherPathfinder.key(x, z)
        if (!this.chunks.has(k)) {
          this.chunks.set(k, new Entry(true, chunk, x, z))
        }
      })
    if (read) {
      this.regionLoadedListener?.(regionX, regionZ)
    }
    return read ? Date.now() - t1 : 0
  }
}

