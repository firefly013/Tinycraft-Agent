// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/ChunkPacker.java
import { describe, expect, it } from 'vitest'
import { Settings } from '../../src/api/Settings'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { BlockState } from '../../src/utils/BlockState'
import { Blocks } from '../../src/utils/Blocks'
import type { ChunkSnapshot, LoadedChunkSource } from '../../src/utils/WorldView'
import { PathingBlockType } from '../../src/pathing/PathingBlockType'
import { CachedChunk } from '../../src/cache/CachedChunk'
import { ChunkPacker } from '../../src/cache/ChunkPacker'
import {
  END,
  NETHER,
  OVERWORLD,
  worldHeight,
  type DimensionInfo
} from '../../src/cache/DimensionInfo'

const AIR = BlockState.fromName('air')

function state (name: string, props?: Record<string, string | number | boolean>): BlockState {
  return BlockState.fromName(name, props)
}

function snapshotOf (dimension: DimensionInfo, chunkX = 0, chunkZ = 0): ChunkSnapshot {
  const height = worldHeight(dimension)
  return {
    chunkX,
    chunkZ,
    minY: dimension.minY,
    height,
    states: new Uint16Array(height * 256).fill(AIR.stateId)
  }
}

/** x,z are local [0,15], y is the world y coordinate. */
function setBlock (snapshot: ChunkSnapshot, x: number, y: number, z: number, block: BlockState): void {
  const relY = y - snapshot.minY
  snapshot.states[(relY * 256) + (z * 16) + x] = block.stateId
}

function typeAt (chunk: CachedChunk, x: number, relY: number, z: number): PathingBlockType {
  const bytes = chunk.toByteArray()
  const i = CachedChunk.getPositionIndex(x, relY, z)
  const bit = (idx: number): boolean => {
    if (idx >= bytes.length * 8) return false
    return ((bytes[idx >> 3]! >> (idx & 7)) & 1) !== 0
  }
  return PathingBlockType.fromBits(bit(i), bit(i + 1))
}

