// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/pathfinder/BaritoneRegion.java
import { readFileSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { Chunk } from './Chunk'
import { Dimension } from './NetherPathfinder'

/** Reads the chunks of one of Baritone's cached region files ({@code r.X.Z.bcr}). */
export class BaritoneRegion {
  private static readonly CACHED_REGION_MAGIC = 456022911

  private constructor () {}

  /**
   * The dimension of a Baritone cache directory such as {@code .../the_nether_128/cache},
   * or null if the directory is not one.
   */
  static dimensionOf (dir: string): Dimension | null {
    const parent = dirname(dir)
    const name = basename(parent)
    switch (name) {
      case 'the_nether_128': return Dimension.NETHER
      case 'overworld_384': return Dimension.OVERWORLD
      case 'the_end_256': return Dimension.END
      default: return null
    }
  }

  static regionFile (dir: string, regionX: number, regionZ: number): string {
    return join(dir, `r.${regionX}.${regionZ}.bcr`)
  }

  /** Reads the region file for (regionX, regionZ) under dir, if there is one. Returns whether a file was read. */
  static load (dir: string, regionX: number, regionZ: number, sink: ChunkSink): boolean {
    const dim = BaritoneRegion.dimensionOf(dir)
    if (dim === null) {
      return false
    }
    const file = BaritoneRegion.regionFile(dir, regionX, regionZ)
    let isFile = false
    try {
      isFile = statSync(file).isFile()
    } catch {
      isFile = false
    }
    if (!isFile) {
      return false
    }
    try {
      // GZIPInputStream(Files.newInputStream(file), 1 << 16)
      BaritoneRegion.parse(gunzipSync(readFileSync(file)), regionX, regionZ, dim, sink)
    } catch (e) {
      process.stderr.write(`[nether-pathfinder] exception thrown parsing region ${regionX},${regionZ}: ${String(e)}\n`)
    }
    return true
  }

  /** Parses an already decompressed region stream. */
  static parse (raw: Uint8Array, regionX: number, regionZ: number, dimension: Dimension, sink: ChunkSink): void {
    const buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
    let offset = 0
    const magic = buf.readInt32BE(offset)
    offset += 4
    if (magic !== BaritoneRegion.CACHED_REGION_MAGIC) {
      process.stderr.write(`[nether-pathfinder] bad magic for baritone region ${regionX},${regionZ}\n`)
      return
    }
    const height = dimension === Dimension.OVERWORLD ? 384 : 256
    const dataLength = (2 * 16 * 16 * height) / 8
    for (let x = 0; x < 32; x++) {
      for (let z = 0; z < 32; z++) {
        const present = buf.readUInt8(offset)
        offset += 1
        if (present === 1) {
          const data = buf.subarray(offset, offset + dataLength)
          if (data.length !== dataLength) {
            throw new RangeError('unexpected end of region file')
          }
          offset += dataLength
          sink(x + 32 * regionX, z + 32 * regionZ, BaritoneRegion.parseChunk(height, data))
        }
      }
    }
  }

  private static positionIndex (x: number, y: number, z: number): number {
    return (x << 1) | (z << 5) | (y << 9)
  }

  /**
   * The two bits at bit index i, as {@code BitSet.toByteArray()} lays them out: bit n is in byte
   * n / 8 at position n % 8, the lowest bit first. The native reader took a byte's bits from the
   * top down, which mirrored every aligned run of four blocks along x.
   */
  private static get2Bits (i: number, data: Uint8Array): number {
    return (data[i >> 3]! >> (i & 7)) & 0b11
  }

  private static parseChunk (height: number, data: Uint8Array): Chunk {
    const chunk = new Chunk()
    for (let y = 0; y < height; y++) {
      for (let z = 0; z < 16; z++) {
        for (let x = 0; x < 16; x++) {
          if (BaritoneRegion.get2Bits(BaritoneRegion.positionIndex(x, y, z), data) !== 0) {
            chunk.setBlock(x, y, z, true)
          }
        }
      }
    }
    return chunk
  }
}

/** What the reader hands each chunk it finds. */
export type ChunkSink = (chunkX: number, chunkZ: number, chunk: Chunk) => void
