import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DefaultSchematicFormats } from '../../src/api/schematic/format/DefaultSchematicFormats'
import { SchematicSystem } from '../../src/api/schematic/SchematicSystem'
import { BlockState } from '../../src/utils/BlockState'
import { LitematicaSchematic } from '../../src/schematic/format/defaults/LitematicaSchematic'
import {
  compressedNbt,
  encodeVarInt,
  encodeVarInts,
  litematicaRoot,
  mceditRoot,
  spongeRoot,
  type LitematicaPaletteEntry
} from './nbtFixtures'

function propsOf (state: BlockState): Readonly<Record<string, string | number | boolean>> {
  return state.getProperties()
}

const expectedNames = [
  'stone', 'dirt', 'glass', 'bedrock', 'sand', 'obsidian', 'gold_block',
  'iron_block', 'diamond_block', 'cobblestone', 'mossy_cobblestone', 'coal_ore'
]

describe('MCEditSchematic', () => {
  it('parses Alpha schematics with YZX block order and ItemIdFix names', () => {
    const width = 2
    const height = 3
    const length = 2
    const ids = [1, 3, 20, 7, 12, 49, 41, 42, 57, 4, 48, 16]
    const blocks = new Array<number>(width * height * length)
    let k = 0
    for (let y = 0; y < height; y++) {
      for (let z = 0; z < length; z++) {
        for (let x = 0; x < width; x++) {
          blocks[(y * length + z) * width + x] = ids[k++]!
        }
      }
    }
    const schematic = DefaultSchematicFormats.MCEDIT.parse(compressedNbt(mceditRoot({
      width, height, length, blocks
    })))

    expect(schematic.widthX()).toBe(2)
    expect(schematic.heightY()).toBe(3)
    expect(schematic.lengthZ()).toBe(2)
    let i = 0
    for (let y = 0; y < height; y++) {
      for (let z = 0; z < length; z++) {
        for (let x = 0; x < width; x++) {
          expect(schematic.getDirect(x, y, z).getName()).toBe(expectedNames[i]!)
          i++
        }
      }
    }
  })

  it('decodes AddBlocks nibbles and resolves unknown legacy ids to air', () => {
    // 296 = 0x128 -> wheat; high nibble is used for even block indices, low nibble for odd.
    const withHighNibble = DefaultSchematicFormats.MCEDIT.parse(compressedNbt(mceditRoot({
      width: 2,
      height: 1,
      length: 1,
      blocks: [40, 40],
      addBlocks: [0x10]
    })))
    // block 0: 40 | (1 << 8) = 296 -> wheat; block 1: 40 | 0 = 40 -> red_mushroom
    expect(withHighNibble.getDirect(0, 0, 0).getName()).toBe('wheat')
    expect(withHighNibble.getDirect(1, 0, 0).getName()).toBe('red_mushroom')

    // addBlocks only has one byte (two nibbles), so blocks beyond index 1 throw
    expect(() => DefaultSchematicFormats.MCEDIT.parse(compressedNbt(mceditRoot({
      width: 4,
      height: 1,
      length: 1,
      blocks: [40, 40, 5, 0],
      addBlocks: [0x10]
    })))).toThrow(/AddBlocks/)

    const unknown = DefaultSchematicFormats.MCEDIT.parse(compressedNbt(mceditRoot({
      width: 4,
      height: 1,
      length: 1,
      blocks: [5, 0, 255, 42]
    })))
    expect(unknown.getDirect(0, 0, 0).getName()).toBe('air') // minecraft:planks is not a 1.21.4 block
    expect(unknown.getDirect(1, 0, 0).getName()).toBe('air')
    expect(unknown.getDirect(2, 0, 0).getName()).toBe('air')
    expect(unknown.getDirect(3, 0, 0).getName()).toBe('iron_block')
  })

  it('rejects non-Alpha materials', () => {
    expect(() => DefaultSchematicFormats.MCEDIT.parse(compressedNbt(mceditRoot({
      width: 1,
      height: 1,
      length: 1,
      blocks: [1],
      materials: 'Beta'
    })))).toThrow('bad schematic Beta')
  })
})

