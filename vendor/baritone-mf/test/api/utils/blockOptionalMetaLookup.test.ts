import { describe, expect, it } from 'vitest'
import { BlockOptionalMeta } from '../../../src/api/utils/BlockOptionalMeta'
import { BlockOptionalMetaLookup } from '../../../src/api/utils/BlockOptionalMetaLookup'
import { BlockState } from '../../../src/utils/BlockState'
import { Blocks } from '../../../src/utils/Blocks'

describe('BlockOptionalMetaLookup', () => {
  it('matches block states from a selector and exposes the blocks', () => {
    const top = new BlockOptionalMeta('oak_slab[type=top]')
    const lookup = new BlockOptionalMetaLookup(top)
    const topState = BlockState.fromName('oak_slab', { type: 'top' })
    const bottomState = BlockState.fromName('oak_slab', { type: 'bottom' })

    expect(lookup.blocks()).toHaveLength(1)
    expect(lookup.blocks()[0]).toBe(top)
    expect(lookup.has(topState)).toBe(true)
    expect(lookup.has(bottomState)).toBe(false)
    // has(Block) matches by block type, independent of the selected states
    expect(lookup.has(BlockState.fromName('oak_slab').getBlock())).toBe(true)
    expect(lookup.has(Blocks.STONE)).toBe(false)
  })

  it('accepts a list of BlockOptionalMeta as well as varargs', () => {
    const boms = [new BlockOptionalMeta('stone'), new BlockOptionalMeta('dirt')]
    const fromList = new BlockOptionalMetaLookup(boms)
    const fromVarargs = new BlockOptionalMetaLookup(...boms)
    for (const lookup of [fromList, fromVarargs]) {
      expect(lookup.blocks()).toHaveLength(2)
      expect(lookup.has(BlockState.fromName('stone'))).toBe(true)
      expect(lookup.has(BlockState.fromName('dirt'))).toBe(true)
      expect(lookup.has(BlockState.fromName('gravel'))).toBe(false)
    }
  })

  it('preserves the selected states in both drop modes (upstream BlockOptionalMetaLookupTest)', () => {
    const sourceWater = new BlockOptionalMeta('water[level=0]')
    const source = BlockState.fromName('water', { level: 0 })
    const flowing = BlockState.fromName('water', { level: 1 })

    for (const silkTouch of [false, true]) {
      const lookup = new BlockOptionalMetaLookup([sourceWater], silkTouch)
      expect(lookup.has(source)).toBe(true)
      expect(lookup.has(flowing)).toBe(false)
      expect(lookup.blocks()[0]!.matches(flowing)).toBe(false)
    }
  })

  it('supports constructor variants for blocks and selector strings', () => {
    const byStrings = new BlockOptionalMetaLookup('stone', 'dirt')
    expect(byStrings.has(BlockState.fromName('stone'))).toBe(true)
    expect(byStrings.has(BlockState.fromName('dirt'))).toBe(true)

    const byBlocks = new BlockOptionalMetaLookup([Blocks.STONE, Blocks.DIRT])
    expect(byBlocks.has(BlockState.fromName('stone'))).toBe(true)
    expect(byBlocks.has(BlockState.fromName('dirt'))).toBe(true)
  })

  it('returns a copy from blocks() so mutating it does not change the lookup', () => {
    const stone = new BlockOptionalMeta('stone')
    const dirt = new BlockOptionalMeta('dirt')
    const lookup = new BlockOptionalMetaLookup(stone)
    const blocks = lookup.blocks()
    expect(blocks).toEqual([stone])

    blocks.push(dirt)
    blocks[0] = dirt
    expect(lookup.blocks()).toEqual([stone])
    expect(lookup.blocks()[0]).toBe(stone)
    expect(lookup.has(BlockState.fromName('stone'))).toBe(true)
    expect(lookup.has(BlockState.fromName('dirt'))).toBe(false)
  })

  it('formats toString like the upstream Arrays.toString list', () => {
    const lookup = new BlockOptionalMetaLookup(new BlockOptionalMeta('stone'))
    expect(lookup.toString()).toBe(
      'BlockOptionalMetaLookup{[BlockOptionalMeta{block=Block{minecraft:stone},properties={}}]}'
    )
  })
})
