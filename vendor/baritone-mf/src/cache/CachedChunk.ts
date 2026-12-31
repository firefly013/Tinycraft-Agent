// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/CachedChunk.java

import { BlockPos } from '../api/utils/BlockPos'
import { PathingBlockType } from '../pathing/PathingBlockType'
import { BlockState, type BlockDef } from '../utils/BlockState'
import { blockByName } from '../utils/Blocks'
import {
  hasCeiling,
  hasEndEffects,
  isNatural,
  isUltraWarm,
  type DimensionInfo
} from './DimensionInfo'
import { ChunkPacker } from './ChunkPacker'

/**
 * Minimal java.util.BitSet replacement using 32-bit little-endian words.
 * Bit n lives in word n >>> 5 at bit position n & 31, matching Java's
 * BitSet.toByteArray()/valueOf(byte[]) layout bit for bit.
 */
export class BitSet {
  private words: Uint32Array

  constructor (nbits = 0) {
    this.words = new Uint32Array(nbits > 0 ? Math.ceil(nbits / 32) : 0)
  }

  private ensureWord (index: number): void {
    if (index < this.words.length) return
    const next = new Uint32Array(index + 1)
    next.set(this.words)
    this.words = next
  }

  set (index: number, value = true): void {
    if (index < 0) throw new RangeError(`bit index must be non-negative: ${index}`)
    const wordIndex = index >>> 5
    const mask = 1 << (index & 31)
    if (value) {
      this.ensureWord(wordIndex)
      this.words[wordIndex] = (this.words[wordIndex]! | mask) >>> 0
    } else if (wordIndex < this.words.length) {
      this.words[wordIndex] = (this.words[wordIndex]! & ~mask) >>> 0
    }
  }

  get (index: number): boolean {
    if (index < 0) throw new RangeError(`bit index must be non-negative: ${index}`)
    const wordIndex = index >>> 5
    if (wordIndex >= this.words.length) return false
    return ((this.words[wordIndex]! >>> (index & 31)) & 1) !== 0
  }

  /** Java BitSet#size: allocated bits (words.length * word width). */
  size (): number {
    return this.words.length * 32
  }

  /** Java BitSet#length: index of the highest set bit plus one, or 0 if empty. */
  length (): number {
    for (let i = this.words.length - 1; i >= 0; i--) {
      const word = this.words[i]!
      if (word !== 0) {
        return (i * 32) + (32 - Math.clz32(word))
      }
    }
    return 0
  }

  wordCount (): number {
    return this.words.length
  }

  wordAt (index: number): number {
    return this.words[index] ?? 0
  }

  /** Java BitSet#toByteArray: little-endian bits, trailing zero bytes trimmed. */
  toByteArray (): Uint8Array {
    const all = new Uint8Array(this.words.length * 4)
    for (let i = 0; i < this.words.length; i++) {
      const word = this.words[i]!
      const offset = i * 4
      all[offset] = word & 0xff
      all[offset + 1] = (word >>> 8) & 0xff
      all[offset + 2] = (word >>> 16) & 0xff
      all[offset + 3] = (word >>> 24) & 0xff
    }
    let lastNonZero = all.length - 1
    while (lastNonZero >= 0 && all[lastNonZero] === 0) {
      lastNonZero--
    }
    return all.subarray(0, lastNonZero + 1)
  }

  /** Java BitSet#valueOf(byte[]): little-endian bits. */
  static valueOf (bytes: Uint8Array): BitSet {
    const bits = new BitSet()
    if (bytes.length === 0) return bits
    bits.words = new Uint32Array(Math.ceil(bytes.length / 4))
    for (let i = 0; i < bytes.length; i++) {
      const wordIndex = i >>> 2
      bits.words[wordIndex] = (bits.words[wordIndex]! | (bytes[i]! << ((i & 3) * 8))) >>> 0
    }
    return bits
  }
}

