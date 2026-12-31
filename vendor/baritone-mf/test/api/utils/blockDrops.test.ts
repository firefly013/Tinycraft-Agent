import { describe, expect, it } from 'vitest'
import registryLoader from 'prismarine-registry'
import { BLOCK_DROPS } from '../../../src/api/utils/blockDrops.generated'
import { BlockOptionalMeta, itemStackHash } from '../../../src/api/utils/BlockOptionalMeta'
import { BlockOptionalMetaLookup } from '../../../src/api/utils/BlockOptionalMetaLookup'
import { BlockState } from '../../../src/utils/BlockState'
import type { ItemLike } from '../../../src/api/utils/PlayerLike'

const registry = registryLoader('1.21.4') as unknown as {
  itemsByName: Record<string, { id: number }>
  blocksByName: Record<string, unknown>
}

const idToName = new Map<number, string>()
for (const [name, item] of Object.entries(registry.itemsByName)) {
  idToName.set(item.id, name.startsWith('minecraft:') ? name.slice(10) : name)
}

function namesOf (ids: readonly number[]): string[] {
  return ids.map(id => {
    const name = idToName.get(id)
    if (name === undefined) throw new Error(`unknown item id ${id}`)
    return name
  }).sort()
}

function item (name: string): ItemLike {
  const entry = registry.itemsByName[name]
  return {
    type: entry?.id ?? 0,
    name,
    count: 1,
    enchantments: [],
    isEmpty: () => false
  }
}

function normal (block: string): string[] {
  const entry = BLOCK_DROPS[block]
  if (entry === undefined) throw new Error(`missing ${block}`)
  return namesOf(entry.normal)
}

function silk (block: string): string[] {
  const entry = BLOCK_DROPS[block]
  if (entry === undefined) throw new Error(`missing ${block}`)
  return namesOf(entry.silk)
}

