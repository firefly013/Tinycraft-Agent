import { describe, expect, it } from 'vitest'
import { BlockState } from '../../src/utils/BlockState'
import {
  avoidWalkingInto,
  canWalkOn,
  canWalkThrough,
  fullyPassable,
  getPathingBlockType,
  isAir,
  isBlockNormalCube,
  isLava,
  isWater,
  isWaterloggedSolidTop,
  possiblyFlowing
} from '../../src/utils/BlockSemantics'
import { PathingBlockType } from '../../src/pathing/PathingBlockType'

const state = (name: string, props?: Record<string, string | number | boolean>) => BlockState.fromName(name, props)
const slab = (type: 'top' | 'bottom' | 'double', waterlogged: boolean) =>
  state('quartz_slab', { type, waterlogged })

describe('PathingBlockType', () => {
  it('uses the upstream 2-bit enum values', () => {
    expect(PathingBlockType.AIR).toBe(0b00)
    expect(PathingBlockType.WATER).toBe(0b01)
    expect(PathingBlockType.AVOID).toBe(0b10)
    expect(PathingBlockType.SOLID).toBe(0b11)
  })

  it('converts to and from the high/low bits stored in CachedChunk', () => {
    expect(PathingBlockType.getBits(PathingBlockType.AIR)).toEqual([false, false])
    expect(PathingBlockType.getBits(PathingBlockType.WATER)).toEqual([false, true])
    expect(PathingBlockType.getBits(PathingBlockType.AVOID)).toEqual([true, false])
    expect(PathingBlockType.getBits(PathingBlockType.SOLID)).toEqual([true, true])
    for (const type of [PathingBlockType.AIR, PathingBlockType.WATER, PathingBlockType.AVOID, PathingBlockType.SOLID]) {
      const [b1, b2] = PathingBlockType.getBits(type)
      expect(PathingBlockType.fromBits(b1, b2)).toBe(type)
    }
  })
})