describe('ChunkPacker', () => {
  it('uses the upstream 2-bit position index layout', () => {
    expect(CachedChunk.getPositionIndex(0, 0, 0)).toBe(0)
    expect(CachedChunk.getPositionIndex(1, 0, 0)).toBe(2)
    expect(CachedChunk.getPositionIndex(0, 0, 1)).toBe(32)
    expect(CachedChunk.getPositionIndex(0, 1, 0)).toBe(512)
    expect(CachedChunk.getPositionIndex(15, 383, 15)).toBe((15 << 1) | (15 << 5) | (383 << 9))
  })

  it('classifies blocks into the 2-bit pathing types', () => {
    const snapshot = snapshotOf(OVERWORLD)
    const y = 64
    const cases: Array<[number, number, string, Record<string, string | number | boolean> | undefined, PathingBlockType]> = [
      [0, 0, 'stone', undefined, PathingBlockType.SOLID],
      [1, 0, 'air', undefined, PathingBlockType.AIR],
      [2, 0, 'cave_air', undefined, PathingBlockType.AIR],
      [3, 0, 'short_grass', undefined, PathingBlockType.AIR],
      [4, 0, 'dandelion', undefined, PathingBlockType.AIR],
      [5, 0, 'sunflower', undefined, PathingBlockType.AIR],
      [6, 0, 'water', undefined, PathingBlockType.WATER],
      [7, 0, 'water', { level: 1 }, PathingBlockType.AVOID],
      // Falling full water has amount 8 in vanilla, so Baritone's possiblyFlowing is false
      [8, 0, 'water', { level: 8 }, PathingBlockType.WATER],
      [9, 0, 'lava', undefined, PathingBlockType.AVOID],
      [10, 0, 'fire', undefined, PathingBlockType.AVOID],
      [11, 0, 'cobweb', undefined, PathingBlockType.AVOID],
      [12, 0, 'cactus', undefined, PathingBlockType.AVOID],
      [13, 0, 'oak_slab', { type: 'bottom' }, PathingBlockType.AVOID],
      [14, 0, 'oak_slab', { type: 'top' }, PathingBlockType.SOLID],
      [15, 0, 'oak_slab', { type: 'top', waterlogged: true }, PathingBlockType.WATER],
      [0, 1, 'seagrass', undefined, PathingBlockType.WATER],
      [1, 1, 'kelp', undefined, PathingBlockType.WATER],
      [2, 1, 'tall_seagrass', undefined, PathingBlockType.WATER],
      [3, 1, 'wither_rose', undefined, PathingBlockType.AVOID],
      [4, 1, 'small_dripleaf', undefined, PathingBlockType.AIR],
      [5, 1, 'pitcher_crop', undefined, PathingBlockType.AIR]
    ]
    for (const [x, z, name, props, expected] of cases) {
      const one = snapshotOf(OVERWORLD)
      setBlock(one, x, y, z, state(name, props))
      const chunk = ChunkPacker.packChunk(one, OVERWORLD)
      expect(typeAt(chunk, x, y - one.minY, z), name).toBe(expected)
    }
    expect(snapshot.states.every(id => id === AIR.stateId)).toBe(true)
  })

  it('turns a water source next to flowing water into AVOID', () => {
    const snapshot = snapshotOf(OVERWORLD)
    setBlock(snapshot, 5, 64, 5, state('water'))
    setBlock(snapshot, 6, 64, 5, state('water', { level: 1 }))
    const chunk = ChunkPacker.packChunk(snapshot, OVERWORLD)
    expect(typeAt(chunk, 5, 64 - snapshot.minY, 5)).toBe(PathingBlockType.AVOID)
    expect(typeAt(chunk, 6, 64 - snapshot.minY, 5)).toBe(PathingBlockType.AVOID)
  })

  it('classifies edge water sources using the vanilla flow vector', () => {
    const snapshot = snapshotOf(OVERWORLD)
    // Still source at the chunk edge with only air around and no water below: flow is zero.
    setBlock(snapshot, 0, 64, 5, state('water'))
    // Source at the edge next to a drop over water: vanilla getFlow is nonzero toward the hole.
    setBlock(snapshot, 0, 64, 6, state('water'))
    setBlock(snapshot, 1, 63, 6, state('water'))
    const chunk = ChunkPacker.packChunk(snapshot, OVERWORLD)
    expect(typeAt(chunk, 0, 64 - snapshot.minY, 5)).toBe(PathingBlockType.WATER)
    expect(typeAt(chunk, 0, 64 - snapshot.minY, 6)).toBe(PathingBlockType.AVOID)
  })

  it('reads neighboring chunks for the edge flow check when a loaded source is supplied', () => {
    const snapshot = snapshotOf(OVERWORLD)
    setBlock(snapshot, 0, 64, 5, state('water'))
    const loaded: LoadedChunkSource = {
      minY: OVERWORLD.minY,
      height: worldHeight(OVERWORLD),
      getState: (x, y, z) => {
        if (x === -1 && y === 63 && z === 5) return state('water')
        return null
      },
      hasChunk: () => false
    }
    const withoutNeighbors = ChunkPacker.packChunk(snapshot, OVERWORLD)
    const withNeighbors = ChunkPacker.packChunk(snapshot, OVERWORLD, new Settings(), loaded)
    expect(typeAt(withoutNeighbors, 0, 64 - snapshot.minY, 5)).toBe(PathingBlockType.WATER)
    expect(typeAt(withNeighbors, 0, 64 - snapshot.minY, 5)).toBe(PathingBlockType.AVOID)
  })

  it('honors allowWalkOnMagmaBlocks from Settings', () => {
    const makeSnapshot = (): ChunkSnapshot => {
      const snapshot = snapshotOf(OVERWORLD)
      setBlock(snapshot, 2, 64, 2, state('magma_block'))
      return snapshot
    }
    const defaultChunk = ChunkPacker.packChunk(makeSnapshot(), OVERWORLD)
    expect(typeAt(defaultChunk, 2, 64 - OVERWORLD.minY, 2)).toBe(PathingBlockType.AVOID)

    const settings = new Settings()
    settings.allowWalkOnMagmaBlocks.value = true
    const allowedChunk = ChunkPacker.packChunk(makeSnapshot(), OVERWORLD, settings)
    expect(typeAt(allowedChunk, 2, 64 - OVERWORLD.minY, 2)).toBe(PathingBlockType.SOLID)
  })

  it('uses the 1.21.4 forceSolidOn/forceSolidOff flags in the edge flow check', () => {
    // Oak sign: forceSolidOn with an empty shape, so it blocks motion and the hole below it gets no flow.
    const signCase = snapshotOf(OVERWORLD)
    setBlock(signCase, 0, 64, 5, state('water'))
    setBlock(signCase, 1, 64, 5, state('oak_sign'))
    setBlock(signCase, 1, 63, 5, state('water'))
    expect(typeAt(ChunkPacker.packChunk(signCase, OVERWORLD), 0, 64 - OVERWORLD.minY, 5)).toBe(PathingBlockType.WATER)

    // Chorus flower: forceSolidOff with a full cube shape, so it does not block motion and flow goes into the hole.
    const chorusCase = snapshotOf(OVERWORLD)
    setBlock(chorusCase, 0, 64, 5, state('water'))
    setBlock(chorusCase, 1, 64, 5, state('chorus_flower'))
    setBlock(chorusCase, 1, 63, 5, state('water'))
    expect(typeAt(ChunkPacker.packChunk(chorusCase, OVERWORLD), 0, 64 - OVERWORLD.minY, 5)).toBe(PathingBlockType.AVOID)
  })

  it('stores the top block of each column in the overview and uses the height map', () => {
    const snapshot = snapshotOf(OVERWORLD)
    setBlock(snapshot, 2, 60, 2, state('stone'))
    setBlock(snapshot, 2, 61, 2, state('grass_block'))
    setBlock(snapshot, 3, 64, 3, state('water'))
    const chunk = ChunkPacker.packChunk(snapshot, OVERWORLD)

    expect(chunk.getOverview()[2 * 16 + 2]).toBe(state('grass_block'))
    expect(chunk.getOverview()[3 * 16 + 3]).toBe(state('water'))
    expect(chunk.getBlock(2, 61 - snapshot.minY, 2, OVERWORLD)).toBe(state('grass_block'))
    expect(chunk.getBlock(2, 60 - snapshot.minY, 2, OVERWORLD)).toEqual(state('stone'))
    expect(chunk.getBlock(2, 62 - snapshot.minY, 2, OVERWORLD).isAir()).toBe(true)
    expect(chunk.getBlock(3, 64 - snapshot.minY, 3, OVERWORLD).getName()).toBe('water')
  })

  it('replaces deep solid blocks with dimension-specific filler blocks', () => {
    const over = snapshotOf(OVERWORLD)
    // Relative y 4 is world y -60; put another block on top so it is not the surface.
    setBlock(over, 1, -60, 1, state('stone'))
    setBlock(over, 1, -59, 1, state('stone'))
    setBlock(over, 1, -44, 1, state('stone'))
    setBlock(over, 1, -43, 1, state('stone'))
    const overChunk = ChunkPacker.packChunk(over, OVERWORLD)
    expect(overChunk.getBlock(1, 4, 1, OVERWORLD)).toBe(state('obsidian'))
    expect(overChunk.getBlock(1, 20, 1, OVERWORLD)).toEqual(state('stone'))

    const nether = snapshotOf(NETHER)
    setBlock(nether, 1, 127, 1, state('stone'))
    setBlock(nether, 1, 128, 1, state('stone'))
    setBlock(nether, 1, 10, 1, state('stone'))
    setBlock(nether, 1, 11, 1, state('stone'))
    const netherChunk = ChunkPacker.packChunk(nether, NETHER)
    expect(netherChunk.getBlock(1, 127, 1, NETHER)).toBe(state('bedrock'))
    expect(netherChunk.getBlock(1, 128, 1, NETHER)).toEqual(state('stone'))
    expect(netherChunk.getBlock(1, 10, 1, NETHER)).toEqual(state('netherrack'))

    const end = snapshotOf(END)
    setBlock(end, 1, 64, 1, state('stone'))
    setBlock(end, 1, 10, 1, state('stone'))
    setBlock(end, 1, 11, 1, state('stone'))
    const endChunk = ChunkPacker.packChunk(end, END)
    expect(endChunk.getBlock(1, 64, 1, END)).toEqual(state('stone'))
    expect(endChunk.getBlock(1, 10, 1, END)).toEqual(state('end_stone'))
  })

  it('maps pathing types to blocks per dimension', () => {
    expect(ChunkPacker.pathingTypeToBlock(PathingBlockType.AIR, OVERWORLD).getName()).toBe('air')
    expect(ChunkPacker.pathingTypeToBlock(PathingBlockType.WATER, OVERWORLD).getName()).toBe('water')
    expect(ChunkPacker.pathingTypeToBlock(PathingBlockType.AVOID, OVERWORLD).getName()).toBe('lava')
    expect(ChunkPacker.pathingTypeToBlock(PathingBlockType.SOLID, OVERWORLD).getName()).toBe('stone')
    expect(ChunkPacker.pathingTypeToBlock(PathingBlockType.SOLID, NETHER).getName()).toBe('netherrack')
    expect(ChunkPacker.pathingTypeToBlock(PathingBlockType.SOLID, END).getName()).toBe('end_stone')
  })

  it('tracks special blocks with chunk-relative coordinates and absolute lookups', () => {
    expect(CachedChunk.BLOCKS_TO_KEEP_TRACK_OF.has(Blocks.CHEST)).toBe(true)
    expect(CachedChunk.BLOCKS_TO_KEEP_TRACK_OF.has(Blocks.FURNACE)).toBe(true)
    expect(CachedChunk.BLOCKS_TO_KEEP_TRACK_OF.has(Blocks.STONE)).toBe(false)

    const snapshot = snapshotOf(OVERWORLD, 2, -1)
    setBlock(snapshot, 4, 64, 5, state('chest'))
    setBlock(snapshot, 5, 64, 5, state('furnace'))
    setBlock(snapshot, 6, 64, 5, state('diamond_block'))
    const chunk = ChunkPacker.packChunk(snapshot, OVERWORLD)

    expect(chunk.x).toBe(2)
    expect(chunk.z).toBe(-1)
    expect(chunk.height).toBe(384)
    expect(chunk.getRelativeBlocks().get('chest')).toEqual([new BlockPos(4, 64, 5)])
    expect(chunk.getRelativeBlocks().has('diamond_block')).toBe(false)
    expect(chunk.getAbsoluteBlocks('chest')).toEqual([new BlockPos(2 * 16 + 4, 64, -1 * 16 + 5)])
    expect(chunk.getAbsoluteBlocks('diamond_block')).toBeNull()
  })

  it('skips all-air sections but still produces an all-air chunk', () => {
    const snapshot = snapshotOf(OVERWORLD)
    const chunk = ChunkPacker.packChunk(snapshot, OVERWORLD)
    expect(chunk.getBlock(0, 0, 0, OVERWORLD).isAir()).toBe(true)
    expect(chunk.getOverview().every(block => block.isAir())).toBe(true)
    expect(chunk.toByteArray().length).toBe(0)
  })
})
