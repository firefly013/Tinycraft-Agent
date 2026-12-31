// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/BlockOptionalMeta.java
//
// Item-stack matching uses generated vanilla 1.21.4 block loot-table results
// (blockDrops.generated.ts, regenerated from the Mojang server jar by
// scripts/generateBlockDrops.mjs) evaluated exactly like upstream's synthetic loot context:
// netherite pickaxe (or silk_touch level 1 netherite pickaxe for considerSilkTouch), default
// block state, origin (0,0,0), LegacyRandomSource seed 1. Upstream hashes an ItemStack by item
// identity plus damage and then subtracts the damage; in this port an item's registry id is
// that identity (unknown items fall back to a deterministic negative hash of their name).

import { BlockState, type BlockDef } from '../../utils/BlockState'
import { getBlockDefForName, getRegistryBlock, normalizeBlockName, registry } from '../../utils/BlockRegistry'
import { ResourceLocation } from '../../utils/ResourceLocation'
import { BLOCK_DROPS } from './blockDrops.generated'
import type { ItemLike } from './PlayerLike'

// id or id[] or id[properties] where id and properties are any text with at least one character
const PATTERN = /^(?<id>.+?)(?:\[(?<properties>.+?)?\])?$/

interface RegistryItemInfo {
  id: number
  name: string
}

interface RegistryExtras {
  itemsByName: Record<string, RegistryItemInfo | undefined>
}

function registryExtras (): RegistryExtras {
  return registry as unknown as RegistryExtras
}

function fallbackItemHash (name: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < name.length; i++) {
    hash ^= name.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  // Negative so it cannot collide with a non-negative registry item id.
  return -(Math.abs(hash | 0) + 1)
}

/**
 * Item identity used for stack matching (upstream IItemStack#getBaritoneHash() minus damage).
 */
export function itemStackHash (stack: ItemLike): number {
  const name = normalizeBlockName(stack.name ?? '')
  if (name.length > 0 && name !== 'unknown') {
    const item = registryExtras().itemsByName[name]
    if (item !== undefined) {
      return item.id
    }
    return fallbackItemHash(name)
  }
  return stack.type
}

function stackHashesForBlock (block: BlockDef, considerSilkTouch: boolean): Set<number> {
  const blockName = normalizeBlockName(block.name)
  const entry = BLOCK_DROPS[blockName]
  if (entry === undefined) {
    throw new Error(`No generated block drops for ${blockName}`)
  }
  return new Set(considerSilkTouch ? entry.silk : entry.normal)
}

function javaSplit (raw: string, separator: string): string[] {
  if (raw === '') {
    return ['']
  }
  const parts = raw.split(separator)
  while (parts.length > 0 && parts[parts.length - 1] === '') {
    parts.pop()
  }
  return parts
}

function propertyValueEquals (
  expected: string | number | boolean,
  actual: string | number | boolean | undefined
): boolean {
  if (typeof expected === 'boolean' || typeof actual === 'boolean') {
    return expected === actual
  }
  if (typeof expected === 'number' || typeof actual === 'number') {
    return Number(expected) === Number(actual)
  }
  return expected === actual
}

function resolveBlock (id: string): BlockDef {
  const location = ResourceLocation.tryParse(id)
  if (location === null || location.namespace !== 'minecraft') {
    throw new Error(`Invalid block name ${id}`)
  }
  try {
    return getBlockDefForName(location.path)
  } catch {
    throw new Error(`Invalid block name ${id}`)
  }
}

function parseProperties (
  block: BlockDef,
  raw: string
): Map<string, string | number | boolean> {
  const rawProperties = new Map<string, string>()
  for (const pair of javaSplit(raw, ',')) {
    const parts = javaSplit(pair, '=')
    if (parts.length !== 2) {
      throw new Error(`"${pair}" is not a valid property-value pair`)
    }
    const [rawKey, rawValue] = parts as [string, string]
    if (rawProperties.has(rawKey)) {
      throw new Error(`Multiple entries with same key: ${rawKey}`)
    }
    rawProperties.set(rawKey, rawValue)
  }
  const validated = BlockState.fromName(block.name, Object.fromEntries(rawProperties))
  const normalized = new Map<string, string | number | boolean>()
  for (const key of rawProperties.keys()) {
    const value = validated.getValue(key)
    if (value === undefined) {
      throw new Error(`"${key}" is not a valid property on ${block.name}`)
    }
    normalized.set(key, value)
  }
  return normalized
}

