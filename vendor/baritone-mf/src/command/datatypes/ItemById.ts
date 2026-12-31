// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/datatypes/ItemById.java

import registryFactory from 'prismarine-registry'
import type { IDatatypeContext } from '../../api/command/datatypes/IDatatypeContext'
import type { IDatatypeFor } from '../../api/command/datatypes/IDatatypeFor'
import { TabCompleteHelper } from '../../api/command/helpers/TabCompleteHelper'
import { ResourceLocation } from '../../utils/ResourceLocation'

export interface ItemDef {
  readonly id: number
  readonly name: string
}

interface RawItem {
  id: number
  name: string
}

interface RegistryData {
  itemsByName: Record<string, RawItem>
  itemsArray: RawItem[]
}

const registry = registryFactory('1.21.4') as unknown as RegistryData
const itemDefs = new Map<string, ItemDef>()

function itemDefFor (raw: RawItem): ItemDef {
  let def = itemDefs.get(raw.name)
  if (def === undefined) {
    def = Object.freeze({ id: raw.id, name: raw.name })
    itemDefs.set(raw.name, def)
  }
  return def
}

export class ItemById implements IDatatypeFor<ItemDef> {
  static readonly INSTANCE = new ItemById()

  get (ctx: IDatatypeContext): ItemDef {
    const id = ResourceLocation.parse(ctx.getConsumer().getString())
    if (id.namespace !== 'minecraft') {
      throw new Error('No item found by that id')
    }
    const raw = Object.prototype.hasOwnProperty.call(registry.itemsByName, id.path)
      ? registry.itemsByName[id.path]
      : undefined
    if (raw === undefined) {
      throw new Error('No item found by that id')
    }
    return itemDefFor(raw)
  }

  tabComplete (ctx: IDatatypeContext): string[] {
    return new TabCompleteHelper()
      .append(registry.itemsArray.map(item => `minecraft:${item.name}`))
      .filterPrefixNamespaced(ctx.getConsumer().getString())
      .sortAlphabetically()
      .stream()
  }
}
