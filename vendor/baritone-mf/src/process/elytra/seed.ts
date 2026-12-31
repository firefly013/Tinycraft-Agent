// Exact 64-bit world seed handling for the elytra pathfinder.
//
// Settings typed "Long" are parsed as bigint when a value does not fit in a JS safe integer,
// and the 2b2t seed constants are bigint; JavaRandom's 48-bit state math is already bigint.

export type Seed = number | bigint

/**
 * Converts a seed to the signed 64-bit bigint Java uses, refusing an unsafe JS number rather
 * than silently losing its low bits.
 */
export function seedToBigInt (seed: Seed): bigint {
  if (typeof seed === 'bigint') {
    return BigInt.asIntN(64, seed)
  }
  if (!Number.isSafeInteger(seed)) {
    throw new RangeError(`Seed ${String(seed)} is outside the safe integer range; pass a bigint`)
  }
  return BigInt(seed)
}

export function seedsEqual (a: Seed, b: Seed): boolean {
  return seedToBigInt(a) === seedToBigInt(b)
}