describe('MovementHelper predicates (minimal single-state set)', () => {
  it('classifies water and lava fluids', () => {
    expect(isWater(state('water'))).toBe(true)
    expect(isWater(state('water', { level: 7 }))).toBe(true)
    expect(isWater(state('lava'))).toBe(false)
    expect(isWater(state('stone'))).toBe(false)
    expect(isWater(slab('top', true))).toBe(true)
    expect(isWater(state('seagrass'))).toBe(true)
    expect(isWater(state('bubble_column'))).toBe(true)
    expect(isWater(state('water_cauldron'))).toBe(false)

    expect(isLava(state('lava'))).toBe(true)
    expect(isLava(state('water'))).toBe(false)
    expect(isLava(state('stone'))).toBe(false)
  })

  it('classifies air blocks', () => {
    expect(isAir(state('air'))).toBe(true)
    expect(isAir(state('cave_air'))).toBe(true)
    expect(isAir(state('void_air'))).toBe(true)
    expect(isAir(state('short_grass'))).toBe(false)
    expect(isAir(state('stone'))).toBe(false)
  })

  it('detects possibly flowing water and lava', () => {
    expect(possiblyFlowing(state('water'))).toBe(false)
    expect(possiblyFlowing(state('water', { level: 1 }))).toBe(true)
    expect(possiblyFlowing(state('water', { level: 7 }))).toBe(true)
    // Levels 8-15 are the falling fluid state (amount 8), not flowing.
    expect(possiblyFlowing(state('water', { level: 8 }))).toBe(false)
    expect(possiblyFlowing(state('water', { level: 15 }))).toBe(false)
    expect(possiblyFlowing(state('lava'))).toBe(false)
    expect(possiblyFlowing(state('lava', { level: 3 }))).toBe(true)
    expect(possiblyFlowing(state('lava', { level: 8 }))).toBe(false)
    expect(possiblyFlowing(slab('top', true))).toBe(false)
    expect(possiblyFlowing(state('seagrass'))).toBe(false)
    expect(possiblyFlowing(state('stone'))).toBe(false)
  })

  it('port of WaterloggedSolidTopTest.waterloggedTopSlabIsSolidTop', () => {
    expect(isWater(slab('top', true))).toBe(true)
    expect(isWaterloggedSolidTop(slab('top', true))).toBe(true)
  })

  it('port of WaterloggedSolidTopTest.otherBlocksAreNot', () => {
    expect(isWaterloggedSolidTop(slab('top', false))).toBe(false)
    expect(isWaterloggedSolidTop(slab('bottom', true))).toBe(false)
    expect(isWaterloggedSolidTop(state('water'))).toBe(false)
    expect(isWaterloggedSolidTop(state('stone'))).toBe(false)
    expect(isWaterloggedSolidTop(slab('double', true))).toBe(true)
    // Support shape differs from collision shape: LeavesBlock returns empty,
    // ScaffoldingBlock's empty-context collision shape is empty.
    expect(isWaterloggedSolidTop(state('oak_leaves', { waterlogged: true }))).toBe(false)
    expect(isWaterloggedSolidTop(state('scaffolding', { waterlogged: true }))).toBe(false)
  })

  it('detects full collision cubes (with MovementHelper exclusions)', () => {
    expect(isBlockNormalCube(state('stone'))).toBe(true)
    expect(isBlockNormalCube(state('glass'))).toBe(true)
    expect(isBlockNormalCube(state('oak_leaves'))).toBe(true)
    expect(isBlockNormalCube(state('air'))).toBe(false)
    expect(isBlockNormalCube(state('water'))).toBe(false)
    expect(isBlockNormalCube(state('oak_slab'))).toBe(false)
    expect(isBlockNormalCube(slab('top', false))).toBe(false)
    expect(isBlockNormalCube(slab('double', false))).toBe(true)
    expect(isBlockNormalCube(state('oak_stairs'))).toBe(false)
    expect(isBlockNormalCube(state('oak_fence'))).toBe(false)
    expect(isBlockNormalCube(state('glass_pane'))).toBe(false)
    expect(isBlockNormalCube(state('honey_block'))).toBe(false)
    expect(isBlockNormalCube(state('shulker_box'))).toBe(false)
    expect(isBlockNormalCube(state('scaffolding'))).toBe(false)
    expect(isBlockNormalCube(state('bamboo'))).toBe(false)
    expect(isBlockNormalCube(state('pointed_dripstone'))).toBe(false)
    expect(isBlockNormalCube(state('amethyst_cluster'))).toBe(false)
  })

  it('detects blocks to avoid walking into', () => {
    for (const name of [
      'water', 'lava', 'magma_block', 'cactus', 'sweet_berry_bush', 'wither_rose',
      'fire', 'soul_fire', 'end_portal', 'cobweb', 'bubble_column'
    ]) {
      expect(avoidWalkingInto(state(name)), name).toBe(true)
    }
    for (const name of ['air', 'stone', 'poppy', 'tall_grass', 'oak_slab']) {
      expect(avoidWalkingInto(state(name)), name).toBe(false)
    }
    expect(avoidWalkingInto(state('magma_block'), false)).toBe(true)
    expect(avoidWalkingInto(state('magma_block'), true)).toBe(false)
  })

  it('classifies ChunkPacker pathing block types', () => {
    expect(getPathingBlockType(state('stone'))).toBe(PathingBlockType.SOLID)
    expect(getPathingBlockType(state('dirt'))).toBe(PathingBlockType.SOLID)
    expect(getPathingBlockType(state('air'))).toBe(PathingBlockType.AIR)
    expect(getPathingBlockType(state('cave_air'))).toBe(PathingBlockType.AIR)
    expect(getPathingBlockType(state('water'))).toBe(PathingBlockType.WATER)
    expect(getPathingBlockType(state('water', { level: 1 }))).toBe(PathingBlockType.AVOID)
    expect(getPathingBlockType(state('water', { level: 8 }))).toBe(PathingBlockType.WATER)
    expect(getPathingBlockType(state('water', { level: 15 }))).toBe(PathingBlockType.WATER)
    expect(getPathingBlockType(state('lava'))).toBe(PathingBlockType.AVOID)
    expect(getPathingBlockType(state('fire'))).toBe(PathingBlockType.AVOID)
    expect(getPathingBlockType(state('seagrass'))).toBe(PathingBlockType.WATER)
    expect(getPathingBlockType(state('kelp'))).toBe(PathingBlockType.WATER)
    expect(getPathingBlockType(state('tall_seagrass'))).toBe(PathingBlockType.WATER)
    expect(getPathingBlockType(slab('top', true))).toBe(PathingBlockType.WATER)
    expect(getPathingBlockType(slab('bottom', false))).toBe(PathingBlockType.AVOID)
    expect(getPathingBlockType(slab('top', false))).toBe(PathingBlockType.SOLID)
    expect(getPathingBlockType(state('tall_grass'))).toBe(PathingBlockType.AIR)
    expect(getPathingBlockType(state('short_grass'))).toBe(PathingBlockType.AIR)
    expect(getPathingBlockType(state('dandelion'))).toBe(PathingBlockType.AIR)
    expect(getPathingBlockType(state('sunflower'))).toBe(PathingBlockType.AIR)
    expect(getPathingBlockType(state('small_dripleaf'))).toBe(PathingBlockType.AIR)
    expect(getPathingBlockType(state('pitcher_crop'))).toBe(PathingBlockType.AIR)
    expect(getPathingBlockType(state('wither_rose'))).toBe(PathingBlockType.AVOID)
  })

  it('decides fullyPassable from the block-state part of MovementHelper', () => {
    expect(fullyPassable(state('air'))).toBe(true)
    expect(fullyPassable(state('short_grass'))).toBe(true)
    expect(fullyPassable(state('poppy'))).toBe(true)
    expect(fullyPassable(state('torch'))).toBe(true)
    expect(fullyPassable(state('powder_snow'))).toBe(true)

    for (const name of [
      'stone', 'glass', 'water', 'lava', 'fire', 'vine', 'ladder', 'tripwire', 'cobweb',
      'oak_slab', 'oak_door', 'oak_fence_gate', 'oak_trapdoor', 'snow', 'honey_block',
      'sweet_berry_bush', 'wither_rose', 'big_dripleaf', 'amethyst_cluster', 'shulker_box',
      'end_portal', 'skeleton_skull', 'azalea', 'cocoa', 'cauldron', 'water_cauldron'
    ]) {
      expect(fullyPassable(state(name)), name).toBe(false)
    }
  })

  it('decides canWalkOn for state-local cases', () => {
    for (const name of [
      'stone', 'glass', 'white_stained_glass', 'oak_stairs', 'oak_slab',
      'farmland', 'dirt_path', 'soul_sand', 'chest', 'trapped_chest', 'ender_chest',
      'ladder', 'azalea', 'oak_leaves'
    ]) {
      expect(canWalkOn(state(name)), name).toBe(true)
    }
    expect(canWalkOn(slab('top', true))).toBe(true)
    expect(canWalkOn(slab('bottom', true))).toBe(true)
    for (const name of ['air', 'water', 'lava', 'magma_block', 'bubble_column', 'honey_block', 'glass_pane']) {
      expect(canWalkOn(state(name)), name).toBe(false)
    }
  })

  it('decides canWalkThrough for state-local cases', () => {
    for (const name of ['air', 'short_grass', 'poppy', 'water', 'oak_door', 'copper_door', 'oak_fence_gate', 'ladder', 'vine']) {
      expect(canWalkThrough(state(name)), name).toBe(true)
    }
    expect(canWalkThrough(state('water', { level: 8 }))).toBe(true)
    expect(canWalkThrough(state('water', { level: 1 }))).toBe(false)
    for (const name of [
      'stone', 'glass', 'lava', 'fire', 'cobweb', 'tripwire', 'oak_slab', 'iron_door',
      'oak_trapdoor', 'shulker_box', 'powder_snow', 'azalea', 'big_dripleaf',
      'sweet_berry_bush', 'cactus', 'chest', 'honey_block', 'oak_leaves',
      'cauldron', 'water_cauldron'
    ]) {
      expect(canWalkThrough(state(name)), name).toBe(false)
    }
  })
})
