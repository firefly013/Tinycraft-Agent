// Ported from Baritone (LGPL-3.0): src/test/java/baritone/process/elytra/pathfinder/ChunkTest.java
import { describe, expect, it } from 'vitest'
import { Chunk } from '../../../../src/process/elytra/pathfinder/Chunk'
import { NetherPathfinder } from '../../../../src/process/elytra/pathfinder/NetherPathfinder'
import { Size } from '../../../../src/process/elytra/pathfinder/Size'
import { SEED } from './oracle'

describe('Chunk', () => {
  it('setAndGetEveryBlockOfASection', () => {
    const chunk = new Chunk()
    for (let x = 0; x < 16; x++) {
      for (let y = 48; y < 64; y++) {
        for (let z = 0; z < 16; z++) {
          const solid = ((x * 7 + y * 3 + z * 11) & 3) === 0
          chunk.setBlock(x, y, z, solid)
        }
      }
    }
    for (let x = 0; x < 16; x++) {
      for (let y = 48; y < 64; y++) {
        for (let z = 0; z < 16; z++) {
          expect(chunk.isSolid(x, y, z)).toBe(((x * 7 + y * 3 + z * 11) & 3) === 0)
        }
      }
    }
    // clearing works too
    chunk.setBlock(3, 50, 4, false)
    expect(chunk.isSolid(3, 50, 4)).toBe(false)
    // untouched sections stay air and unallocated
    expect(chunk.section(0)).toBeNull()
    expect(chunk.isSolid(0, 0, 0)).toBe(false)
  })

  it('emptinessAtEveryLevel', () => {
    const chunk = new Chunk()
    expect(chunk.isEmptyX16(64)).toBe(true)
    chunk.setBlock(9, 70, 3, true)
    expect(chunk.isEmptyX16(64)).toBe(false)
    expect(chunk.isEmptyX8(9, 70, 3)).toBe(false)
    expect(chunk.isEmptyX8(1, 70, 3)).toBe(true)
    expect(chunk.isEmptyX4(9, 70, 3)).toBe(false)
    expect(chunk.isEmptyX4(13, 70, 3)).toBe(true)
    expect(chunk.isEmptyX2(9, 70, 3)).toBe(false)
    expect(chunk.isEmptyX2(11, 70, 3)).toBe(true)
    expect(chunk.isEmpty(Size.X1, 9, 70, 3)).toBe(false)
    expect(chunk.isEmpty(Size.X1, 8, 70, 3)).toBe(true)
    expect(chunk.isEmpty(Size.X16, 0, 80, 0)).toBe(true)

    // a clear empties its x8 and x16 again only once it was the last block there
    chunk.setBlock(10, 70, 3, true)
    chunk.setBlock(9, 70, 3, false)
    expect(chunk.isEmptyX8(9, 70, 3)).toBe(false)
    expect(chunk.isEmptyX16(64)).toBe(false)
    chunk.setBlock(10, 70, 3, false)
    expect(chunk.isEmptyX8(9, 70, 3)).toBe(true)
    expect(chunk.isEmptyX16(64)).toBe(true)
    expect(chunk.section(64)).not.toBeNull() // the section stays allocated
  })

  it('sharedChunksAreWhatTheySayAndReadOnly', () => {
    expect(Chunk.SOLID.isSolid(0, 0, 0)).toBe(true)
    expect(Chunk.SOLID.isSolid(15, 383, 15)).toBe(true)
    expect(Chunk.SOLID.isEmptyX16(200)).toBe(false)
    expect(Chunk.AIR.isSolid(15, 383, 15)).toBe(false)
    expect(Chunk.AIR.isEmptyX16(200)).toBe(true)
    expect(() => { Chunk.AIR.setBlock(0, 0, 0, true) }).toThrow()
  })

  it('fillSection', () => {
    const chunk = new Chunk()
    chunk.fillSection(4, true)
    expect(chunk.isSolid(0, 64, 0)).toBe(true)
    expect(chunk.isSolid(15, 79, 15)).toBe(true)
    expect(chunk.isSolid(0, 80, 0)).toBe(false)
    expect(chunk.isEmptyX8(15, 79, 15)).toBe(false)
    expect(chunk.isEmptyX8(0, 80, 0)).toBe(true)
    chunk.fillSection(4, false)
    expect(chunk.isEmptyX16(64)).toBe(true)
    expect(chunk.isEmptyX8(15, 79, 15)).toBe(true)
    chunk.fillSection(4, true)
    chunk.setBlock(15, 79, 15, false)
    expect(chunk.isEmptyX8(15, 79, 15)).toBe(false) // the x8 still has its other blocks
  })

  it('tableOperations', () => {
    const ctx = new NetherPathfinder(1, null, NetherPathfinder.Dimension.NETHER, 128)
    expect(ctx.getChunkOrDefault(1, 1, false)).toBe(Chunk.AIR)
    expect(ctx.getChunkOrDefault(1, 1, true)).toBe(Chunk.SOLID)
    expect(ctx.getChunk(1, 1)).toBeNull()

    const chunk = ctx.allocateAndInsertChunk(1, 1)
    expect(ctx.getChunk(1, 1)).toBe(chunk)
    expect(ctx.getChunkOrDefault(1, 1, true)).toBe(chunk)
    expect(ctx.hasChunkFromCaller(1, 1)).toBe(true)
    expect(ctx.getRealChunkOrDefault(1, 1, true)).toBe(chunk)
    expect(ctx.getChunkOrAir(1, 1).chunk).toBe(chunk)

    // replacing keeps the new one
    const again = ctx.allocateAndInsertChunk(1, 1)
    expect(ctx.getChunk(1, 1)).toBe(again)

    ctx.allocateAndInsertChunk(40, 0)
    ctx.allocateAndInsertChunk(-40, 0)
    expect(ctx.chunkCount()).toBe(3)
    ctx.cullFarChunks(0, 0, 200) // 12 chunks
    expect(ctx.chunkCount()).toBe(1)
    expect(ctx.getChunk(1, 1)).not.toBeNull()
    ctx.close()
    expect(ctx.chunkCount()).toBe(0)
  })

  it('generatedChunksAreFake', () => {
    const ctx = new NetherPathfinder(SEED, null, NetherPathfinder.Dimension.NETHER, 128)
    const chunk = ctx.getOrGenChunk(0, 0)
    expect(ctx.getOrGenChunk(0, 0)).toBe(chunk)
    expect(ctx.hasChunkFromCaller(0, 0)).toBe(false)
    // a fake chunk is a default to the search's real-chunk lookup, and itself to the rest
    expect(ctx.getRealChunkOrDefault(0, 0, true)).toBe(Chunk.SOLID)
    expect(ctx.getRealChunkFromCacheOrFakeChunkMaybeGen(0, 0, NetherPathfinder.CacheMiss.AIR)).toBe(Chunk.AIR)
    expect(ctx.getRealChunkFromCacheOrFakeChunkMaybeGen(0, 0, NetherPathfinder.CacheMiss.GENERATE)).toBe(chunk)
    expect(ctx.getChunkOrAir(0, 0).chunk).toBe(chunk)
  })
})
