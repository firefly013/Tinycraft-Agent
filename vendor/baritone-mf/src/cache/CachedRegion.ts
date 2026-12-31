// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/CachedRegion.java

import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync, gzipSync } from 'node:zlib'
import { join } from 'node:path'
import { BlockPos } from '../api/utils/BlockPos'
import { Settings } from '../api/Settings'
import { BlockState } from '../utils/BlockState'
import { blockByName } from '../utils/Blocks'
import type { ChunkSnapshot } from '../utils/WorldView'
import type { ICachedRegion } from '../api/cache/ICachedRegion'
import { BitSet, CachedChunk } from './CachedChunk'
import { ChunkPacker } from './ChunkPacker'
import { ByteReader, ByteWriter, CacheFiles } from './CacheFiles'
import { worldHeight, type DimensionInfo } from './DimensionInfo'

/**
 * @author Brady
 * @since 8/3/2018
 */
export class CachedRegion implements ICachedRegion {
  private static readonly CHUNK_NOT_PRESENT = 0
  private static readonly CHUNK_PRESENT = 1

  /**
   * Magic value to detect invalid cache files, or incompatible cache files saved in an old version of Baritone
   */
  static readonly CACHED_REGION_MAGIC = 456022911

  /** All of the chunks in this region: A 32x32 array of them. */
  private readonly chunks: Array<Array<CachedChunk | null>> = Array.from(
    { length: 32 },
    () => new Array<CachedChunk | null>(32).fill(null)
  )

  /** The region x coordinate */
  private readonly x: number

  /** The region z coordinate */
  private readonly z: number

  private readonly dimension: DimensionInfo

  private readonly settings: Settings

  /** Has this region been modified since its most recent load or save */
  private hasUnsavedChanges: boolean

  constructor (x: number, z: number, dimension: DimensionInfo, settings?: Settings) {
    this.x = x
    this.z = z
    this.hasUnsavedChanges = false
    this.dimension = dimension
    this.settings = settings ?? new Settings()
  }

  getBlock (x: number, y: number, z: number): BlockState | null {
    const adjY = y - this.dimension.minY
    const chunk = this.chunks[x >> 4]?.[z >> 4] ?? null
    if (chunk !== null) {
      return chunk.getBlock(x & 15, adjY, z & 15, this.dimension)
    }
    return null
  }

  getBlockPos (pos: BlockPos): BlockState | null {
    return this.getBlock(pos.x, pos.y, pos.z)
  }

