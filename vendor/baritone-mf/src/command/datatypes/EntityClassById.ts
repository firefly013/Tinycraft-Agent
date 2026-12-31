// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/datatypes/EntityClassById.java

import registryFactory from 'prismarine-registry'
import type { IDatatypeContext } from '../../api/command/datatypes/IDatatypeContext'
import type { IDatatypeFor } from '../../api/command/datatypes/IDatatypeFor'
import { TabCompleteHelper } from '../../api/command/helpers/TabCompleteHelper'
import { ResourceLocation } from '../../utils/ResourceLocation'

interface RawEntityType {
  id: number
  name: string
  type?: string
}

const LIVING_ENTITY_TYPES = new Set([
  'player',
  'mob',
  'hostile',
  'passive',
  'animal',
  'ambient',
  'water_creature',
  'living'
])

interface RegistryData {
  entitiesByName: Record<string, RawEntityType>
  entitiesArray: RawEntityType[]
}

const registry = registryFactory('1.21.4') as unknown as RegistryData
const entityTypes = new Map<string, EntityType>()

export class EntityType {
  readonly id: number
  readonly name: string

  private constructor (id: number, name: string) {
    this.id = id
    this.name = name
  }

  static forRaw (raw: RawEntityType): EntityType {
    let type = entityTypes.get(raw.name)
    if (type === undefined) {
      type = new EntityType(raw.id, raw.name)
      entityTypes.set(raw.name, type)
    }
    return type
  }

  toString (): string {
    return `minecraft:${this.name}`
  }
}

/** Registry-category lookup used when an EntityLike adapter doesn't carry isLiving(). */
export function isLivingEntityTypeKey (key: string): boolean | null {
  const colon = key.indexOf(':')
  const namespace = colon === -1 ? 'minecraft' : key.slice(0, colon)
  const path = colon === -1 ? key : key.slice(colon + 1)
  if (namespace !== 'minecraft') {
    return null
  }
  const raw = Object.prototype.hasOwnProperty.call(registry.entitiesByName, path)
    ? registry.entitiesByName[path]
    : undefined
  if (raw === undefined) {
    return null
  }
  return raw.type !== undefined && LIVING_ENTITY_TYPES.has(raw.type)
}

export class EntityClassById implements IDatatypeFor<EntityType> {
  static readonly INSTANCE = new EntityClassById()

  get (ctx: IDatatypeContext): EntityType {
    const id = ResourceLocation.parse(ctx.getConsumer().getString())
    if (id.namespace !== 'minecraft') {
      throw new Error('no entity found by that id')
    }
    const raw = Object.prototype.hasOwnProperty.call(registry.entitiesByName, id.path)
      ? registry.entitiesByName[id.path]
      : undefined
    if (raw === undefined) {
      throw new Error('no entity found by that id')
    }
    return EntityType.forRaw(raw)
  }

  tabComplete (ctx: IDatatypeContext): string[] {
    return new TabCompleteHelper()
      .append(registry.entitiesArray.map(entity => `minecraft:${entity.name}`))
      .filterPrefixNamespaced(ctx.getConsumer().getString())
      .sortAlphabetically()
      .stream()
  }
}
