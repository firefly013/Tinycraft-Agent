import { describe, expect, it } from 'vitest'
import { BlockState, Blocks, blockByName } from '../../src/utils/BlockState'

// Every Blocks.<NAME> referenced by Baritone 1.21.4 Java sources (including
// WaterloggedSolidTopTest). Keep in sync with Blocks.ts.
const BARITONE_BLOCK_FIELDS = [
  'AIR', 'ANVIL', 'BAMBOO', 'BARRIER', 'BASALT', 'BEACON', 'BEDROCK', 'BEETROOTS',
  'BIG_DRIPLEAF', 'BLACK_BED', 'BLACK_SHULKER_BOX', 'BLACKSTONE', 'BLAST_FURNACE',
  'BLUE_BED', 'BLUE_SHULKER_BOX', 'BREWING_STAND', 'BROWN_BED', 'BROWN_MUSHROOM',
  'BROWN_SHULKER_BOX', 'BUBBLE_COLUMN', 'CACTUS', 'CARROTS', 'CAVE_AIR', 'CHEST',
  'COBBLESTONE', 'COBWEB', 'COCOA', 'CRAFTING_TABLE', 'CREEPER_HEAD',
  'CREEPER_WALL_HEAD', 'CRIMSON_NYLIUM', 'CYAN_BED', 'CYAN_SHULKER_BOX',
  'DARK_OAK_LEAVES', 'DEEPSLATE', 'DIRT', 'DIRT_PATH', 'DRAGON_EGG', 'DRAGON_HEAD',
  'DRAGON_WALL_HEAD', 'ENCHANTING_TABLE', 'ENDER_CHEST', 'END_GATEWAY', 'END_PORTAL',
  'END_PORTAL_FRAME', 'END_ROD', 'END_STONE', 'FARMLAND', 'FURNACE', 'GLASS',
  'GRASS_BLOCK', 'GRAVEL', 'GRAY_BED', 'GRAY_SHULKER_BOX', 'GREEN_BED',
  'GREEN_SHULKER_BOX', 'HONEY_BLOCK', 'HOPPER', 'ICE', 'JUKEBOX', 'JUNGLE_LEAVES',
  'JUNGLE_LOG', 'LADDER', 'LARGE_FERN', 'LAVA', 'LIGHT_BLUE_BED',
  'LIGHT_BLUE_SHULKER_BOX', 'LIGHT_GRAY_BED', 'LIGHT_GRAY_SHULKER_BOX', 'LILY_PAD',
  'LIME_BED', 'LIME_SHULKER_BOX', 'MAGENTA_BED', 'MAGENTA_SHULKER_BOX',
  'MAGMA_BLOCK', 'MELON', 'MYCELIUM', 'NETHER_BRICKS', 'NETHER_PORTAL', 'NETHERRACK',
  'NETHER_WART', 'OBSERVER', 'OBSIDIAN', 'ORANGE_BED', 'ORANGE_SHULKER_BOX',
  'PINK_BED', 'PINK_SHULKER_BOX', 'PLAYER_HEAD', 'PLAYER_WALL_HEAD', 'PODZOL',
  'POINTED_DRIPSTONE', 'POTATOES', 'POWDER_SNOW', 'PUMPKIN', 'PURPLE_BED',
  'PURPLE_SHULKER_BOX', 'QUARTZ_SLAB', 'RED_BED', 'RED_MUSHROOM', 'RED_SAND',
  'RED_SHULKER_BOX', 'SAND', 'SCAFFOLDING', 'SKELETON_SKULL',
  'SKELETON_WALL_SKULL', 'SNOW', 'SOUL_SAND', 'SOUL_SOIL', 'SPAWNER', 'STONE',
  'SUGAR_CANE', 'SWEET_BERRY_BUSH', 'TALL_GRASS', 'TERRACOTTA', 'TRAPPED_CHEST',
  'TRIPWIRE', 'TWISTING_VINES', 'TWISTING_VINES_PLANT', 'VINE', 'WARPED_NYLIUM',
  'WATER', 'WEEPING_VINES', 'WEEPING_VINES_PLANT', 'WHEAT', 'WHITE_BED',
  'WHITE_SHULKER_BOX', 'WITHER_ROSE', 'WITHER_SKELETON_SKULL',
  'WITHER_SKELETON_WALL_SKULL', 'YELLOW_BED', 'YELLOW_SHULKER_BOX', 'ZOMBIE_HEAD',
  'ZOMBIE_WALL_HEAD'
] as const

