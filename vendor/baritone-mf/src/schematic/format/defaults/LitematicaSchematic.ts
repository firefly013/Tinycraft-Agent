// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/schematic/format/defaults/LitematicaSchematic.java
// Notes:
// - Upstream (1.21.4) supports Litematica version 7 (1.21+) only; older and newer versions are rejected.
// - Bit array packing follows maruohon's LitematicaBitArray, including 64-bit signed long semantics.
// - Unknown block ids and non-minecraft namespaces resolve to air, as upstream.

import { readFileSync } from 'node:fs'
import { CompositeSchematic } from '../../../api/schematic/CompositeSchematic'
import type { IStaticSchematic } from '../../../api/schematic/IStaticSchematic'
import { StaticSchematic } from '../../../api/schematic/StaticSchematic'
import { BlockState } from '../../../utils/BlockState'
import { ResourceLocation } from '../../../utils/ResourceLocation'
import {
  getAllKeys,
  getCompound,
  getCompoundList,
  getInt,
  getLongArray,
  getString,
  parseNbt,
  type NbtCompound
} from '../../nbt'

export class LitematicaSchematic extends CompositeSchematic implements IStaticSchematic {
  /**
   * Parses a .litematic file (gzip-compressed NBT) into a schematic.
   */
  static parse (input: Uint8Array): LitematicaSchematic {
    const nbt = parseNbt(input)
    const version = getInt(nbt, 'Version')
    switch (version) {
      case 4: // 1.12
      case 5: // 1.13-1.17
      case 6: // 1.18-1.20
        throw new Error('UnsupportedOperationException: This litematic Version is too old.')
      case 7: // 1.21+
        return new LitematicaSchematic(nbt)
      default:
        throw new Error('UnsupportedOperationException: Unsuported Version of a Litematica Schematic')
    }
  }

  /** Parses a .litematic file from disk. */
  static parseFile (file: string): LitematicaSchematic {
    return LitematicaSchematic.parse(readFileSync(file))
  }

  constructor (nbt: NbtCompound) {
    super(0, 0, 0)
    this.fillInSchematic(nbt)
  }

  private static getRegions (nbt: NbtCompound): NbtCompound[] {
    const regions = getCompound(nbt, 'Regions')
    return getAllKeys(regions).map(key => getCompound(regions, key))
  }

  private static getMinOfSubregion (subReg: NbtCompound, axis: string): number {
    const position = getCompound(subReg, 'Position')
    const size = getCompound(subReg, 'Size')
    const a = getInt(position, axis)
    const b = getInt(size, axis)
    return Math.min(a, a + b + 1)
  }

  private static getBlockList (blockStatePalette: NbtCompound[]): BlockState[] {
    return blockStatePalette.map(tag => {
      const name = getString(tag, 'Name')
      const blockKey = ResourceLocation.tryParse(name)
      let blockName: string
      if (blockKey === null || blockKey.namespace !== 'minecraft') {
        blockName = 'air'
      } else {
        try {
          BlockState.fromName(blockKey.path)
          blockName = blockKey.path
        } catch {
          blockName = 'air'
        }
      }
      const properties = getCompound(tag, 'Properties')
      return LitematicaSchematic.getBlockState(blockName, properties)
    })
  }

  private static getBlockState (blockName: string, properties: NbtCompound): BlockState {
    let state = BlockState.fromName(blockName)
    const applied: Record<string, string> = {}
    for (const key of getAllKeys(properties)) {
      if (!state.hasProperty(key)) continue
      const propertyValue = getString(properties, key)
      try {
        state = BlockState.fromName(blockName, { ...applied, [key]: propertyValue })
        applied[key] = propertyValue
      } catch (error) {
        throw new Error(`IllegalArgumentException: Invalid value for property ${key}`, { cause: error })
      }
    }
    return state
  }

  private static getBitsPerBlock (amountOfBlockTypes: number): number {
    return Math.max(2, Math.ceil(Math.log(amountOfBlockTypes) / Math.log(2)))
  }

  private static getVolume (subReg: NbtCompound): number {
    const size = getCompound(subReg, 'Size')
    return Math.abs(getInt(size, 'x') * getInt(size, 'y') * getInt(size, 'z'))
  }

  private static getMinOfSchematic (nbt: NbtCompound, axis: string): number {
    let n = 2147483647
    for (const subReg of LitematicaSchematic.getRegions(nbt)) {
      n = Math.min(n, LitematicaSchematic.getMinOfSubregion(subReg, axis))
    }
    return n
  }

  private fillInSchematic (nbt: NbtCompound): void {
    const offsetMinX = LitematicaSchematic.getMinOfSchematic(nbt, 'x')
    const offsetMinY = LitematicaSchematic.getMinOfSchematic(nbt, 'y')
    const offsetMinZ = LitematicaSchematic.getMinOfSchematic(nbt, 'z')
    for (const subReg of LitematicaSchematic.getRegions(nbt)) {
      const usedBlockTypes = getCompoundList(subReg, 'BlockStatePalette')
      const blockList = LitematicaSchematic.getBlockList(usedBlockTypes)

      const bitsPerBlock = LitematicaSchematic.getBitsPerBlock(usedBlockTypes.length)
      const regionVolume = LitematicaSchematic.getVolume(subReg)
      const blockStateArray = getLongArray(subReg, 'BlockStates')

      const bitArray = new LitematicaBitArray(bitsPerBlock, regionVolume, blockStateArray)
      this.writeSubregionIntoSchematic(subReg, offsetMinX, offsetMinY, offsetMinZ, blockList, bitArray)
    }
  }

