// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/BlockUtils.java

import { getBlockDefForName, normalizeBlockName } from '../../utils/BlockRegistry'
import type { BlockDef } from '../../utils/BlockState'

/**
 * @author Brady
 * @since 10/6/2018
 */
export class BlockUtils {
  private constructor () {}

  static blockToString (block: BlockDef): string {
    const colon = block.name.indexOf(':')
    if (colon !== -1 && !block.name.startsWith('minecraft:')) {
      // Baritone is running on top of forge with mods installed, perhaps?
      return block.name
    }
    // normally, only write the part after the minecraft:
    return normalizeBlockName(block.name)
  }

  static stringToBlockRequired (name: string): BlockDef {
    const block = BlockUtils.stringToBlockNullable(name)
    if (block === null) {
      throw new Error(`Invalid block name ${name}`)
    }
    return block
  }

  static stringToBlockNullable (name: string): BlockDef | null {
    if (BlockUtils.resourceCache.has(name)) {
      return BlockUtils.resourceCache.get(name) ?? null
    }
    let block: BlockDef | null
    const colon = name.indexOf(':')
    if (colon !== -1 && name.slice(0, colon) !== 'minecraft') {
      block = null
    } else {
      try {
        block = getBlockDefForName(name)
      } catch {
        block = null
      }
    }
    BlockUtils.resourceCache.set(name, block)
    return block
  }

  private static readonly resourceCache = new Map<string, BlockDef | null>()
}