const TRACKED_BLOCK_NAMES: readonly string[] = [
  'ender_chest',
  'furnace',
  'chest',
  'trapped_chest',
  'end_portal',
  'end_portal_frame',
  'spawner',
  'barrier',
  'observer',
  'white_shulker_box',
  'orange_shulker_box',
  'magenta_shulker_box',
  'light_blue_shulker_box',
  'yellow_shulker_box',
  'lime_shulker_box',
  'pink_shulker_box',
  'gray_shulker_box',
  'light_gray_shulker_box',
  'cyan_shulker_box',
  'purple_shulker_box',
  'blue_shulker_box',
  'brown_shulker_box',
  'green_shulker_box',
  'red_shulker_box',
  'black_shulker_box',
  'nether_portal',
  'hopper',
  'beacon',
  'brewing_stand',
  'creeper_head',
  'creeper_wall_head',
  'dragon_head',
  'dragon_wall_head',
  'player_head',
  'player_wall_head',
  'zombie_head',
  'zombie_wall_head',
  'skeleton_skull',
  'skeleton_wall_skull',
  'wither_skeleton_skull',
  'wither_skeleton_wall_skull',
  'enchanting_table',
  'anvil',
  'white_bed',
  'orange_bed',
  'magenta_bed',
  'light_blue_bed',
  'yellow_bed',
  'lime_bed',
  'pink_bed',
  'gray_bed',
  'light_gray_bed',
  'cyan_bed',
  'purple_bed',
  'blue_bed',
  'brown_bed',
  'green_bed',
  'red_bed',
  'black_bed',
  'dragon_egg',
  'jukebox',
  'end_gateway',
  'cobweb',
  'nether_wart',
  'ladder',
  'vine'
]

const BLOCKS_TO_KEEP_TRACK_OF: ReadonlySet<BlockDef> = new Set(
  TRACKED_BLOCK_NAMES.map(name => blockByName(name))
)

/**
 * @author Brady
 * @since 8/3/2018
 */
export class CachedChunk {
  static readonly BLOCKS_TO_KEEP_TRACK_OF = BLOCKS_TO_KEEP_TRACK_OF

  readonly height: number

  /**
   * The size of the chunk data in bits. Equal to 16 KiB for 256 height.
   *
   * Chunks are 16x16xH, each block requires 2 bits.
   */
  readonly size: number

  /** The size of the chunk data in bytes. */
  readonly sizeInBytes: number

  /** The chunk x coordinate */
  readonly x: number

  /** The chunk z coordinate */
  readonly z: number

  /** The actual raw data of this packed chunk. */
  private readonly data: BitSet

  private readonly special: Map<number, string> | null

  /** The block states of each surface level block for generating an overview */
  private readonly overview: BlockState[]

  private readonly heightMap: Int32Array

  private readonly specialBlockLocations: Map<string, BlockPos[]>

  readonly cacheTimestamp: number

  constructor (
    x: number,
    z: number,
    height: number,
    data: BitSet,
    overview: BlockState[],
    specialBlockLocations: Map<string, BlockPos[]>,
    cacheTimestamp: number
  ) {
    this.size = CachedChunk.size(height)
    this.sizeInBytes = CachedChunk.sizeInBytes(this.size)
    this.validateSize(data)

    this.x = x
    this.z = z
    this.height = height
    this.data = data
    this.overview = overview
    this.heightMap = new Int32Array(256)
    this.specialBlockLocations = specialBlockLocations
    this.cacheTimestamp = cacheTimestamp
    if (specialBlockLocations.size === 0) {
      this.special = null
    } else {
      this.special = new Map()
      this.setSpecial()
    }
    this.calculateHeightMap()
  }

  static size (dimensionHeight: number): number {
    return 2 * 16 * 16 * dimensionHeight
  }

  static sizeInBytes (size: number): number {
    return size / 8
  }

  private setSpecial (): void {
    const special = this.special!
    for (const [name, positions] of this.specialBlockLocations.entries()) {
      for (const pos of positions) {
        special.set(CachedChunk.getPositionIndex(pos.x, pos.y, pos.z), name)
      }
    }
  }