  isCached (x: number, z: number): boolean {
    return (this.chunks[x >> 4]?.[z >> 4] ?? null) !== null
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

  /** All chunks currently held in this region (used to notify the worker mirror on load). */
  allChunks (): CachedChunk[] {
    const res: CachedChunk[] = []
    for (let x = 0; x < 32; x++) {
      for (let z = 0; z < 32; z++) {
        const chunk = this.chunks[x]![z]
        if (chunk !== null && chunk !== undefined) {
          res.push(chunk)
        }
      }
    }
    return res
  }

  /**
   * Returns the chunk at the given absolute chunk coordinates, or null if it
   * is not cached or belongs to a different region.
   */
  getChunk (chunkX: number, chunkZ: number): CachedChunk | null {
    if ((chunkX >> 5) !== this.x || (chunkZ >> 5) !== this.z) {
      return null
    }
    return this.chunks[chunkX & 31]?.[chunkZ & 31] ?? null
  }

  /** Packs a snapshot with ChunkPacker and stores it in this region. */
  packChunk (snapshot: ChunkSnapshot, dimension: DimensionInfo = this.dimension): CachedChunk {
    if ((snapshot.chunkX >> 5) !== this.x || (snapshot.chunkZ >> 5) !== this.z) {
      throw new Error(
        `Chunk (${snapshot.chunkX},${snapshot.chunkZ}) does not belong to region (${this.x},${this.z})`
      )
    }
    const chunk = ChunkPacker.packChunk(snapshot, dimension, this.settings)
    this.updateCachedChunk(snapshot.chunkX & 31, snapshot.chunkZ & 31, chunk)
    return chunk
  }

  updateCachedChunk (chunkX: number, chunkZ: number, chunk: CachedChunk): void {
    this.chunks[chunkX]![chunkZ] = chunk
    this.hasUnsavedChanges = true
  }

  save (directory: string): void {
    if (!this.hasUnsavedChanges) {
      return
    }
    this.removeExpired()
    try {
      mkdirSync(directory, { recursive: true })
      const regionFile = CachedRegion.getRegionFile(directory, this.x, this.z)
      const tempFile = `${regionFile}.tmp`
      const out = new ByteWriter(65536)
      out.writeInt(CachedRegion.CACHED_REGION_MAGIC)
      for (let x = 0; x < 32; x++) {
        for (let z = 0; z < 32; z++) {
          const chunk = this.chunks[x]![z] ?? null
          if (chunk === null) {
            out.writeByte(CachedRegion.CHUNK_NOT_PRESENT)
          } else {
            out.writeByte(CachedRegion.CHUNK_PRESENT)
            const chunkBytes = chunk.toByteArray()
            out.writeBytes(chunkBytes)
            // fills the empty 0s that should be trailing to fill up the space
            out.writeZeros(chunk.sizeInBytes - chunkBytes.length)
          }
        }
      }
      for (let x = 0; x < 32; x++) {
        for (let z = 0; z < 32; z++) {
          const chunk = this.chunks[x]![z] ?? null
          if (chunk !== null) {
            const overview = chunk.getOverview()
            for (let i = 0; i < 256; i++) {
              out.writeUTF(overview[i]!.getBlock().name)
            }
          }
        }
      }
      for (let x = 0; x < 32; x++) {
        for (let z = 0; z < 32; z++) {
          const chunk = this.chunks[x]![z] ?? null
          if (chunk === null) {
            continue
          }
          const locs = chunk.getRelativeBlocks()
          out.writeShort(locs.size)
          for (const [name, positions] of locs.entries()) {
            out.writeUTF(name)
            out.writeShort(positions.length)
            for (const pos of positions) {
              out.writeByte(((pos.z << 4) | pos.x) & 0xff)
              out.writeInt(pos.y - this.dimension.minY)
            }
          }
        }
      }
      for (let x = 0; x < 32; x++) {
        for (let z = 0; z < 32; z++) {
          const chunk = this.chunks[x]![z] ?? null
          if (chunk !== null) {
            out.writeLong(chunk.cacheTimestamp)
          }
        }
      }
      writeFileSync(tempFile, gzipSync(out.toBuffer()))
      CacheFiles.moveIntoPlace(tempFile, regionFile)
      this.hasUnsavedChanges = false
    } catch (error) {
      // Upstream catches and prints but keeps running; log explicitly instead of letting it vanish.
      console.error(`Failed to save region ${this.x},${this.z}: ${String(error)}`)
    }
  }

  /** Loads the region, returning chunks that were dropped as expired during load. */
  load (directory: string): CachedChunk[] {
    try {
      mkdirSync(directory, { recursive: true })
      const regionFile = CachedRegion.getRegionFile(directory, this.x, this.z)
      if (!existsSync(regionFile)) {
        return []
      }
      const payload = gunzipSync(readFileSync(regionFile))
      const input = new ByteReader(payload)
      const magic = input.readInt()
      if (magic !== CachedRegion.CACHED_REGION_MAGIC) {
        // in the future, if we change the format on disk
        // we can keep converters for the old format
        // by switching on the magic value, and either loading it normally, or loading through a converter.
        throw new Error(`Bad magic value ${magic}`)
      }
      const present: boolean[][] = Array.from({ length: 32 }, () => new Array<boolean>(32).fill(false))
      const bitSets: Array<Array<BitSet | null>> = Array.from({ length: 32 }, () => new Array<BitSet | null>(32).fill(null))
      const location: Array<Array<Map<string, BlockPos[]> | null>> = Array.from(
        { length: 32 }, () => new Array<Map<string, BlockPos[]> | null>(32).fill(null)
      )
      const overview: Array<Array<BlockState[] | null>> = Array.from(
        { length: 32 }, () => new Array<BlockState[] | null>(32).fill(null)
      )
      const cacheTimestamp: number[][] = Array.from({ length: 32 }, () => new Array<number>(32).fill(0))
      const height = worldHeight(this.dimension)
      const chunkSizeInBytes = CachedChunk.sizeInBytes(CachedChunk.size(height))

      for (let x = 0; x < 32; x++) {
        for (let z = 0; z < 32; z++) {
          const isChunkPresent = input.readUnsignedByte()
          switch (isChunkPresent) {
            case CachedRegion.CHUNK_PRESENT: {
              const bytes = input.readBytes(chunkSizeInBytes)
              bitSets[x]![z] = BitSet.valueOf(bytes)
              location[x]![z] = new Map()
              // this is top block in columns
              overview[x]![z] = new Array<BlockState>(256)
              present[x]![z] = true
              break
            }
            case CachedRegion.CHUNK_NOT_PRESENT:
              break
            default:
              throw new Error('Malformed stream')
          }
        }
      }
      for (let x = 0; x < 32; x++) {
        for (let z = 0; z < 32; z++) {
          if (present[x]![z]) {
            const columnOverview = overview[x]![z]!
            for (let i = 0; i < 256; i++) {
              columnOverview[i] = BlockState.fromName(input.readUTF())
            }
          }
        }
      }
      for (let x = 0; x < 32; x++) {
        for (let z = 0; z < 32; z++) {
          if (present[x]![z]) {
            const locsByType = location[x]![z]!
            // 16 * 16 * 256 = 65536 so a short is enough
            // haha jokes on leijurv, java doesn't have unsigned types so that isn't correct
            //   also why would you have more than 32767 special blocks in a chunk
            // haha double jokes on you now it works for 65535 not just 32767
            const numSpecialBlockTypes = input.readShort() & 0xffff
            for (let i = 0; i < numSpecialBlockTypes; i++) {
              const blockName = input.readUTF()
              blockByName(blockName)
              const locs: BlockPos[] = []
              locsByType.set(blockName, locs)
              let numLocations = input.readShort() & 0xffff
              if (numLocations === 0) {
                // an entire chunk full of air can happen in the end
                numLocations = 65536
              }
              for (let j = 0; j < numLocations; j++) {
                const xz = input.readUnsignedByte()
                const X = xz & 0x0f
                const Z = (xz >>> 4) & 0x0f
                const Y = input.readInt()
                locs.push(new BlockPos(X, Y + this.dimension.minY, Z))
              }
            }
          }
        }
      }
      for (let x = 0; x < 32; x++) {
        for (let z = 0; z < 32; z++) {
          if (present[x]![z]) {
            cacheTimestamp[x]![z] = Number(input.readLong())
          }
        }
      }
      // only if the entire file was uncorrupted do we actually set the chunks
      for (let x = 0; x < 32; x++) {
        for (let z = 0; z < 32; z++) {
          if (present[x]![z]) {
            const chunkX = x + 32 * this.x
            const chunkZ = z + 32 * this.z
            this.chunks[x]![z] = new CachedChunk(
              chunkX,
              chunkZ,
              height,
              bitSets[x]![z]!,
              overview[x]![z]!,
              location[x]![z]!,
              cacheTimestamp[x]![z]!
            )
          }
        }
      }
      const removed = this.removeExpired()
      this.hasUnsavedChanges = false
      return removed
    } catch (error) {
      // corrupted files can cause errors as well as IO exceptions; upstream catches and keeps going
      console.error(`Failed to load region ${this.x},${this.z}: ${String(error)}`)
      return []
    }
  }

  /** Removes chunks older than cachedChunksExpirySeconds and returns them in grid order. */
  removeExpired (): CachedChunk[] {
    const expiry = this.settings.cachedChunksExpirySeconds.value
    if (expiry < 0) {
      return []
    }
    const now = Date.now()
    const oldestAcceptableAge = now - expiry * 1000
    const removed: CachedChunk[] = []
    for (let x = 0; x < 32; x++) {
      for (let z = 0; z < 32; z++) {
        const chunk = this.chunks[x]![z]
        if (chunk !== null && chunk !== undefined && chunk.cacheTimestamp < oldestAcceptableAge) {
          this.chunks[x]![z] = null
          removed.push(chunk)
        }
      }
    }
    return removed
  }

  mostRecentlyModified (): CachedChunk | null {
    let recent: CachedChunk | null = null
    for (let x = 0; x < 32; x++) {
      for (let z = 0; z < 32; z++) {
        const chunk = this.chunks[x]![z] ?? null
        if (chunk === null) {
          continue
        }
        if (recent === null || chunk.cacheTimestamp > recent.cacheTimestamp) {
          recent = chunk
        }
      }
    }
    return recent
  }

  getX (): number {
    return this.x
  }

  getZ (): number {
    return this.z
  }

  private static getRegionFile (cacheDir: string, regionX: number, regionZ: number): string {
    return join(cacheDir, `r.${regionX}.${regionZ}.bcr`)
  }
}