describe('SpongeSchematic', () => {
  it('parses v2 palettes, ignores unknown properties, and maps YZX order', () => {
    const stairs = BlockState.fromName('oak_stairs', {
      facing: 'east', half: 'top', shape: 'outer_left', waterlogged: true
    })
    const slab = BlockState.fromName('stone_slab', { type: 'top' })
    const stone = BlockState.fromName('stone')
    const air = BlockState.fromName('air')
    const schematic = DefaultSchematicFormats.SPONGE.parse(compressedNbt(spongeRoot({
      version: 2,
      width: 2,
      height: 2,
      length: 1,
      palette: {
        'minecraft:stone': 0,
        'minecraft:oak_stairs[half=top,not_a_prop=1,facing=east,shape=outer_left,waterlogged=true]': 1,
        'minecraft:stone_slab[type=top]': 2,
        'minecraft:no_such_block': 3,
        'modded:stone': 4
      },
      blockData: encodeVarInts([0, 1, 2, 3])
    })))
    expect(schematic.widthX()).toBe(2)
    expect(schematic.heightY()).toBe(2)
    expect(schematic.lengthZ()).toBe(1)
    expect(schematic.getDirect(0, 0, 0)).toBe(stone)
    expect(schematic.getDirect(1, 0, 0)).toBe(stairs)
    expect(propsOf(schematic.getDirect(1, 0, 0))).toEqual(propsOf(stairs))
    expect(schematic.getDirect(0, 1, 0)).toBe(slab)
    // palette entry 3 (unknown name) resolves to air
    expect(schematic.getDirect(1, 1, 0)).toBe(air)

    const modded = DefaultSchematicFormats.SPONGE.parse(compressedNbt(spongeRoot({
      version: 2,
      width: 1,
      height: 1,
      length: 1,
      palette: { 'modded:stone': 4 },
      blockData: encodeVarInts([4])
    })))
    expect(modded.getDirect(0, 0, 0)).toBe(air)
  })

  it('decodes multi-byte varint palette indices and accepts v1', () => {
    const wire = encodeVarInt(300)
    expect(wire.length).toBeGreaterThan(1)
    const schematic = DefaultSchematicFormats.SPONGE.parse(compressedNbt(spongeRoot({
      version: 1,
      width: 2,
      height: 1,
      length: 1,
      palette: { 'minecraft:stone': 300, 'minecraft:dirt': 2 },
      blockData: encodeVarInts([300, 2])
    })))
    expect(schematic.getDirect(0, 0, 0)).toBe(BlockState.fromName('stone'))
    expect(schematic.getDirect(1, 0, 0)).toBe(BlockState.fromName('dirt'))
  })

  it('rejects versions other than 1 and 2', () => {
    const root = spongeRoot({
      version: 3, width: 1, height: 1, length: 1, palette: { 'minecraft:stone': 0 }, blockData: [0]
    })
    expect(() => DefaultSchematicFormats.SPONGE.parse(compressedNbt(root))).toThrow(
      'Unsupported Version of a Sponge Schematic'
    )
  })

  it('reports malformed palettes and bad data', () => {
    expect(() => DefaultSchematicFormats.SPONGE.parse(compressedNbt(spongeRoot({
      width: 1, height: 1, length: 1, palette: { 'not a block': 0 }, blockData: [0]
    })))).toThrow('Unable to parse palette tag')

    expect(() => DefaultSchematicFormats.SPONGE.parse(compressedNbt(spongeRoot({
      width: 1, height: 1, length: 1, palette: { 'minecraft:oak_stairs[facing=sideways]': 0 }, blockData: [0]
    })))).toThrow('Invalid value for property')

    expect(() => DefaultSchematicFormats.SPONGE.parse(compressedNbt(spongeRoot({
      width: 1, height: 1, length: 1, palette: { 'minecraft:stone': 0 }, blockData: [7]
    })))).toThrow('Invalid Palette Index 0')

    expect(() => DefaultSchematicFormats.SPONGE.parse(compressedNbt(spongeRoot({
      width: 2, height: 1, length: 1, palette: { 'minecraft:stone': 0 }, blockData: [0]
    })))).toThrow('No remaining bytes in BlockData for complete schematic')
  })
})