function statesForProperties (
  block: BlockDef,
  properties: Map<string, string | number | boolean>
): Set<BlockState> {
  const states = new Set<BlockState>()
  const registryBlock = getRegistryBlock(block.name)
  for (let stateId = registryBlock.minStateId; stateId <= registryBlock.maxStateId; stateId++) {
    const state = BlockState.fromStateId(stateId)
    let matches = true
    for (const [key, value] of properties) {
      if (!propertyValueEquals(value, state.getValue(key))) {
        matches = false
        break
      }
    }
    if (matches) {
      states.add(state)
    }
  }
  return states
}

export class BlockOptionalMeta {
  private readonly block: BlockDef
  private readonly propertiesDescription: string
  private readonly blockstates: Set<BlockState>
  private readonly stateIds: Set<number>
  private readonly stackHashSet: Set<number>

  constructor (block: BlockDef)
  constructor (block: BlockDef, considerSilkTouch: boolean)
  constructor (selector: string)
  constructor (selector: BlockOptionalMeta, considerSilkTouch: boolean)
  constructor (blockOrSelector: BlockDef | string | BlockOptionalMeta, considerSilkTouch = false) {
    if (blockOrSelector instanceof BlockOptionalMeta) {
      this.block = blockOrSelector.block
      this.propertiesDescription = blockOrSelector.propertiesDescription
      this.blockstates = blockOrSelector.blockstates
      this.stateIds = blockOrSelector.stateIds
      this.stackHashSet = stackHashesForBlock(this.block, considerSilkTouch)
      return
    }
    if (typeof blockOrSelector === 'string') {
      const matcher = PATTERN.exec(blockOrSelector)
      if (matcher === null) {
        throw new Error('invalid block selector')
      }
      const selectorId = matcher.groups?.id ?? ''
      const rawProperties = matcher.groups?.properties
      this.block = resolveBlock(selectorId)
      const properties = rawProperties === undefined || rawProperties === ''
        ? new Map<string, string | number | boolean>()
        : parseProperties(this.block, rawProperties)
      this.propertiesDescription = rawProperties === undefined
        ? '{}'
        : `{${rawProperties.replaceAll('=', ':')}}`
      this.blockstates = statesForProperties(this.block, properties)
      this.stateIds = new Set([...this.blockstates].map(state => state.stateId))
      this.stackHashSet = stackHashesForBlock(this.block, false)
    } else {
      this.block = blockOrSelector
      this.propertiesDescription = '{}'
      this.blockstates = statesForProperties(this.block, new Map())
      this.stateIds = new Set([...this.blockstates].map(state => state.stateId))
      this.stackHashSet = stackHashesForBlock(this.block, considerSilkTouch)
    }
  }

  getBlock (): BlockDef {
    return this.block
  }

  matches (block: BlockDef): boolean
  matches (state: BlockState): boolean
  matches (stack: ItemLike): boolean
  matches (value: BlockDef | BlockState | ItemLike): boolean {
    if (value instanceof BlockState) {
      return value.getBlock().id === this.block.id && this.stateIds.has(value.stateId)
    }
    if ('count' in value) {
      return this.stackHashSet.has(itemStackHash(value))
    }
    return value.id === this.block.id
  }

  getAnyBlockState (): BlockState | null {
    const first = this.blockstates.values().next()
    return first.done ? null : first.value
  }

  getAllBlockStates (): Set<BlockState> {
    return this.blockstates
  }

  stateHashes (): ReadonlySet<number> {
    return this.stateIds
  }

  stackHashes (): ReadonlySet<number> {
    return this.stackHashSet
  }

  toString (): string {
    return `BlockOptionalMeta{block=Block{minecraft:${this.block.name}},properties=${this.propertiesDescription}}`
  }
}
