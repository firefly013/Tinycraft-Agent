// Read-only cached-world mirror owned by the path worker. Rehydrates CachedChunks
// serialized by the main thread so BlockStateInterface can fall back to cached
// blocks for unloaded chunks.

import type { CachedChunk } from '../cache/CachedChunk'
import { cacheMessageToChunk } from './cacheSerialize'
import type { DimensionInfo } from '../cache/DimensionInfo'
import { BlockPos } from '../api/utils/BlockPos'
import type { BlockState } from '../utils/BlockState'
import type { ICachedRegion } from '../api/cache/ICachedRegion'
import type { ICachedWorld } from '../api/cache/ICachedWorld'
import type { IWorldData } from '../api/cache/IWorldData'
import type { IWaypointCollection } from '../api/cache/IWaypointCollection'
import type { CacheChunkMessage } from './protocol'

export class MirrorCachedRegion implements ICachedRegion {
  /** 32x32 chunk grid matching CachedRegion's iteration order for deterministic locations. */
  private readonly chunks: Array<Array<CachedChunk | null>> = Array.from(
    { length: 32 },
    () => new Array<CachedChunk | null>(32).fill(null)
  )
  private readonly x: number
  private readonly z: number
  private readonly dimension: DimensionInfo
  private count = 0

  constructor (x: number, z: number, dimension: DimensionInfo) {
    this.x = x
    this.z = z
    this.dimension = dimension
  }

  get chunkCount (): number {
    return this.count
  }

  putChunk (message: CacheChunkMessage): void {
    this.putCachedChunk(cacheMessageToChunk(message))
  }

  putCachedChunk (chunk: CachedChunk): void {
    const keyX = chunk.x & 31
    const keyZ = chunk.z & 31
    if (this.chunks[keyX]![keyZ] === null) {
      this.count++
    }
    this.chunks[keyX]![keyZ] = chunk
  }

  removeChunk (chunkX: number, chunkZ: number): boolean {
    const keyX = chunkX & 31
    const keyZ = chunkZ & 31
    if (this.chunks[keyX]![keyZ] === null) {
      return false
    }
    this.chunks[keyX]![keyZ] = null
    this.count--
    return true
  }

  /** x and z are region-local (0..511); y is a world y coordinate (as ICachedRegion consumers pass). */
  getBlock (x: number, y: number, z: number): BlockState | null {
    const adjY = y - this.dimension.minY
    const chunk = this.chunks[x >> 4]?.[z >> 4] ?? null
    if (chunk === null) {
      return null
    }
    return chunk.getBlock(x & 15, adjY, z & 15, this.dimension)
  }

  getBlockPos (pos: BlockPos): BlockState | null {
    return this.getBlock(pos.x, pos.y, pos.z)
  }

  isCached (blockX: number, blockZ: number): boolean {
    return (this.chunks[blockX >> 4]?.[blockZ >> 4] ?? null) !== null
  }

  getLocationsOf (block: string): BlockPos[] {
    const res: BlockPos[] = []
    for (let chunkX = 0; chunkX < 32; chunkX++) {
      for (let chunkZ = 0; chunkZ < 32; chunkZ++) {
        const chunk = this.chunks[chunkX]![chunkZ]
        if (chunk === null || chunk === undefined) {
          continue
        }
        const locs = chunk.getAbsoluteBlocks(block)
        if (locs !== null) {
          res.push(...locs)
        }
      }
    }
    return res
  }

  getX (): number {
    return this.x
  }

  getZ (): number {
    return this.z
  }
}

export class MirrorCachedWorld implements ICachedWorld {
  private readonly regions = new Map<string, MirrorCachedRegion>()
  private readonly dimension: DimensionInfo
  private revisionValue = 0

  constructor (dimension: DimensionInfo) {
    this.dimension = dimension
  }

  /** Monotonic revision of the cached-chunk mirror contents (included in BreakGuardWorld.revision). */
  get revision (): number {
    return this.revisionValue
  }

  getDimension (): DimensionInfo {
    return this.dimension
  }

  get chunkCount (): number {
    let count = 0
    for (const region of this.regions.values()) {
      count += region.chunkCount
    }
    return count
  }

  get regionCount (): number {
    return this.regions.size
  }

  private regionFor (chunkX: number, chunkZ: number): MirrorCachedRegion {
    const regionX = chunkX >> 5
    const regionZ = chunkZ >> 5
    const key = `${regionX},${regionZ}`
    let region = this.regions.get(key)
    if (region === undefined) {
      region = new MirrorCachedRegion(regionX, regionZ, this.dimension)
      this.regions.set(key, region)
    }
    return region
  }

  putChunk (message: CacheChunkMessage): void {
    this.regionFor(message.x, message.z).putChunk(message)
    this.revisionValue++
  }

  /** Used by the scan worker when loading an uncached region from disk off the main thread. */
  putCachedChunk (chunk: CachedChunk): void {
    this.regionFor(chunk.x, chunk.z).putCachedChunk(chunk)
    this.revisionValue++
  }

  evictChunk (chunkX: number, chunkZ: number): void {
    this.revisionValue++
    const regionX = chunkX >> 5
    const regionZ = chunkZ >> 5
    const key = `${regionX},${regionZ}`
    const region = this.regions.get(key)
    if (region === undefined) {
      return
    }
    region.removeChunk(chunkX, chunkZ)
    if (region.chunkCount === 0) {
      this.regions.delete(key)
    }
  }

  evictRegion (regionX: number, regionZ: number): void {
    this.revisionValue++
    const key = `${regionX},${regionZ}`
    this.regions.delete(key)
  }

  getRegion (regionX: number, regionZ: number): ICachedRegion | null {
    return this.regions.get(`${regionX},${regionZ}`) ?? null
  }

  isCached (blockX: number, blockZ: number): boolean {
    const region = this.regions.get(`${blockX >> 9},${blockZ >> 9}`)
    return region !== undefined && region.isCached(blockX & 511, blockZ & 511)
  }

  // The mirror is read-only on the worker thread; write-path methods are unreachable by design.
  queueForPacking (): void {
    throw new Error('MirrorCachedWorld is read-only')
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
          const region = this.regions.get(`${xoff + centerRegionX},${zoff + centerRegionZ}`)
          if (region !== undefined) {
            res.push(...region.getLocationsOf(block))
          }
        }
      }
      if (res.length >= maximum) {
        return res
      }
      searchRadius++
    }
    return res
  }

  reloadAllFromDisk (): void {}

  save (): void {}
}

class EmptyWaypointCollection implements IWaypointCollection {
  addWaypoint (): void {}
  removeWaypoint (): void {}
  getMostRecentByTag (): null { return null }
  getByTag (): Set<never> { return new Set() }
  getAllWaypoints (): Set<never> { return new Set() }
}

export function mirrorWorldData (cachedWorld: ICachedWorld): IWorldData {
  const waypoints = new EmptyWaypointCollection()
  return {
    getCachedWorld: () => cachedWorld,
    getWaypoints: () => waypoints
  }
}
