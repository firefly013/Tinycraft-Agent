import { describe, expect, it } from 'vitest'
import { BlockOptionalMeta } from '../../src/api/utils/BlockOptionalMeta'
import { BlockOptionalMetaLookup } from '../../src/api/utils/BlockOptionalMetaLookup'
import { BooleanBinaryOperators } from '../../src/api/utils/BooleanBinaryOperators'
import { BlockState, Blocks } from '../../src/utils/BlockState'
import { VarInt } from '../../src/utils/type/VarInt'

describe('BooleanBinaryOperators', () => {
  it('implements OR, AND and XOR', () => {
    for (const a of [false, true]) {
      for (const b of [false, true]) {
        expect(BooleanBinaryOperators.OR(a, b)).toBe(a || b)
        expect(BooleanBinaryOperators.AND(a, b)).toBe(a && b)
        expect(BooleanBinaryOperators.XOR(a, b)).toBe(a !== b)
      }
    }
  })
})

describe('VarInt', () => {
  it('decodes single and multi-byte values and reports canonical size', () => {
    expect(VarInt.read([0]).getValue()).toBe(0)
    expect(VarInt.read([0]).getSize()).toBe(1)
    expect(VarInt.read([127]).getValue()).toBe(127)
    expect(VarInt.read([0x80, 0x01]).getValue()).toBe(128)
    expect(VarInt.read([0xAC, 0x02]).getValue()).toBe(300)
    expect(VarInt.read([0xAC, 0x02]).getSize()).toBe(2)
    expect(VarInt.read([0xFF, 0xFF, 0xFF, 0xFF, 0x0F]).getValue()).toBe(-1)
    expect(VarInt.read([0, 0xAC, 0x02], 1).getValue()).toBe(300)
    expect(new VarInt(300).serialize()).toEqual([0xAC, 0x02])
  })

  it('rejects overlong and truncated VarInts', () => {
    expect(() => VarInt.read([0x80, 0x80, 0x80, 0x80, 0x80, 0x00])).toThrow('VarInt size cannot exceed 5 bytes')
    expect(() => VarInt.read([0x80])).toThrow('past end of input')
  })
})

describe('BlockOptionalMetaLookup', () => {
  const stairsEast = BlockState.fromName('oak_stairs', {
    facing: 'east', half: 'bottom', shape: 'straight', waterlogged: false
  })
  const stairsWest = BlockState.fromName('oak_stairs', {
    facing: 'west', half: 'bottom', shape: 'straight', waterlogged: false
  })

  it('matches blocks and specific block states from selector strings', () => {
    const lookup = new BlockOptionalMetaLookup('stone', 'oak_stairs[facing=east]')
    expect(lookup.has(Blocks.STONE)).toBe(true)
    expect(lookup.has(Blocks.DIRT)).toBe(false)
    expect(lookup.has(BlockState.fromName('stone'))).toBe(true)
    expect(lookup.has(BlockState.fromName('stone_slab'))).toBe(false)
    expect(lookup.has(stairsEast)).toBe(true)
    expect(lookup.has(stairsWest)).toBe(false)
    expect(lookup.blocks().map(bom => bom.getBlock())).toEqual([
      Blocks.STONE, BlockState.fromName('oak_stairs').getBlock()
    ])
    expect(lookup.toString()).toContain('BlockOptionalMetaLookup{[')
    expect(lookup.toString()).toContain('minecraft:stone')
    expect(lookup.toString()).toContain('minecraft:oak_stairs')
  })

  it('accepts lists of BlockOptionalMeta, block definitions, and variadic instances', () => {
    const fromBoms = new BlockOptionalMetaLookup([
      new BlockOptionalMeta('dirt'),
      new BlockOptionalMeta(Blocks.GLASS)
    ])
    expect(fromBoms.has(BlockState.fromName('dirt'))).toBe(true)
    expect(fromBoms.has(BlockState.fromName('glass'))).toBe(true)
    expect(fromBoms.has(BlockState.fromName('stone'))).toBe(false)

    const fromBlocks = new BlockOptionalMetaLookup([Blocks.GRASS_BLOCK, Blocks.SAND])
    expect(fromBlocks.has(Blocks.GRASS_BLOCK)).toBe(true)
    expect(fromBlocks.has(BlockState.fromName('sand'))).toBe(true)
    expect(fromBlocks.has(Blocks.DIRT)).toBe(false)

    const variadic = new BlockOptionalMetaLookup(
      new BlockOptionalMeta('cobblestone'),
      new BlockOptionalMeta('obsidian')
    )
    expect(variadic.has(BlockState.fromName('cobblestone'))).toBe(true)
    expect(variadic.has(BlockState.fromName('obsidian'))).toBe(true)

    const empty = new BlockOptionalMetaLookup()
    expect(empty.has(Blocks.STONE)).toBe(false)
    expect(empty.blocks()).toEqual([])
    // mixing a list with variadic entries is not an upstream constructor combination
    expect(() => new (BlockOptionalMetaLookup as unknown as new (...a: unknown[]) => BlockOptionalMetaLookup)([Blocks.STONE], Blocks.DIRT)).toThrow(/single list/)
  })
})
