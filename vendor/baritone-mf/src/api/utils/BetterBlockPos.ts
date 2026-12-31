// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/BetterBlockPos.java

import { BlockPos } from './BlockPos'
import type { Direction } from './Direction'

const NUM_X_BITS = 26
const NUM_Z_BITS = NUM_X_BITS
const NUM_Y_BITS = 64 - NUM_X_BITS - NUM_Z_BITS
const Y_SHIFT = NUM_Z_BITS
const X_SHIFT = Y_SHIFT + NUM_Y_BITS
const X_MASK = (1n << BigInt(NUM_X_BITS)) - 1n
const Y_MASK = (1n << BigInt(NUM_Y_BITS)) - 1n
const Z_MASK = (1n << BigInt(NUM_Z_BITS)) - 1n

/**
 * A better BlockPos that has fewer hash collisions (and slightly more performant offsets)
 *
 * Is it really faster to subclass BlockPos and calculate a hash in the constructor like this, taking everything into account?
 * Yes. 20% faster actually. It's called BETTER BlockPos for a reason.
 */
export class BetterBlockPos extends BlockPos {
  static readonly ORIGIN = new BetterBlockPos(0, 0, 0)

  constructor(x: number, y: number, z: number)
  constructor(pos: BlockPos)
  constructor(x: number | BlockPos, y?: number, z?: number) {
    // BlockPos's implementation constructor checks `instanceof BlockPos` at runtime, so a
    // BlockPos argument is copied and number arguments are floored (matching the double ctor).
    super(x as number, y as number, z as number)
  }

  /**
   * Like constructor but returns null if pos is null, good if you just need to possibly censor coordinates
   */
  static from(pos: BlockPos | null): BetterBlockPos | null {
    if (pos === null) {
      return null
    }
    return new BetterBlockPos(pos)
  }

  static longHash(pos: BetterBlockPos): bigint
  static longHash(x: number, y: number, z: number): bigint
  static longHash(posOrX: BetterBlockPos | number, y?: number, z?: number): bigint {
    if (posOrX instanceof BetterBlockPos) {
      return BetterBlockPos.longHashRaw(posOrX.x, posOrX.y, posOrX.z)
    }
    return BetterBlockPos.longHashRaw(posOrX, y!, z!)
  }

  private static longHashRaw(x: number, y: number, z: number): bigint {
    // Same constants and wrapping arithmetic as the Long math in the Java original.
    let hash = 3241n
    hash = 3457689n * hash + BigInt(x)
    hash = 8734625n * hash + BigInt(y)
    hash = 2873465n * hash + BigInt(z)
    return BigInt.asIntN(64, hash)
  }

  override equals(o: BlockPos): boolean {
    if (o === null || o === undefined) {
      return false
    }
    if (o instanceof BetterBlockPos) {
      return o.x === this.x && o.y === this.y && o.z === this.z
    }
    // during path execution, like "if (whereShouldIBe.equals(whereAmI)) {"
    // sometimes we compare a BlockPos to a BetterBlockPos
    if (!(o instanceof BlockPos)) {
      // equals has to return false for unrelated objects, not throw
      return false
    }
    return o.getX() === this.x && o.getY() === this.y && o.getZ() === this.z
  }

  override above(n = 1): BetterBlockPos {
    return n === 0 ? this : new BetterBlockPos(this.x, this.y + n, this.z)
  }

  override below(n = 1): BetterBlockPos {
    return n === 0 ? this : new BetterBlockPos(this.x, this.y - n, this.z)
  }

  override relative(dir: Direction, dist = 1): BetterBlockPos {
    if (dist === 0) {
      return this
    }
    return new BetterBlockPos(
      this.x + dir.getStepX() * dist,
      this.y + dir.getStepY() * dist,
      this.z + dir.getStepZ() * dist
    )
  }

  override north(n = 1): BetterBlockPos {
    return n === 0 ? this : new BetterBlockPos(this.x, this.y, this.z - n)
  }

  override south(n = 1): BetterBlockPos {
    return n === 0 ? this : new BetterBlockPos(this.x, this.y, this.z + n)
  }

  override east(n = 1): BetterBlockPos {
    return n === 0 ? this : new BetterBlockPos(this.x + n, this.y, this.z)
  }

  override west(n = 1): BetterBlockPos {
    return n === 0 ? this : new BetterBlockPos(this.x - n, this.y, this.z)
  }

  distanceSq(to: BetterBlockPos): number {
    const dx = this.x - to.x
    const dy = this.y - to.y
    const dz = this.z - to.z
    return dx * dx + dy * dy + dz * dz
  }

  distanceTo(to: BetterBlockPos): number {
    const dx = this.x - to.x
    const dy = this.y - to.y
    const dz = this.z - to.z
    return Math.sqrt(dx * dx + dy * dy + dz * dz)
  }

  override toString(): string {
    // Upstream uses SettingsUtil.maybeCensor here; with the default censorCoordinates=false
    // this is the exact same output.
    return `BetterBlockPos{x=${this.x},y=${this.y},z=${this.z}}`
  }

  static serializeToLong(x: number, y: number, z: number): bigint {
    const packed =
      ((BigInt(x) & X_MASK) << BigInt(X_SHIFT)) |
      ((BigInt(y) & Y_MASK) << BigInt(Y_SHIFT)) |
      (BigInt(z) & Z_MASK)
    return BigInt.asIntN(64, packed)
  }

  static deserializeFromLong(serialized: bigint): BetterBlockPos {
    const signed = BigInt.asIntN(64, serialized)
    const x = Number(BigInt.asIntN(NUM_X_BITS, signed >> BigInt(X_SHIFT)))
    const y = Number(BigInt.asIntN(NUM_Y_BITS, signed >> BigInt(Y_SHIFT)))
    const z = Number(BigInt.asIntN(NUM_Z_BITS, signed))
    return new BetterBlockPos(x, y, z)
  }
}