describe('generated 1.21.4 block drops', () => {
  it('covers every 1.21.4 registry block and keeps silk as a superset of normal', () => {
    for (const block of Object.keys(registry.blocksByName)) {
      expect(BLOCK_DROPS[block], block).toBeDefined()
    }
    for (const [block, entry] of Object.entries(BLOCK_DROPS)) {
      const silkSet = new Set(entry.silk)
      for (const id of entry.normal) {
        expect(silkSet.has(id), `${block} silk missing normal id ${id}`).toBe(true)
      }
    }
  })

  it('inherits standing loot tables for the 60 wall-attached blocks like vanilla Block#getLootTable', () => {
    const wallAttached = (name: string): boolean => {
      const segments = name.split('_')
      if (!segments.includes('wall')) return false
      return name === 'wall_torch' ||
        name.endsWith('_wall_torch') ||
        name.endsWith('_wall_sign') ||
        name.endsWith('_wall_hanging_sign') ||
        name.endsWith('_wall_skull') ||
        name.endsWith('_wall_head') ||
        name.endsWith('_wall_banner') ||
        name.endsWith('_wall_fan')
    }
    const standingCounterpart = (name: string): string =>
      name.split('_').filter(segment => segment !== 'wall').join('_')
    const wallBlocks = Object.keys(BLOCK_DROPS).filter(wallAttached)
    expect(wallBlocks).toHaveLength(60)
    for (const wall of wallBlocks) {
      const standing = standingCounterpart(wall)
      expect(BLOCK_DROPS[standing], `${wall} -> ${standing}`).toBeDefined()
      expect(BLOCK_DROPS[wall], `${wall} drops equal ${standing}`).toEqual(BLOCK_DROPS[standing])
    }

    // Representatives from every wall-attached family.
    expect(normal('wall_torch')).toEqual(['torch'])
    expect(silk('wall_torch')).toEqual(['torch'])
    expect(normal('redstone_wall_torch')).toEqual(['redstone_torch'])
    expect(normal('soul_wall_torch')).toEqual(['soul_torch'])
    expect(normal('oak_wall_sign')).toEqual(['oak_sign'])
    expect(silk('oak_wall_sign')).toEqual(['oak_sign'])
    expect(normal('white_wall_banner')).toEqual(['white_banner'])
    expect(silk('white_wall_banner')).toEqual(['white_banner'])
    expect(normal('skeleton_wall_skull')).toEqual(['skeleton_skull'])
    expect(silk('skeleton_wall_skull')).toEqual(['skeleton_skull'])
    expect(normal('player_wall_head')).toEqual(['player_head'])
    expect(silk('player_wall_head')).toEqual(['player_head'])
    expect(normal('tube_coral_wall_fan')).toEqual([])
    expect(silk('tube_coral_wall_fan')).toEqual(['tube_coral_fan'])
    expect(silk('tube_coral_wall_fan')).toEqual(silk('tube_coral_fan'))
    expect(normal('dead_tube_coral_wall_fan')).toEqual([])
    expect(silk('dead_tube_coral_wall_fan')).toEqual(['dead_tube_coral_fan'])

    // The 20 genuinely loot-table-less blocks stay empty (60 wall + 20 no-table = the 80
    // blocks without data/minecraft/loot_table/blocks/<name>.json in the 1.21.4 jar).
    const noLootTable = [
      'air', 'bedrock', 'water', 'lava', 'piston_head', 'moving_piston', 'end_portal',
      'end_portal_frame', 'command_block', 'repeating_command_block', 'chain_command_block',
      'barrier', 'light', 'end_gateway', 'structure_void', 'bubble_column', 'void_air',
      'cave_air', 'structure_block', 'jigsaw'
    ]
    expect(noLootTable).toHaveLength(20)
    for (const block of noLootTable) {
      expect(BLOCK_DROPS[block], block).toEqual({ normal: [], silk: [] })
    }
  })

  it('matches well-known 1.21.4 block drops', () => {
    expect(normal('pale_oak_log')).toEqual(['pale_oak_log'])
    expect(silk('pale_oak_log')).toEqual(['pale_oak_log'])
    expect(normal('pale_oak_leaves')).toEqual([])
    expect(silk('pale_oak_leaves')).toEqual(['pale_oak_leaves'])
    expect(normal('tuff_bricks')).toEqual(['tuff_bricks'])
    expect(normal('resin_clump')).toEqual(['resin_clump'])
    // Default wheat state is age=0, so only the seeds fallback entry matches (not grain).
    expect(normal('wheat')).toEqual(['wheat_seeds'])
    expect(silk('wheat')).toEqual(['wheat_seeds'])
    expect(normal('oak_leaves')).toEqual([])
    expect(silk('oak_leaves')).toEqual(['oak_leaves'])
    expect(normal('diamond_ore')).toEqual(['diamond'])
    expect(silk('diamond_ore')).toEqual(['diamond', 'diamond_ore'])
    expect(normal('deepslate_diamond_ore')).toEqual(['diamond'])
    expect(silk('deepslate_diamond_ore')).toEqual(['deepslate_diamond_ore', 'diamond'])
    expect(normal('grass_block')).toEqual(['dirt'])
    expect(silk('grass_block')).toEqual(['dirt', 'grass_block'])
    expect(normal('stone')).toEqual(['cobblestone'])
    expect(silk('stone')).toEqual(['cobblestone', 'stone'])
    expect(normal('copper_ore')).toEqual(['raw_copper'])
    expect(normal('redstone_ore')).toEqual(['redstone'])
    expect(normal('lapis_ore')).toEqual(['lapis_lazuli'])
    expect(normal('amethyst_cluster')).toEqual(['amethyst_shard'])
    expect(normal('bookshelf')).toEqual(['book'])
    expect(silk('bookshelf')).toEqual(['book', 'bookshelf'])
  })

  it('short_grass follows vanilla seed-1 LegacyRandomSource semantics', () => {
    // short_grass.json: shears -> short_grass (false for netherite pickaxes); otherwise
    // random_chance 0.125 -> wheat_seeds. Vanilla LegacyRandomSource seed 1 draws
    // 0.7308782 first (verified against the server jar's LegacyRandomSource class), which
    // fails the 0.125 roll; the second draw is 0.100473. So the faithful seed-1 result is
    // empty, while wheat_seeds is the only possible non-shears drop once that roll passes.
    expect(BLOCK_DROPS.short_grass).toEqual({ normal: [], silk: [] })
    expect(normal('short_grass')).toEqual([])
    expect(silk('short_grass')).toEqual([])
  })

  it('exposes item-stack matching and the public (blockDef, considerSilkTouch) constructor', () => {
    const diamondOre = BlockState.fromName('diamond_ore').getBlock()
    const normalBom = new BlockOptionalMeta(diamondOre, false)
    const silkBom = new BlockOptionalMeta(diamondOre, true)
    expect(normalBom.matches(item('diamond'))).toBe(true)
    expect(normalBom.matches(item('diamond_ore'))).toBe(false)
    expect(silkBom.matches(item('diamond'))).toBe(true)
    expect(silkBom.matches(item('diamond_ore'))).toBe(true)
    expect(itemStackHash(item('diamond'))).toBe(registry.itemsByName.diamond!.id)
    expect(itemStackHash({ type: 0, name: 'unlisted_item', count: 1, enchantments: [], isEmpty: () => false }))
      .toBeLessThan(0)

    const lookup = new BlockOptionalMetaLookup(['pale_oak_log', 'tuff_bricks', 'resin_clump'])
    expect(lookup.has(BlockState.fromName('pale_oak_log'))).toBe(true)
    expect(lookup.has(BlockState.fromName('pale_oak_log', { axis: 'x' }))).toBe(true)
    expect(lookup.has(item('pale_oak_log'))).toBe(true)
    expect(lookup.has(item('tuff_bricks'))).toBe(true)
    expect(lookup.has(item('resin_clump'))).toBe(true)
    expect(lookup.has(item('stone'))).toBe(false)
    expect(lookup.hasStateId(BlockState.fromName('tuff_bricks').stateId)).toBe(true)
    expect(lookup.hasStateId(BlockState.fromName('stone').stateId)).toBe(false)
  })
})
