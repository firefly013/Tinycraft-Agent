// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/datatypes/BlockById.java

import type { IDatatypeContext } from '../../api/command/datatypes/IDatatypeContext'
import type { IDatatypeFor } from '../../api/command/datatypes/IDatatypeFor'
import { TabCompleteHelper } from '../../api/command/helpers/TabCompleteHelper'
import { getBlockDefForName, registry } from '../../utils/BlockRegistry'
import type { BlockDef } from '../../utils/BlockState'
import { ResourceLocation } from '../../utils/ResourceLocation'

interface RegistryLike {
  blocksByName: Record<string, unknown>
}

function allBlockIds (): string[] {
  const lookup = registry as unknown as RegistryLike
  return Object.keys(lookup.blocksByName).map(name => `minecraft:${name}`)
}

export class BlockById implements IDatatypeFor<BlockDef> {
  static readonly INSTANCE = new BlockById()

  get (ctx: IDatatypeContext): BlockDef {
    const id = ResourceLocation.parse(ctx.getConsumer().getString())
    if (id.namespace !== 'minecraft') {
      throw new Error('no block found by that id')
    }
    try {
      return getBlockDefForName(id.path)
    } catch {
      throw new Error('no block found by that id')
    }
  }

  tabComplete (ctx: IDatatypeContext): string[] {
    const arg = ctx.getConsumer().getString()
    return new TabCompleteHelper()
      .append(allBlockIds())
      .filterPrefixNamespaced(arg)
      .sortAlphabetically()
      .stream()
  }
}
