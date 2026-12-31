// NBT helpers for schematic formats.
// Reads gzip-compressed big-endian NBT (as written by vanilla NbtIo.writeCompressed)
// via prismarine-nbt; uncompressed big-endian NBT is accepted as well.

import { gunzipSync } from 'node:zlib'
import { parseUncompressed } from 'prismarine-nbt'

export interface NbtTag {
  readonly type: string
  readonly value: unknown
}

export interface NbtCompound extends NbtTag {
  readonly type: 'compound'
  readonly value: Record<string, NbtTag | undefined>
}

const NUMERIC_TAG_TYPES = new Set(['byte', 'short', 'int', 'long', 'float', 'double'])

/** Parses compressed (gzip) or uncompressed big-endian NBT into a compound tag. */
export function parseNbt (input: Uint8Array): NbtCompound {
  const raw = Buffer.isBuffer(input)
    ? input
    : Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  const data = raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b
    ? gunzipSync(raw)
    : raw
  return parseUncompressed(data, 'big') as unknown as NbtCompound
}

export function getTag (compound: NbtCompound, key: string): NbtTag | undefined {
  const entry = compound.value[key]
  return entry === undefined ? undefined : entry
}

export function hasTag (compound: NbtCompound, key: string): boolean {
  return getTag(compound, key) !== undefined
}

export function getAllKeys (compound: NbtCompound): string[] {
  return Object.keys(compound.value)
}

export function getString (compound: NbtCompound, key: string): string {
  const tag = getTag(compound, key)
  return tag !== undefined && tag.type === 'string' ? String(tag.value) : ''
}

function toBigInt64 (value: unknown): bigint {
  if (typeof value === 'bigint') {
    return BigInt.asIntN(64, value)
  }
  if (typeof value === 'number') {
    return BigInt.asIntN(64, BigInt(Math.trunc(value)))
  }
  if (typeof value === 'string') {
    return BigInt.asIntN(64, BigInt(value))
  }
  if (Array.isArray(value) && value.length === 2) {
    const hi = BigInt(Number(value[0]) >>> 0)
    const lo = BigInt(Number(value[1]) >>> 0)
    return BigInt.asIntN(64, (hi << 32n) | lo)
  }
  throw new Error(`IllegalArgumentException: Invalid NBT long value ${String(value)}`)
}

/**
 * Mirrors CompoundTag#getInt: accepts any numeric tag and returns 0 for
 * missing or non-numeric values.
 */
export function getInt (compound: NbtCompound, key: string): number {
  const tag = getTag(compound, key)
  if (tag === undefined || !NUMERIC_TAG_TYPES.has(tag.type)) {
    return 0
  }
  if (tag.type === 'long') {
    return Number(toBigInt64(tag.value))
  }
  return Number(tag.value)
}

/** Mirrors CompoundTag#getByteArray: returns byte values as parsed (signed -128..127). */
export function getByteArray (compound: NbtCompound, key: string): number[] {
  const tag = getTag(compound, key)
  if (tag === undefined || tag.type !== 'byteArray' || !Array.isArray(tag.value)) {
    return []
  }
  return (tag.value as number[]).map(value => Number(value))
}

/** Mirrors CompoundTag#getLongArray. */
export function getLongArray (compound: NbtCompound, key: string): bigint[] {
  const tag = getTag(compound, key)
  if (tag === undefined || tag.type !== 'longArray' || !Array.isArray(tag.value)) {
    return []
  }
  return (tag.value as unknown[]).map(toBigInt64)
}

/** Mirrors CompoundTag#getCompound: returns an empty compound when absent or mistyped. */
export function getCompound (compound: NbtCompound, key: string): NbtCompound {
  const tag = getTag(compound, key)
  if (tag !== undefined && tag.type === 'compound' && tag.value !== null && typeof tag.value === 'object') {
    return tag as NbtCompound
  }
  return { type: 'compound', value: {} }
}

/**
 * Mirrors CompoundTag#getList(key, 10).getCompound(i): returns the compound
 * entries of a list tag whose element type is compound.
 */
export function getCompoundList (compound: NbtCompound, key: string): NbtCompound[] {
  const tag = getTag(compound, key)
  if (tag === undefined || tag.type !== 'list') {
    return []
  }
  const listValue = tag.value as { type?: unknown; value?: unknown } | undefined
  if (listValue === undefined || listValue === null || typeof listValue !== 'object') {
    return []
  }
  if (listValue.type !== 'compound' || !Array.isArray(listValue.value)) {
    return []
  }
  return (listValue.value as unknown[]).map(entry => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('IllegalArgumentException: Expected NBT compound list entry')
    }
    return { type: 'compound', value: entry as Record<string, NbtTag | undefined> }
  })
}