describe('BlockState', () => {
  it('resolves a named state with properties and prismarine-block data', () => {
    const state = BlockState.fromName('stone_slab', { type: 'top', waterlogged: true })

    expect(state.getName()).toBe('stone_slab')
    expect(state.getValue('type')).toBe('top')
    expect(state.getValue('waterlogged')).toBe(true)
    expect(state.hasProperty('type')).toBe(true)
    expect(state.hasProperty('waterlogged')).toBe(true)
    expect(state.hasProperty('not_a_property')).toBe(false)
    expect(state.getValue('not_a_property')).toBeUndefined()
    expect(state.isWaterlogged()).toBe(true)
    expect(state.getBlock()).toBe(Blocks.STONE_SLAB)
    expect(state.is(Blocks.STONE_SLAB)).toBe(true)
    expect(state.is(Blocks.STONE)).toBe(false)
    expect(state.getShapes().length).toBeGreaterThan(0)
    expect(state.getBoundingBox()).toBe('block')
    expect(state.getHardness()).toBe(2)
    expect(state.isDiggable()).toBe(true)
  })


  it('exposes vanilla outline shapes separately from collision shapes for plants and crops', () => {
    const wheatHeights = [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1]
    for (let age = 0; age <= 7; age++) {
      const state = BlockState.fromName('wheat', { age })
      expect(state.getShapes()).toEqual([])
      expect(state.getOutlineShapes()).toEqual([[0, 0, 0, 1, wheatHeights[age], 1]])
    }

    const cases: Array<[string, Record<string, string | number>, number[][]]> = [
      ['carrots', { age: 0 }, [[0, 0, 0, 1, 0.125, 1]]],
      ['carrots', { age: 7 }, [[0, 0, 0, 1, 0.5625, 1]]],
      ['potatoes', { age: 0 }, [[0, 0, 0, 1, 0.125, 1]]],
      ['potatoes', { age: 7 }, [[0, 0, 0, 1, 0.5625, 1]]],
      ['beetroots', { age: 3 }, [[0, 0, 0, 1, 0.5, 1]]],
      ['nether_wart', { age: 0 }, [[0, 0, 0, 1, 0.3125, 1]]],
      ['nether_wart', { age: 3 }, [[0, 0, 0, 1, 0.875, 1]]],
      ['sugar_cane', { age: 0 }, [[0.125, 0, 0.125, 0.875, 1, 0.875]]],
      ['sugar_cane', { age: 15 }, [[0.125, 0, 0.125, 0.875, 1, 0.875]]],
      ['poppy', {}, [[0.0625, 0, 0.0625, 0.4375, 0.625, 0.4375]]],
      ['torch', {}, [[0.375, 0, 0.375, 0.625, 0.625, 0.625]]],
      ['oak_sign', {}, [[0.25, 0, 0.25, 0.75, 1, 0.75]]],
      ['redstone_wire', {}, [[0.1875, 0, 0.1875, 0.8125, 0.0625, 0.8125]]],
      ['redstone_wire', { north: 'side', south: 'side' }, [[0.1875, 0, 0, 0.8125, 0.0625, 1]]]
    ]
    for (const [name, properties, outline] of cases) {
      const state = BlockState.fromName(name, properties)
      expect(state.getShapes()).toEqual([])
      expect(state.getOutlineShapes()).toEqual(outline)
    }
  })

  it('keeps full-block collision shapes unchanged as outline shapes and exposes differing partial shapes', () => {
    const stone = BlockState.fromName('stone')
    expect(stone.getShapes()).toEqual([[0, 0, 0, 1, 1, 1]])
    expect(stone.getOutlineShapes()).toEqual([[0, 0, 0, 1, 1, 1]])

    const slab = BlockState.fromName('oak_slab')
    expect(slab.getShapes()).toEqual([[0, 0, 0, 1, 0.5, 1]])
    expect(slab.getOutlineShapes()).toEqual([[0, 0, 0, 1, 0.5, 1]])

    // Fence collision extends 1.5 blocks above the floor; its outline shape is one block high.
    const fence = BlockState.fromName('oak_fence')
    expect(fence.getShapes()).toEqual([[0.375, 0, 0.375, 0.625, 1.5, 0.625]])
    expect(fence.getOutlineShapes()).toEqual([[0.375, 0, 0.375, 0.625, 1, 0.625]])
  })

  it('uses the default state when properties are omitted', () => {
    const slab = BlockState.fromName('oak_slab')
    expect(slab.getValue('type')).toBe('bottom')
    expect(slab.getValue('waterlogged')).toBe(false)
    expect(slab.isWaterlogged()).toBe(false)
    expect(slab.getShapes()).toEqual([[0, 0, 0, 1, 0.5, 1]])
  })

  it('caches one BlockState instance per stateId', () => {
    const a = BlockState.fromName('stone_slab', { type: 'top', waterlogged: true })
    const b = BlockState.fromStateId(a.stateId)
    expect(b).toBe(a)
    expect(BlockState.fromName('minecraft:stone_slab', { type: 'top', waterlogged: true })).toBe(a)
  })

  it('rejects invalid state ids, block names, properties and values', () => {
    expect(() => BlockState.fromStateId(-1)).toThrow()
    expect(() => BlockState.fromStateId(1.5)).toThrow()
    expect(() => BlockState.fromStateId(1_000_000)).toThrow()
    expect(() => BlockState.fromName('not_a_real_block')).toThrow()
    expect(() => BlockState.fromName('stone', { type: 'top' })).toThrow()
    expect(() => BlockState.fromName('stone_slab', { type: 'sideways' })).toThrow()
    expect(() => BlockState.fromName('stone_slab', { waterlogged: 'yes' })).toThrow()
  })

  it('reports air and fluid state', () => {
    expect(BlockState.fromName('air').isAir()).toBe(true)
    expect(BlockState.fromName('cave_air').isAir()).toBe(true)
    expect(BlockState.fromName('void_air').isAir()).toBe(true)
    expect(BlockState.fromName('stone').isAir()).toBe(false)
    expect(BlockState.fromName('short_grass').isAir()).toBe(false)

    const stone = BlockState.fromName('stone')
    expect(stone.isLiquid()).toBe(false)
    expect(stone.getFluidState().isEmpty()).toBe(true)
    expect(stone.getFluidState().isWater()).toBe(false)
    expect(stone.getFluidState().isLava()).toBe(false)

    const water = BlockState.fromName('water')
    expect(water.isLiquid()).toBe(true)
    expect(water.getFluidState().isEmpty()).toBe(false)
    expect(water.getFluidState().isWater()).toBe(true)
    expect(water.getFluidState().isLava()).toBe(false)

    const lava = BlockState.fromName('lava')
    expect(lava.isLiquid()).toBe(true)
    expect(lava.getFluidState().isWater()).toBe(false)
    expect(lava.getFluidState().isLava()).toBe(true)

    const waterloggedSlab = BlockState.fromName('quartz_slab', { type: 'top', waterlogged: true })
    expect(waterloggedSlab.isLiquid()).toBe(true)
    expect(waterloggedSlab.getFluidState().isWater()).toBe(true)

    for (const plant of ['seagrass', 'tall_seagrass', 'kelp', 'kelp_plant', 'bubble_column']) {
      expect(BlockState.fromName(plant).getFluidState().isWater()).toBe(true)
    }
    expect(BlockState.fromName('water_cauldron').getFluidState().isEmpty()).toBe(true)
  })

  it('exposes every Blocks.* name referenced by Baritone and shares BlockDef singletons', () => {
    const seenIds = new Set<number>()
    for (const field of BARITONE_BLOCK_FIELDS) {
      const def = (Blocks as Record<string, { readonly id: number; readonly name: string } | undefined>)[field]
      expect(def, `Blocks.${field} is missing`).toBeDefined()
      if (!def) continue
      expect(typeof def.id).toBe('number')
      expect(typeof def.name).toBe('string')
      expect(seenIds.has(def.id), `Blocks.${field} duplicates id ${def.id}`).toBe(false)
      seenIds.add(def.id)
      expect(blockByName(def.name)).toBe(def)
      expect(BlockState.fromName(def.name).getBlock()).toBe(def)
    }
    expect(BlockState.fromName('water').getBlock()).toBe(Blocks.WATER)
    expect(BlockState.fromName('stone').getBlock()).toBe(Blocks.STONE)
    expect(BlockState.fromName('stone_slab').getBlock()).toBe(Blocks.STONE_SLAB)
  })

  it('resolves registry names through blockByName', () => {
    expect(blockByName('stone')).toBe(Blocks.STONE)
    expect(blockByName('minecraft:stone')).toBe(Blocks.STONE)
    expect(blockByName('quartz_slab')).toBe(Blocks.QUARTZ_SLAB)
    expect(() => blockByName('not_a_real_block')).toThrow()
  })
})
