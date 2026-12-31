// Port of the java.util.Random methods the nether terrain generator calls, bit for bit.
import { seedToBigInt } from '../seed'

export class JavaRandom {
  private seed: bigint

  constructor (seed: number | bigint) {
    this.seed = BigInt.asUintN(48, seedToBigInt(seed) ^ 0x5deece66dn)
  }

  private next (bits: number): number {
    this.seed = BigInt.asUintN(48, this.seed * 0x5deece66dn + 0xbn)
    return Number(this.seed >> BigInt(48 - bits))
  }

  nextInt (bound: number): number {
    if (bound <= 0) {
      throw new RangeError('bound must be positive')
    }
    if ((bound & -bound) === bound) {
      return Number((BigInt(bound) * BigInt(this.next(31))) >> 31n)
    }
    let bits: number
    let val: number
    do {
      bits = this.next(31)
      val = bits % bound
      // The Java loop condition is int arithmetic, so mirror its wrapping overflow.
    } while (((bits - val + (bound - 1)) | 0) < 0)
    return val
  }

  nextDouble (): number {
    return (this.next(26) * 134217728 + this.next(27)) / 9007199254740992
  }
}
