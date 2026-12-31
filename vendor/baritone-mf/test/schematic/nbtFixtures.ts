import { gzipSync } from 'node:zlib'
import {
  byteArray,
  comp,
  int,
  list,
  longArray,
  short,
  string,
  writeUncompressed,
  type Tags
} from 'prismarine-nbt'

export function signedBytes (bytes: number[]): number[] {
  return bytes.map(b => {
    const v = b & 0xFF
    return v > 127 ? v - 256 : v
  })
}

export function compressedNbt (root: unknown): Buffer {
  return gzipSync(writeUncompressed({ ...(root as object), name: '' } as never, 'big'))
}

export function encodeVarInt (value: number): number[] {
  const out: number[] = []
  let v = value >>> 0
  while ((v & ~0x7F) !== 0) {
    out.push((v & 0x7F) | 0x80)
    v >>>= 7
  }
  out.push(v)
  return out
}

export function encodeVarInts (values: number[]): number[] {
  return values.flatMap(encodeVarInt)
}

export function packLitematicaBitArray (indices: number[], bitsPerEntry: number): bigint[] {
  const totalBits = BigInt(indices.length) * BigInt(bitsPerEntry)
  const longCount = Number((totalBits + 63n) / 64n)
  const longs = new Array<bigint>(longCount).fill(0n)
  const mask = (1n << BigInt(bitsPerEntry)) - 1n
  for (let i = 0; i < indices.length; i++) {
    const start = BigInt(i) * BigInt(bitsPerEntry)
    const startIdx = Number(start >> 6n)
    const startOff = Number(start & 63n)
    const value = BigInt(indices[i]!) & mask
    longs[startIdx] = BigInt.asUintN(64, longs[startIdx]! | (value << BigInt(startOff)))
    const endBit = startOff + bitsPerEntry
    if (endBit > 64) {
      longs[startIdx + 1] = BigInt.asUintN(
        64,
        longs[startIdx + 1]! | (value >> BigInt(64 - startOff))
      )
    }
  }
  return longs.map(v => BigInt.asIntN(64, v))
}

export function mceditRoot (opts: {
  width: number
  height: number
  length: number
  blocks: number[]
  addBlocks?: number[]
  materials?: string
}): unknown {
  const value: Record<string, unknown> = {
    Materials: string(opts.materials ?? 'Alpha'),
    Width: short(opts.width),
    Height: short(opts.height),
    Length: short(opts.length),
    Blocks: byteArray(signedBytes(opts.blocks))
  }
  if (opts.addBlocks !== undefined) {
    value.AddBlocks = byteArray(signedBytes(opts.addBlocks))
  }
  return comp(value as never)
}

export function spongeRoot (opts: {
  version?: number
  width: number
  height: number
  length: number
  palette: Record<string, number>
  blockData: number[]
}): unknown {
  const paletteEntries: Record<string, Tags['int']> = {}
  for (const [key, value] of Object.entries(opts.palette)) {
    paletteEntries[key] = int(value)
  }
  return comp({
    Version: int(opts.version ?? 2),
    Width: short(opts.width),
    Height: short(opts.height),
    Length: short(opts.length),
    Palette: comp(paletteEntries),
    BlockData: byteArray(signedBytes(opts.blockData))
  })
}

export interface LitematicaPaletteEntry {
  name: string
  properties?: Record<string, string>
}

export interface LitematicaRegionFixture {
  position: { x: number, y: number, z: number }
  size: { x: number, y: number, z: number }
  palette: LitematicaPaletteEntry[]
  indices: number[]
  bitsPerBlock?: number
}

export function litematicaRoot (opts: {
  version?: number
  regions: Record<string, LitematicaRegionFixture>
}): unknown {
  const regions: Record<string, unknown> = {}
  for (const [regionName, region] of Object.entries(opts.regions)) {
    const bits = region.bitsPerBlock ?? Math.max(2, Math.ceil(Math.log(region.palette.length) / Math.log(2)))
    const palette = region.palette.map(entry => {
      const entryValue: Record<string, unknown> = { Name: string(entry.name) }
      if (entry.properties !== undefined) {
        const props: Record<string, Tags['string']> = {}
        for (const [key, value] of Object.entries(entry.properties)) {
          props[key] = string(value)
        }
        entryValue.Properties = comp(props)
      }
      return entryValue
    })
    const regionValue: Record<string, unknown> = {
      Position: comp({ x: int(region.position.x), y: int(region.position.y), z: int(region.position.z) }),
      Size: comp({ x: int(region.size.x), y: int(region.size.y), z: int(region.size.z) }),
      BlockStatePalette: list({ type: 'compound', value: palette } as never),
      BlockStates: longArray(packLitematicaBitArray(region.indices, bits) as never)
    }
    regions[regionName] = comp(regionValue as never)
  }
  return comp({
    Version: int(opts.version ?? 7),
    Regions: comp(regions)
  })
}
