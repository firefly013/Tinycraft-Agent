// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/type/VarInt.java

export class VarInt {
  private readonly value: number
  private readonly serialized: number[]
  private readonly size: number

  constructor (value: number) {
    this.value = value
    this.serialized = VarInt.serialize0(value)
    this.size = this.serialized.length
  }

  getValue (): number {
    return this.value
  }

  getSize (): number {
    return this.size
  }

  serialize (): number[] {
    return [...this.serialized]
  }

  private static serialize0 (valueIn: number): number[] {
    const requiredBits = 32 - Math.clz32(valueIn | 0)
    const size = Math.max(1, Math.trunc((6 + requiredBits) / 7))
    const bytes = new Array<number>(size).fill(0)

    let i = 0
    let value = valueIn | 0
    while ((value & ~0x7F) !== 0) {
      bytes[i++] = (value & 0x7F) | 0x80
      value >>>= 7
    }
    bytes[i++] = value
    return bytes
  }

  static read (bytes: ArrayLike<number>, start = 0): VarInt {
    let value = 0
    let size = 0
    let index = start

    while (true) {
      if (index >= bytes.length) {
        throw new Error('ArrayIndexOutOfBoundsException: VarInt read past end of input')
      }
      const b = bytes[index++]!
      value |= (b & 0x7F) << ((size * 7) & 31)
      size++

      if (size > 5) {
        throw new Error('IllegalArgumentException: VarInt size cannot exceed 5 bytes')
      }

      // Most significant bit denotes another byte is to be read.
      if ((b & 0x80) === 0) {
        break
      }
    }

    return new VarInt(value)
  }
}