describe('LitematicaSchematic', () => {
  it('parses a version 7 region with palette properties and YZX order', () => {
    const stairs = BlockState.fromName('oak_stairs', {
      facing: 'north', half: 'bottom', shape: 'straight', waterlogged: false
    })
    const stone = BlockState.fromName('stone')
    const air = BlockState.fromName('air')
    const schematic = DefaultSchematicFormats.LITEMATICA.parse(compressedNbt(litematicaRoot({
      version: 7,
      regions: {
        main: {
          position: { x: 0, y: 0, z: 0 },
          size: { x: 2, y: 2, z: 1 },
          palette: [
            { name: 'minecraft:stone' },
            {
              name: 'minecraft:oak_stairs',
              properties: { facing: 'north', half: 'bottom', shape: 'straight', waterlogged: 'false', unknown: 'x' }
            },
            { name: 'minecraft:no_such_block' }
          ],
          indices: [0, 1, 2, 0]
        }
      }
    })))
    expect(schematic.widthX()).toBe(2)
    expect(schematic.heightY()).toBe(2)
    expect(schematic.lengthZ()).toBe(1)
    expect(schematic.getDirect(0, 0, 0)).toBe(stone)
    expect(schematic.getDirect(1, 0, 0)).toBe(stairs)
    expect(propsOf(schematic.getDirect(1, 0, 0))).toEqual(propsOf(stairs))
    expect(schematic.getDirect(0, 1, 0)).toBe(air)
    expect(schematic.getDirect(1, 1, 0)).toBe(stone)
    expect(schematic.getColumn(1, 0)).toEqual([stairs, stone])
    expect(schematic.inSchematic(1, 1, 0, null)).toBe(true)
    expect(schematic.inSchematic(2, 0, 0, null)).toBe(false)
    expect(schematic.desiredState(0, 0, 0, null, [])).toBe(stone)
  })

  it('decodes multi-bit entries crossing 64-bit long boundaries', () => {
    const schema = { x: 4, y: 8, z: 1 }
    const palette: LitematicaPaletteEntry[] = [
      { name: 'minecraft:stone' },
      { name: 'minecraft:dirt' },
      { name: 'minecraft:glass' },
      { name: 'minecraft:oak_log', properties: { axis: 'x' } },
      { name: 'minecraft:oak_fence', properties: { north: 'true' } }
    ]
    const states = palette.map(entry => BlockState.fromName(
      entry.name.replace('minecraft:', ''),
      entry.properties
        ? Object.fromEntries(Object.entries(entry.properties).map(([k, v]) =>
          [k, v === 'true' ? true : v === 'false' ? false : v]))
        : undefined
    ))
    const indices = Array.from({ length: schema.x * schema.y * schema.z }, (_, i) => i % palette.length)
    const schematic = DefaultSchematicFormats.LITEMATICA.parse(compressedNbt(litematicaRoot({
      version: 7,
      regions: {
        crossing: { position: { x: 0, y: 0, z: 0 }, size: schema, palette, indices }
      }
    })))
    for (let y = 0; y < schema.y; y++) {
      for (let z = 0; z < schema.z; z++) {
        for (let x = 0; x < schema.x; x++) {
          const index = (y * schema.z + z) * schema.x + x
          expect(schematic.getDirect(x, y, z)).toBe(states[indices[index]!])
        }
      }
    }
  })

  it('combines multiple subregions including negative sizes', () => {
    const stone = BlockState.fromName('stone')
    const dirt = BlockState.fromName('dirt')
    const glass = BlockState.fromName('glass')
    const schematic = LitematicaSchematic.parse(compressedNbt(litematicaRoot({
      version: 7,
      regions: {
        // Position(2,0,0) Size(-3,1,1): minimum corner x=0, spans x=0..2
        negative: {
          position: { x: 2, y: 0, z: 0 },
          size: { x: -3, y: 1, z: 1 },
          palette: [{ name: 'minecraft:stone' }, { name: 'minecraft:dirt' }],
          indices: [0, 1, 0]
        },
        offset: {
          position: { x: 5, y: 1, z: 2 },
          size: { x: 1, y: 2, z: 1 },
          palette: [{ name: 'minecraft:glass' }],
          indices: [0, 0]
        }
      }
    })))
    expect(schematic.widthX()).toBe(6)
    expect(schematic.heightY()).toBe(3)
    expect(schematic.lengthZ()).toBe(3)
    expect(schematic.getDirect(0, 0, 0)).toBe(stone)
    expect(schematic.getDirect(1, 0, 0)).toBe(dirt)
    expect(schematic.getDirect(2, 0, 0)).toBe(stone)
    expect(schematic.getDirect(5, 1, 2)).toBe(glass)
    expect(schematic.getDirect(5, 2, 2)).toBe(glass)
    expect(schematic.inSchematic(4, 0, 0, null)).toBe(false)
    expect(() => schematic.desiredState(4, 0, 0, null, [])).toThrow("couldn't find schematic for this position")
  })

  it('rejects invalid property values and unsupported versions', () => {
    expect(() => DefaultSchematicFormats.LITEMATICA.parse(compressedNbt(litematicaRoot({
      version: 7,
      regions: {
        bad: {
          position: { x: 0, y: 0, z: 0 },
          size: { x: 1, y: 1, z: 1 },
          palette: [{ name: 'minecraft:oak_stairs', properties: { facing: 'sideways' } }],
          indices: [0]
        }
      }
    })))).toThrow('Invalid value for property')

    for (const version of [4, 5, 6]) {
      expect(() => DefaultSchematicFormats.LITEMATICA.parse(compressedNbt(litematicaRoot({
        version, regions: {}
      })))).toThrow('This litematic Version is too old.')
    }
    expect(() => DefaultSchematicFormats.LITEMATICA.parse(compressedNbt(litematicaRoot({
      version: 8, regions: {}
    })))).toThrow('Unsuported Version of a Litematica Schematic')
  })
})