  getBlock (x: number, y: number, z: number, dimension: DimensionInfo): BlockState {
    const index = CachedChunk.getPositionIndex(x, y, z)
    const type = this.getType(index)
    const internalPos = (z << 4) | x
    if (this.heightMap[internalPos] === y && type !== PathingBlockType.AVOID) {
      // if the top block in a column is water, we cache it as AVOID but we don't want to just
      // return default state water (which is not flowing) because then it would try to path through it
      // we have this exact block, it's a surface block
      return this.overview[internalPos]!
    }
    if (this.special !== null) {
      // keyed by world y like specialBlockLocations is, and y here counts up from the bottom of the world
      const str = this.special.get(CachedChunk.getPositionIndex(x, y + dimension.minY, z))
      if (str !== undefined) {
        return BlockState.fromName(str)
      }
    }

    if (type === PathingBlockType.SOLID) {
      if (y === dimension.logicalHeight - 1 && hasCeiling(dimension)) {
        // nether roof is always unbreakable
        return BlockState.fromName('bedrock')
      }
      if (y < 5 && isNatural(dimension)) {
        // y counts up from the bottom of the world, and solid blocks in the bottom 5 layers are commonly bedrock
        // however, returning bedrock always would be a little yikes
        // discourage paths that include breaking blocks below 5 a little more heavily just so that it takes paths
        // breaking what's known to be stone (at 5 or above) instead of what could maybe be bedrock (below 5)
        return BlockState.fromName('obsidian')
      }
    }
    return ChunkPacker.pathingTypeToBlock(type, dimension)
  }

  private getType (index: number): PathingBlockType {
    return PathingBlockType.fromBits(this.data.get(index), this.data.get(index + 1))
  }

  private calculateHeightMap (): void {
    CachedChunk.calculateHeightMap(this.data, this.height, this.heightMap)
  }

  /**
   * Highest non-air y of every column (z << 4 | x), 0 if the whole column is air.
   *
   * A y layer is 512 bits = 16 32-bit words, one word per z row with 2 bits per x column,
   * so a whole row is resolved with word-wide bit operations instead of two BitSet.get
   * calls per block per column from the top down.
   */
  static calculateHeightMap (data: BitSet, height: number, heightMap: Int32Array | number[]): void {
    for (let i = 0; i < 256; i++) {
      heightMap[i] = 0
    }
    const wordCount = data.wordCount()
    const todo = new Uint32Array(16).fill(0x55555555)
    let left = 256
    const startY = wordCount === 0 ? -1 : Math.min(height - 1, (wordCount - 1) >> 4)
    for (let y = startY; y >= 0 && left > 0; y--) {
      const base = y * 16
      for (let z = 0; z < 16; z++) {
        const wi = base + z
        if (todo[z] === 0 || wi >= wordCount) {
          continue
        }
        const v = data.wordAt(wi)
        // either of a column's two bits set = not air, fold that onto the even bit
        let found = ((v | (v >>> 1)) & todo[z]!) >>> 0
        if (found === 0) continue
        todo[z] = (todo[z]! & ~found) >>> 0
        while (found !== 0) {
          // bit = x << 1 and the word is z. See getPositionIndex
          const bit = 31 - Math.clz32(found & -found)
          const x = bit >> 1
          heightMap[(z << 4) | x] = y
          left--
          found = (found & (found - 1)) >>> 0
        }
      }
    }
  }

  getOverview (): BlockState[] {
    return this.overview
  }

  getRelativeBlocks (): Map<string, BlockPos[]> {
    return this.specialBlockLocations
  }

  getAbsoluteBlocks (blockType: string): BlockPos[] | null {
    const relative = this.specialBlockLocations.get(blockType)
    if (relative === undefined) {
      return null
    }
    return relative.map(pos => new BlockPos(pos.x + this.x * 16, pos.y, pos.z + this.z * 16))
  }

  /**
   * @return Returns the raw packed chunk data as a byte array
   */
  toByteArray (): Uint8Array {
    return this.data.toByteArray()
  }

  /**
   * Returns the raw bit index of the specified position
   *
   * @param x The x position
   * @param y The y position
   * @param z The z position
   * @return The bit index
   */
  static getPositionIndex (x: number, y: number, z: number): number {
    return (x << 1) | (z << 5) | (y << 9)
  }

  /**
   * Validates the size of an input BitSet containing the raw packed chunk data.
   * Sizes that exceed CachedChunk#size are considered invalid.
   */
  private validateSize (data: BitSet): void {
    if (data.size() > this.size) {
      throw new Error('BitSet of invalid length provided')
    }
  }
}
