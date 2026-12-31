// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/pathing/PathingBlockType.java

/**
 * Two-bit block classification stored in CachedChunk.
 *
 * The numeric value of each member is the 2-bit value from upstream
 * (high bit first, low bit second):
 * AIR=00, WATER=01, AVOID=10, SOLID=11.
 */
export enum PathingBlockType {
  AIR = 0b00,
  WATER = 0b01,
  AVOID = 0b10,
  SOLID = 0b11
}

export namespace PathingBlockType {
  /** Upstream getBits(): [high bit, low bit]. */
  export function getBits (type: PathingBlockType): [boolean, boolean] {
    return [(type & 0b10) !== 0, (type & 0b01) !== 0]
  }

  /** Upstream fromBits(b1, b2). */
  export function fromBits (b1: boolean, b2: boolean): PathingBlockType {
    return b1
      ? (b2 ? PathingBlockType.SOLID : PathingBlockType.AVOID)
      : (b2 ? PathingBlockType.WATER : PathingBlockType.AIR)
  }
}