describe('SchematicSystem and DefaultSchematicFormats', () => {
  it('detects formats by extension case-insensitively', () => {
    expect(SchematicSystem.INSTANCE.getByFile('build.schematic')).toBe(DefaultSchematicFormats.MCEDIT)
    expect(SchematicSystem.INSTANCE.getByFile('/tmp/dir.schem/file.SCHEM')).toBe(DefaultSchematicFormats.SPONGE)
    expect(SchematicSystem.INSTANCE.getByFile('a.b.litematic')).toBe(DefaultSchematicFormats.LITEMATICA)
    expect(SchematicSystem.INSTANCE.getByFile('no-extension')).toBeNull()
    expect(SchematicSystem.INSTANCE.getByFile('file.txt')).toBeNull()
    expect(DefaultSchematicFormats.forFile('x.schem')).toBe(DefaultSchematicFormats.SPONGE)
    expect(DefaultSchematicFormats.forFile('x.txt')).toBeNull()
    expect(DefaultSchematicFormats.values()).toEqual([
      DefaultSchematicFormats.MCEDIT,
      DefaultSchematicFormats.SPONGE,
      DefaultSchematicFormats.LITEMATICA
    ])
    expect(DefaultSchematicFormats.MCEDIT.getFileExtensions()).toEqual(['schematic'])
    expect(DefaultSchematicFormats.SPONGE.getFileExtensions()).toEqual(['schem'])
    expect(DefaultSchematicFormats.LITEMATICA.getFileExtensions()).toEqual(['litematic'])
    expect(SchematicSystem.INSTANCE.getFileExtensions()).toEqual(['litematic', 'schem', 'schematic'])
    for (const format of DefaultSchematicFormats.values()) {
      expect(SchematicSystem.INSTANCE.getRegistry().registered(format)).toBe(true)
    }
  })

  it('parses files from disk with parseFile', () => {
    const dir = mkdtempSync(join(tmpdir(), 'baritone-schem-'))
    try {
      const mceditFile = join(dir, 'sample.schematic')
      writeFileSync(mceditFile, compressedNbt(mceditRoot({
        width: 1, height: 1, length: 1, blocks: [1]
      })))
      const parsed = SchematicSystem.INSTANCE.getByFile(mceditFile)!.parseFile(mceditFile)
      expect(parsed.getDirect(0, 0, 0)).toBe(BlockState.fromName('stone'))

      const spongeFile = join(dir, 'sample.schem')
      writeFileSync(spongeFile, compressedNbt(spongeRoot({
        width: 1, height: 1, length: 1, palette: { 'minecraft:dirt': 0 }, blockData: [0]
      })))
      const parsedSponge = DefaultSchematicFormats.SPONGE.parseFile(spongeFile)
      expect(parsedSponge.getDirect(0, 0, 0)).toBe(BlockState.fromName('dirt'))

      const litematicFile = join(dir, 'sample.litematic')
      writeFileSync(litematicFile, compressedNbt(litematicaRoot({
        version: 7,
        regions: {
          main: {
            position: { x: 0, y: 0, z: 0 },
            size: { x: 1, y: 1, z: 1 },
            palette: [{ name: 'minecraft:stone' }],
            indices: [0]
          }
        }
      })))
      const parsedLitematic = DefaultSchematicFormats.LITEMATICA.parseFile(litematicFile)
      expect(parsedLitematic.getDirect(0, 0, 0)).toBe(BlockState.fromName('stone'))
      expect(LitematicaSchematic.parseFile(litematicFile).getDirect(0, 0, 0)).toBe(BlockState.fromName('stone'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
