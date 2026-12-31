// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/schematic/format/defaults/MCEditSchematic.java
// Notes:
// - The "Data" metadata array is ignored (commented out upstream),
//   and block ids go through Minecraft's ItemIdFix mapping before registry lookup.
// - Legacy ids whose fixed name no longer exists as a 1.21.4 block resolve to air, as upstream.

import { StaticSchematic } from '../../../api/schematic/StaticSchematic'
import { BlockState } from '../../../utils/BlockState'
import { ResourceLocation } from '../../../utils/ResourceLocation'
import { getByteArray, getInt, getString, hasTag, type NbtCompound } from '../../nbt'
import { getItemIdFixName } from '../itemIdFix'

const AIR_STATE = BlockState.fromName('air')

function resolveLegacyBlock (blockID: number): BlockState {
  const name = getItemIdFixName(blockID)
  const blockKey = ResourceLocation.tryParse(name)
  if (blockKey === null || blockKey.namespace !== 'minecraft') {
    return AIR_STATE
  }
  try {
    return BlockState.fromName(blockKey.path)
  } catch {
    return AIR_STATE
  }
}

export class MCEditSchematic extends StaticSchematic {
  constructor (schematic: NbtCompound) {
    super()
    const type = getString(schematic, 'Materials')
    if (type !== 'Alpha') {
      throw new Error(`IllegalStateException: bad schematic ${type}`)
    }
    this.x = getInt(schematic, 'Width')
    this.y = getInt(schematic, 'Height')
    this.z = getInt(schematic, 'Length')
    const blocks = getByteArray(schematic, 'Blocks')

    let additional: number[] | null = null
    if (hasTag(schematic, 'AddBlocks')) {
      const addBlocks = getByteArray(schematic, 'AddBlocks')
      additional = new Array<number>(addBlocks.length * 2)
      for (let i = 0; i < addBlocks.length; i++) {
        const add = addBlocks[i]! & 0xFF
        additional[i * 2] = (add >> 4) & 0xF
        additional[i * 2 + 1] = add & 0xF
      }
    }

    const states: BlockState[][][] = new Array(this.x)
    for (let x = 0; x < this.x; x++) {
      const zs: BlockState[][] = new Array(this.z)
      for (let z = 0; z < this.z; z++) {
        zs[z] = new Array<BlockState>(this.y)
      }
      states[x] = zs
    }

    for (let y = 0; y < this.y; y++) {
      for (let z = 0; z < this.z; z++) {
        for (let x = 0; x < this.x; x++) {
          const blockInd = (y * this.z + z) * this.x + x
          if (blockInd < 0 || blockInd >= blocks.length) {
            throw new Error(`ArrayIndexOutOfBoundsException: block index ${blockInd}`)
          }
          let blockID = blocks[blockInd]! & 0xFF
          if (additional !== null) {
            if (blockInd >= additional.length) {
              throw new Error(`ArrayIndexOutOfBoundsException: AddBlocks index ${blockInd}`)
            }
            blockID |= additional[blockInd]! << 8
          }
          states[x]![z]![y] = resolveLegacyBlock(blockID)
        }
      }
    }
    this.states = states
  }
}
