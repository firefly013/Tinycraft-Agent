// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/pathfinder/Chunk.java
import { Size } from './Size'

/**
 * A 16 by 384 by 16 column of blocks, one bit each, laid out as an octree so that a cube of 2, 4,
 * 8 or 16 blocks can be tested for emptiness with a few long reads. The layout is the native
 * library's: 24 sections of 16x16x16 blocks (512 bytes each); a section is 8 x8 cubes of 64 bytes; an
 * x8 is 8 x4 cubes of 8 bytes; an x4 is 8 x2 cubes of one byte; the 8 bits of that byte are the
 * blocks. A section in which no block has been set is not allocated. Beside the sections, one byte per
 * section says which of its x8 cubes hold a block, so that the question a search asks first and a ray
 * asks of every x16 and x8 it enters, whether a cube that big is empty, is a bit test rather than a
 * scan of 64 or 8 longs.
 * <p>
 * Sections are stored here as 128 little-endian 32-bit words rather than 64 Java longs; the bit
 * layout and the bytes {@link toBytes} produces are the same.
 */
export class Chunk {
  static readonly HEIGHT = 384
  static readonly SECTIONS = 24
  static readonly SECTION_LONGS = 64 // 512 bytes
  static readonly X8_BYTES = 64
  static readonly X4_BYTES = 8

  /** A chunk with no blocks. Shared; writes to it throw. */
  static readonly AIR: Chunk = new Chunk(false)
  /** A chunk with every block solid. Shared; writes to it throw. */
  static readonly SOLID: Chunk = new Chunk(true)

  private readonly sections: (Uint32Array | null)[] = new Array<Uint32Array | null>(Chunk.SECTIONS).fill(null)
  /** Bit i of entry s says whether x8 cube i of section s holds a block; a section that is null has 0. */
  private readonly filledBytes: Uint8Array = new Uint8Array(Chunk.SECTIONS)
  private readonly shared: boolean

  constructor (solid?: boolean) {
    if (solid === undefined) {
      this.shared = false
      return
    }
    this.shared = true
    if (solid) {
      for (let i = 0; i < Chunk.SECTIONS; i++) {
        const section = new Uint32Array(Chunk.SECTION_LONGS * 2)
        section.fill(0xffffffff)
        this.sections[i] = section
        this.filledBytes[i] = 0xff
      }
    }
  }

  // index math, the same as the native Chunk.h
  static x8Index (x: number, y: number, z: number): number {
    return ((x & 8) >> 1) | ((y & 8) >> 2) | ((z & 8) >> 3)
  }

  static x4Index (x: number, y: number, z: number): number {
    return (x & 4) | ((y & 4) >> 1) | ((z & 4) >> 2)
  }

  static x2Index (x: number, y: number, z: number): number {
    return ((x & 2) << 1) | (y & 2) | ((z & 2) >> 1)
  }

  static bitIndex (x: number, y: number, z: number): number {
    return ((x & 1) << 2) | ((y & 1) << 1) | (z & 1)
  }

  /** Byte offset, within its section, of the x2 cube that holds (x, y, z). */
  static x2Offset (x: number, y: number, z: number): number {
    return Chunk.x8Index(x, y, z) * Chunk.X8_BYTES + Chunk.x4Index(x, y, z) * Chunk.X4_BYTES + Chunk.x2Index(x, y, z)
  }

  /** The byte at {@code off} in a section. */
  static byteAt (section: Uint32Array, off: number): number {
    return (section[off >>> 2]! >>> ((off & 3) << 3)) & 0xff
  }

  private static allZero (section: Uint32Array, fromWord: number, words: number): boolean {
    let acc = 0
    for (let i = 0; i < words; i++) {
      acc |= section[fromWord + i]!
    }
    return acc === 0
  }

  /** The section holding y, or null if nothing has been set in it (or y is outside the chunk). */
  section (y: number): Uint32Array | null {
    const i = y >> 4
    return i >= 0 && i < Chunk.SECTIONS ? (this.sections[i] ?? null) : null
  }

  /** Which x8 cubes of the section holding y hold a block, one bit each in x8Index order; 0 outside the chunk. */
  filled (y: number): number {
    const i = y >> 4
    return i >= 0 && i < Chunk.SECTIONS ? this.filledBytes[i]! & 0xff : 0
  }

  /** Coordinates are chunk relative: x and z in 0..15, y in 0..383. */
  isSolid (x: number, y: number, z: number): boolean {
    const s = this.sections[y >> 4]
    if (s == null) {
      return false
    }
    const off = Chunk.x2Offset(x, y, z)
    const bit = ((off & 3) << 3) + Chunk.bitIndex(x, y, z)
    return ((s[off >>> 2]! >>> bit) & 1) !== 0
  }

