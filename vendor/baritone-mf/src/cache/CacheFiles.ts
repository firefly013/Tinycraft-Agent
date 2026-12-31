// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/CacheFiles.java

import { copyFileSync, renameSync, unlinkSync } from 'node:fs'

/** Java DataOutputStream / DataInputStream compatible helpers for cache files. */
export class CacheFiles {
  private constructor () {}

  /**
   * Replaces `target` with a fully written `source` in one step where the file system allows it, so a
   * save that gets cut off (a crash, or the process exiting while a write is still running) leaves the
   * previous file intact instead of a truncated one.
   */
  static moveIntoPlace (source: string, target: string): void {
    try {
      renameSync(source, target)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      // Some file systems refuse rename over an existing target or across devices; fall back to
      // copy + unlink like upstream's non-atomic move when atomic moves are unsupported.
      if (code === 'EXDEV' || code === 'EPERM' || code === 'EACCES' || code === 'EEXIST') {
        copyFileSync(source, target)
        unlinkSync(source)
        return
      }
      // Any other failure is a real error and must not be swallowed.
      throw error
    }
  }
}

/**
 * Java's modified UTF-8 encoding (what DataOutputStream.writeUTF writes:
 * UTF-16 code units, with U+0000 as C0 80 and supplementary characters as
 * two 3-byte sequences).
 */
export function encodeModifiedUTF8 (value: string): Buffer {
  const bytes: number[] = []
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i)
    if (c >= 0x0001 && c <= 0x007f) {
      bytes.push(c)
    } else if (c === 0 || (c >= 0x0080 && c <= 0x07ff)) {
      bytes.push(0xc0 | ((c >> 6) & 0x1f), 0x80 | (c & 0x3f))
    } else {
      bytes.push(0xe0 | ((c >> 12) & 0x0f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f))
    }
  }
  return Buffer.from(bytes)
}

export function decodeModifiedUTF8 (bytes: Uint8Array): string {
  const units: number[] = []
  let i = 0
  while (i < bytes.length) {
    const b1 = bytes[i++]!
    if ((b1 & 0x80) === 0) {
      units.push(b1)
    } else if ((b1 & 0xe0) === 0xc0) {
      if (i >= bytes.length) throw new Error('Malformed modified UTF-8 input')
      const b2 = bytes[i++]!
      if ((b2 & 0xc0) !== 0x80) throw new Error('Malformed modified UTF-8 input')
      units.push(((b1 & 0x1f) << 6) | (b2 & 0x3f))
    } else if ((b1 & 0xf0) === 0xe0) {
      if (i + 1 >= bytes.length) throw new Error('Malformed modified UTF-8 input')
      const b2 = bytes[i++]!
      const b3 = bytes[i++]!
      if ((b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) {
        throw new Error('Malformed modified UTF-8 input')
      }
      units.push(((b1 & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f))
    } else {
      throw new Error('Malformed modified UTF-8 input')
    }
  }
  let result = ''
  // Chunked fromCharCode keeps the argument list small for large strings.
  for (let start = 0; start < units.length; start += 8192) {
    result += String.fromCharCode(...units.slice(start, start + 8192))
  }
  return result
}

/** Big-endian DataOutputStream equivalent writing into a growable buffer. */
export class ByteWriter {
  private buffer: Buffer
  private position = 0

  constructor (initialCapacity = 1024) {
    this.buffer = Buffer.allocUnsafe(Math.max(16, initialCapacity))
  }

  private ensure (extra: number): void {
    const needed = this.position + extra
    if (needed <= this.buffer.length) return
    let capacity = this.buffer.length * 2
    while (capacity < needed) capacity *= 2
    const next = Buffer.allocUnsafe(capacity)
    this.buffer.copy(next, 0, 0, this.position)
    this.buffer = next
  }

  writeByte (value: number): void {
    this.ensure(1)
    this.buffer[this.position++] = value & 0xff
  }

  /** Java DataOutputStream.writeShort writes the low 16 bits (including 65536 -> 0). */
  writeShort (value: number): void {
    this.ensure(2)
    this.buffer.writeUInt16BE(value & 0xffff, this.position)
    this.position += 2
  }

  writeInt (value: number): void {
    this.ensure(4)
    this.buffer.writeInt32BE(value | 0, this.position)
    this.position += 4
  }

  writeLong (value: number | bigint): void {
    this.ensure(8)
    this.buffer.writeBigInt64BE(BigInt.asIntN(64, BigInt(value)), this.position)
    this.position += 8
  }

  writeUTF (value: string): void {
    const encoded = encodeModifiedUTF8(value)
    if (encoded.length > 0xffff) {
      throw new RangeError(`encoded string too long: ${encoded.length} bytes`)
    }
    this.writeShort(encoded.length)
    this.writeBytes(encoded)
  }

  writeBytes (bytes: Uint8Array): void {
    this.ensure(bytes.length)
    this.buffer.set(bytes, this.position)
    this.position += bytes.length
  }

  writeZeros (count: number): void {
    if (count <= 0) return
    this.ensure(count)
    this.buffer.fill(0, this.position, this.position + count)
    this.position += count
  }

  toBuffer (): Buffer {
    return this.buffer.subarray(0, this.position)
  }
}

/** Big-endian DataInputStream equivalent over an immutable buffer. */
export class ByteReader {
  private readonly buffer: Buffer
  private position = 0

  constructor (buffer: Buffer) {
    this.buffer = buffer
  }

  private require (count: number): void {
    if (this.position + count > this.buffer.length) {
      throw new Error('Unexpected end of stream')
    }
  }

  readByte (): number {
    this.require(1)
    const value = this.buffer.readInt8(this.position)
    this.position += 1
    return value
  }

  readUnsignedByte (): number {
    this.require(1)
    const value = this.buffer.readUInt8(this.position)
    this.position += 1
    return value
  }

  readShort (): number {
    this.require(2)
    const value = this.buffer.readInt16BE(this.position)
    this.position += 2
    return value
  }

  readInt (): number {
    this.require(4)
    const value = this.buffer.readInt32BE(this.position)
    this.position += 4
    return value
  }

  readLong (): bigint {
    this.require(8)
    const value = this.buffer.readBigInt64BE(this.position)
    this.position += 8
    return value
  }

  readUTF (): string {
    const length = this.readShort() & 0xffff
    const bytes = this.readBytes(length)
    return decodeModifiedUTF8(bytes)
  }

  readBytes (length: number): Buffer {
    this.require(length)
    const bytes = this.buffer.subarray(this.position, this.position + length)
    this.position += length
    return bytes
  }
}
