// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/schematic/format/defaults/SpongeSchematic.java
// Notes:
// - Upstream (1.21.4) supports Sponge Schematic versions 1 and 2 only; DefaultSchematicFormats rejects other versions.
// - Unknown block ids and non-minecraft namespaces resolve to air, as upstream.

import { StaticSchematic } from '../../../api/schematic/StaticSchematic'
import { BlockState } from '../../../utils/BlockState'
import { ResourceLocation } from '../../../utils/ResourceLocation'
import { VarInt } from '../../../utils/type/VarInt'
import {
  getAllKeys,
  getByteArray,
  getCompound,
  getInt,
  type NbtCompound
} from '../../nbt'

const REGEX = /^(?<location>(\w+:)?\w+)(\[(?<properties>(\w+=\w+,?)+)])?$/

class SerializedBlockState {
  private blockState: BlockState | null = null

  private constructor (
    private readonly resourceLocation: ResourceLocation,
    private readonly properties: Map<string, string>
  ) {}

  private deserialize (): BlockState {
    if (this.blockState === null) {
      let blockName: string
      if (this.resourceLocation.namespace === 'minecraft') {
        try {
          BlockState.fromName(this.resourceLocation.path)
          blockName = this.resourceLocation.path
        } catch {
          blockName = 'air'
        }
      } else {
        blockName = 'air'
      }

      let state = BlockState.fromName(blockName)
      const applied: Record<string, string> = {}
      const keys = [...this.properties.keys()].sort()
      for (const key of keys) {
        if (!state.hasProperty(key)) continue
        const value = this.properties.get(key)!
        try {
          state = BlockState.fromName(blockName, { ...applied, [key]: value })
          applied[key] = value
        } catch (error) {
          throw new Error(`IllegalArgumentException: Invalid value for property ${key}`, { cause: error })
        }
      }
      this.blockState = state
    }
    return this.blockState
  }

  static getFromString (s: string): SerializedBlockState | null {
    const matcher = REGEX.exec(s)
    if (matcher === null) {
      return null
    }
    try {
      const location = matcher.groups?.location ?? ''
      const rawProperties = matcher.groups?.properties
      const resourceLocation = ResourceLocation.parse(location)
      const properties = new Map<string, string>()
      if (rawProperties !== undefined) {
        for (const property of rawProperties.split(',')) {
          const split = property.split('=')
          properties.set(split[0]!, split[1]!)
        }
      }
      return new SerializedBlockState(resourceLocation, properties)
    } catch {
      return null
    }
  }

  static deserializeString (tag: string): BlockState {
    const serializedState = SerializedBlockState.getFromString(tag)
    if (serializedState === null) {
      throw new Error('IllegalArgumentException: Unable to parse palette tag')
    }
    return serializedState.deserialize()
  }
}

export class SpongeSchematic extends StaticSchematic {
  constructor (nbt: NbtCompound) {
    super()
    this.x = getInt(nbt, 'Width')
    this.y = getInt(nbt, 'Height')
    this.z = getInt(nbt, 'Length')

    const states: BlockState[][][] = new Array(this.x)
    for (let x = 0; x < this.x; x++) {
      const zs: BlockState[][] = new Array(this.z)
      for (let z = 0; z < this.z; z++) {
        zs[z] = new Array<BlockState>(this.y)
      }
      states[x] = zs
    }
    this.states = states

    const palette = new Map<number, BlockState>()
    const paletteTag = getCompound(nbt, 'Palette')
    for (const tag of getAllKeys(paletteTag)) {
      const index = getInt(paletteTag, tag)
      palette.set(index, SerializedBlockState.deserializeString(tag))
    }

    // BlockData is stored as an NBT byte[], however, the actual data that is represented is a varint[]
    const rawBlockData = getByteArray(nbt, 'BlockData')
    const blockData = new Array<number>(this.x * this.y * this.z)
    let offset = 0
    for (let i = 0; i < blockData.length; i++) {
      if (offset >= rawBlockData.length) {
        throw new Error('IllegalArgumentException: No remaining bytes in BlockData for complete schematic')
      }
      const varInt = VarInt.read(rawBlockData, offset)
      blockData[i] = varInt.getValue()
      offset += varInt.getSize()
    }

    for (let y = 0; y < this.y; y++) {
      for (let z = 0; z < this.z; z++) {
        for (let x = 0; x < this.x; x++) {
          const index = (y * this.z + z) * this.x + x
          const state = palette.get(blockData[index]!)
          if (state === undefined) {
            throw new Error(`IllegalArgumentException: Invalid Palette Index ${index}`)
          }
          states[x]![z]![y] = state
        }
      }
    }
  }
}