  private writeSubregionIntoSchematic (
    subReg: NbtCompound,
    offsetMinX: number,
    offsetMinY: number,
    offsetMinZ: number,
    blockList: BlockState[],
    bitArray: LitematicaBitArray
  ): void {
    const offsetX = LitematicaSchematic.getMinOfSubregion(subReg, 'x') - offsetMinX
    const offsetY = LitematicaSchematic.getMinOfSubregion(subReg, 'y') - offsetMinY
    const offsetZ = LitematicaSchematic.getMinOfSubregion(subReg, 'z') - offsetMinZ
    const size = getCompound(subReg, 'Size')
    const sizeX = Math.abs(getInt(size, 'x'))
    const sizeY = Math.abs(getInt(size, 'y'))
    const sizeZ = Math.abs(getInt(size, 'z'))
    const states: BlockState[][][] = new Array(sizeX)
    for (let x = 0; x < sizeX; x++) {
      const zs: BlockState[][] = new Array(sizeZ)
      for (let z = 0; z < sizeZ; z++) {
        zs[z] = new Array<BlockState>(sizeY)
      }
      states[x] = zs
    }
    let index = 0
    for (let y = 0; y < sizeY; y++) {
      for (let z = 0; z < sizeZ; z++) {
        for (let x = 0; x < sizeX; x++) {
          const paletteIndex = bitArray.getAt(index)
          const state = blockList[paletteIndex]
          if (state === undefined) {
            throw new Error(`ArrayIndexOutOfBoundsException: palette index ${paletteIndex}`)
          }
          states[x]![z]![y] = state
          index++
        }
      }
    }
    this.put(new StaticSchematic(states), offsetX, offsetY, offsetZ)
  }

  getDirect (x: number, y: number, z: number): BlockState {
    return this.desiredState(x, y, z, null, [])
  }

  getColumn (x: number, z: number): BlockState[] {
    const column = new Array<BlockState>(this.heightY())
    for (let i = 0; i < this.heightY(); i++) {
      column[i] = this.getDirect(x, i, z)
    }
    return column
  }
}

function roundUp (number: number, interval: number): number {
  let sign = 1
  if (interval === 0) {
    return 0
  } else if (number === 0) {
    return interval
  } else {
    if (number < 0) {
      sign = -1
    }
    const i = number % (interval * sign)
    return i === 0 ? number : number + (interval * sign) - i
  }
}

/** Based on maruohon's LitematicaBitArray, matching upstream Java semantics. */
class LitematicaBitArray {
  private readonly longArray: bigint[]
  private readonly bitsPerEntry: number
  private readonly maxEntryValue: bigint
  private readonly arraySize: number

  constructor (bitsPerEntryIn: number, arraySizeIn: number, longArrayIn: bigint[] | null) {
    if (bitsPerEntryIn < 1 || bitsPerEntryIn > 32) {
      throw new Error(`IllegalArgumentException: bitsPerEntry ${bitsPerEntryIn} is not in the range 1..32`)
    }
    this.arraySize = arraySizeIn
    this.bitsPerEntry = bitsPerEntryIn
    this.maxEntryValue = (1n << BigInt(bitsPerEntryIn)) - 1n

    if (longArrayIn !== null) {
      this.longArray = longArrayIn
    } else {
      const length = Math.trunc(roundUp(arraySizeIn * bitsPerEntryIn, 64) / 64)
      this.longArray = new Array<bigint>(length).fill(0n)
    }
  }

  getAt (index: number): number {
    if (index < 0 || index > this.arraySize - 1) {
      throw new Error(`IllegalArgumentException: index ${index} is not in the range 0..${this.arraySize - 1}`)
    }
    const idx = BigInt(index)
    const bits = BigInt(this.bitsPerEntry)
    const startOffset = idx * bits
    const startArrIndex = Number(startOffset >> 6n)
    const endArrIndex = Number(((idx + 1n) * bits - 1n) >> 6n)
    const startBitOffset = Number(startOffset & 0x3Fn)

    if (startArrIndex >= this.longArray.length || endArrIndex >= this.longArray.length) {
      throw new Error(`ArrayIndexOutOfBoundsException: long array index ${endArrIndex}`)
    }

    if (startArrIndex === endArrIndex) {
      const value = (BigInt.asUintN(64, this.longArray[startArrIndex]!) >> BigInt(startBitOffset)) & this.maxEntryValue
      return Number(value)
    } else {
      const endOffset = 64 - startBitOffset
      const value = (
        (BigInt.asUintN(64, this.longArray[startArrIndex]!) >> BigInt(startBitOffset)) |
        (this.longArray[endArrIndex]! << BigInt(endOffset))
      ) & this.maxEntryValue
      return Number(value)
    }
  }

  size (): number {
    return this.arraySize
  }
}