  /**
   * Coordinates are chunk relative: x and z in 0..15, y in 0..383. A clear that empties its x8
   * cube also clears the cube's bit in filled, which costs a scan of the cube's eight longs; the
   * callers that fill a whole chunk only ever set blocks, so they never pay it.
   */
  setBlock (x: number, y: number, z: number, solid: boolean): void {
    if (this.shared) {
      throw new Error('the shared air and solid chunks are read only')
    }
    const sectionIndex = y >> 4
    let s = this.sections[sectionIndex] ?? null
    if (s === null) {
      if (!solid) {
        return
      }
      s = new Uint32Array(Chunk.SECTION_LONGS * 2)
      this.sections[sectionIndex] = s
    }
    const off = Chunk.x2Offset(x, y, z)
    const bit = ((off & 3) << 3) + Chunk.bitIndex(x, y, z)
    const word = off >>> 2
    const mask = 1 << bit
    const x8 = Chunk.x8Index(x, y, z)
    if (solid) {
      this.filledBytes[sectionIndex] = this.filledBytes[sectionIndex]! | (1 << x8)
      s[word] = s[word]! | mask
    } else {
      s[word] = s[word]! & ~mask
      if (Chunk.allZero(s, x8 * (Chunk.X8_BYTES / 4), Chunk.X8_BYTES / 4)) {
        this.filledBytes[sectionIndex] = this.filledBytes[sectionIndex]! & ~(1 << x8)
      }
    }
  }

  /**
   * Replaces this chunk's contents from the 12288 bytes {@link toBytes} produces (the native
   * layout). Used by the worker boundary.
   */
  loadBytes (data: Uint8Array): void {
    if (this.shared) {
      throw new Error('the shared air and solid chunks are read only')
    }
    const expected = Chunk.SECTIONS * Chunk.SECTION_LONGS * 8
    if (data.length !== expected) {
      throw new RangeError(`Invalid chunk bytes length: ${data.length} (expected ${expected})`)
    }
    for (let i = 0; i < Chunk.SECTIONS; i++) {
      const section = new Uint32Array(Chunk.SECTION_LONGS * 2)
      let any = false
      let filled = 0
      for (let j = 0; j < Chunk.SECTION_LONGS; j++) {
        const base = (i * Chunk.SECTION_LONGS + j) * 8
        const lo = (data[base]! | (data[base + 1]! << 8) | (data[base + 2]! << 16) | (data[base + 3]! << 24)) >>> 0
        const hi = (data[base + 4]! | (data[base + 5]! << 8) | (data[base + 6]! << 16) | (data[base + 7]! << 24)) >>> 0
        section[j * 2] = lo
        section[j * 2 + 1] = hi
        if (lo !== 0 || hi !== 0) {
          any = true
          filled |= 1 << (j >>> 3)
        }
      }
      if (any) {
        this.sections[i] = section
        this.filledBytes[i] = filled
      } else {
        this.sections[i] = null
        this.filledBytes[i] = 0
      }
    }
  }

  /** Sets every block of one 16x16x16 section (0..23) at once. */
  fillSection (section: number, solid: boolean): void {
    if (this.shared) {
      throw new Error('the shared air and solid chunks are read only')
    }
    if (!solid) {
      this.filledBytes[section] = 0
      this.sections[section] = null
      return
    }
    let s = this.sections[section] ?? null
    if (s === null) {
      s = new Uint32Array(Chunk.SECTION_LONGS * 2)
      this.sections[section] = s
    }
    this.filledBytes[section] = 0xff
    s.fill(0xffffffff)
  }

  isEmpty (size: Size, x: number, y: number, z: number): boolean {
    if (size === Size.X1) return !this.isSolid(x, y, z)
    if (size === Size.X2) return this.isEmptyX2(x, y, z)
    if (size === Size.X4) return this.isEmptyX4(x, y, z)
    if (size === Size.X8) return this.isEmptyX8(x, y, z)
    return this.isEmptyX16(y)
  }

  isEmptyX16 (y: number): boolean {
    return this.filledBytes[y >> 4] === 0
  }

  isEmptyX8 (x: number, y: number, z: number): boolean {
    return (this.filledBytes[y >> 4]! & (1 << Chunk.x8Index(x, y, z))) === 0
  }

  isEmptyX4 (x: number, y: number, z: number): boolean {
    const s = this.sections[y >> 4]
    if (s == null) {
      return true
    }
    const longIndex = Chunk.x8Index(x, y, z) * (Chunk.X8_BYTES / 8) + Chunk.x4Index(x, y, z)
    return s[longIndex * 2] === 0 && s[longIndex * 2 + 1] === 0
  }

  isEmptyX2 (x: number, y: number, z: number): boolean {
    const s = this.sections[y >> 4]
    return s == null || Chunk.byteAt(s, Chunk.x2Offset(x, y, z)) === 0
  }

  /** The chunk's 12288 bytes in the native layout (little endian words), for hashing in tests. */
  toBytes (): Uint8Array {
    const out = new Uint8Array(Chunk.SECTIONS * Chunk.SECTION_LONGS * 8)
    for (let i = 0; i < Chunk.SECTIONS; i++) {
      const s = this.sections[i]
      if (s == null) {
        continue
      }
      for (let j = 0; j < Chunk.SECTION_LONGS; j++) {
        const lo = s[j * 2]!
        const hi = s[j * 2 + 1]!
        const base = (i * Chunk.SECTION_LONGS + j) * 8
        out[base] = lo & 0xff
        out[base + 1] = (lo >>> 8) & 0xff
        out[base + 2] = (lo >>> 16) & 0xff
        out[base + 3] = (lo >>> 24) & 0xff
        out[base + 4] = hi & 0xff
        out[base + 5] = (hi >>> 8) & 0xff
        out[base + 6] = (hi >>> 16) & 0xff
        out[base + 7] = (hi >>> 24) & 0xff
      }
    }
    return out
  }
}
