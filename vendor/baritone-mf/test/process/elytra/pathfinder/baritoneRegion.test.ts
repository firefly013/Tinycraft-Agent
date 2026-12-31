// Ported from Baritone (LGPL-3.0): src/test/java/baritone/process/elytra/pathfinder/BaritoneRegionTest.java
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { BaritoneRegion } from '../../../../src/process/elytra/pathfinder/BaritoneRegion'
import { Chunk } from '../../../../src/process/elytra/pathfinder/Chunk'
import { NetherPathfinder } from '../../../../src/process/elytra/pathfinder/NetherPathfinder'

/**
 * A nether region with one chunk at (3, 5), written the way Baritone's CachedRegion writes
 * one: the magic, then for each of the 32 by 32 chunks a byte saying whether it is present
 * and, if it is, the chunk's two bits per block as `BitSet.toByteArray()` lays them out --
 * bit n in byte n / 8 at position n % 8, the lowest bit first. Block (x, y, z) owns bits
 * `(x << 1) | (z << 5) | (y << 9)` and the one after, CachedChunk.getPositionIndex. The chunk
 * has block (1, 2, 3) solid (both bits) and block (4, 2, 3) water (one bit), which the
 * pathfinder also flies around.
 */
function region (): Buffer {
  const size = 2 * 16 * 16 * 256
  const data = new Uint8Array(size / 8)
  const setBit = (bit: number): void => {
    data[bit >> 3] = data[bit >> 3]! | (1 << (bit & 7))
  }
  setBit(positionIndex(1, 2, 3))
  setBit(positionIndex(1, 2, 3) + 1)
  setBit(positionIndex(4, 2, 3))

  const out = Buffer.alloc(4 + 32 * 32 + data.length)
  let offset = 0
  out.writeInt32BE(456022911, offset)
  offset += 4
  for (let x = 0; x < 32; x++) {
    for (let z = 0; z < 32; z++) {
      if (x === 3 && z === 5) {
        out.writeUInt8(1, offset++)
        out.set(data, offset)
        offset += data.length
      } else {
        out.writeUInt8(0, offset++)
      }
    }
  }
  return gzipSync(out)
}

function positionIndex (x: number, y: number, z: number): number {
  return (x << 1) | (z << 5) | (y << 9)
}

describe('BaritoneRegion', () => {
  it('parsesAChunk', () => {
    let found: Chunk | null = null
    const at = [0, 0]
    BaritoneRegion.parse(gunzipSync(region()), -1, 2, NetherPathfinder.Dimension.NETHER, (x, z, chunk) => {
      found = chunk
      at[0] = x
      at[1] = z
    })
    expect(found).not.toBeNull()
    expect(at[0]).toBe(3 - 32)
    expect(at[1]).toBe(5 + 64)
    expect(found!.isSolid(1, 2, 3)).toBe(true)
    expect(found!.isSolid(4, 2, 3)).toBe(true)
    // the other three blocks of each aligned run of four along x are air: a reader that takes
    // a byte's bits from the top down mirrors every such run, and would put these at 2 and 7
    expect(found!.isSolid(2, 2, 3)).toBe(false)
    expect(found!.isSolid(7, 2, 3)).toBe(false)
    expect(found!.isSolid(3, 2, 1)).toBe(false)
    expect(found!.isEmptyX16(64)).toBe(true)
  })

  it('aSearchLoadsTheRegionItReaches', () => {
    const dir = mkdtempSync(join(tmpdir(), 'np-region-'))
    const regions = join(dir, 'the_nether_128', 'cache')
    mkdirSync(regions, { recursive: true })
    writeFileSync(join(regions, 'r.0.0.bcr'), region())
    try {
      const ctx = new NetherPathfinder(1, regions, NetherPathfinder.Dimension.NETHER, 128)
      expect(ctx.getChunk(3, 5)).toBeNull()
      ctx.tryLoadRegion(20, 20)
      expect(ctx.getChunk(3, 5)).not.toBeNull()
      expect(ctx.hasChunkFromCaller(3, 5)).toBe(true)
      expect(ctx.getChunk(3, 5)!.isSolid(1, 2, 3)).toBe(true)
      // a region is only read once, and one that does not exist costs nothing
      expect(ctx.tryLoadRegion(21, 21)).toBe(0)
      expect(ctx.tryLoadRegion(100, 100)).toBe(0)
      // a chunk the game gave before the file is read wins
      const again = new NetherPathfinder(1, regions, NetherPathfinder.Dimension.NETHER, 128)
      const mine = again.allocateAndInsertChunk(3, 5)
      again.tryLoadRegion(0, 0)
      expect(again.getChunk(3, 5)).toBe(mine)
      // and a search reaching the region loads it by itself
      const searched = new NetherPathfinder(1, regions, NetherPathfinder.Dimension.NETHER, 128)
      searched.pathFind(0, 60, 0, 200, 60, 200, true, false, 1000, true, 8.0)
      expect(searched.getChunk(3, 5)).not.toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('aCulledRegionIsReadAgain', () => {
    const dir = mkdtempSync(join(tmpdir(), 'np-cull-'))
    const regions = join(dir, 'the_nether_128', 'cache')
    mkdirSync(regions, { recursive: true })
    writeFileSync(join(regions, 'r.0.0.bcr'), region())
    try {
      const ctx = new NetherPathfinder(1, regions, NetherPathfinder.Dimension.NETHER, 128)
      ctx.tryLoadRegion(3, 5)
      expect(ctx.getChunk(3, 5)).not.toBeNull()
      // fly far away, the chunk gets culled
      ctx.cullFarChunks(10000, 10000, 512)
      expect(ctx.getChunk(3, 5)).toBeNull()
      // and coming back reads the file again instead of believing it already has
      ctx.tryLoadRegion(3, 5)
      expect(ctx.getChunk(3, 5)).not.toBeNull()
      expect(ctx.getChunk(3, 5)!.isSolid(1, 2, 3)).toBe(true)
      // a chunk that survives the cull stays the one we had
      const near = new NetherPathfinder(1, regions, NetherPathfinder.Dimension.NETHER, 128)
      near.tryLoadRegion(3, 5)
      near.cullFarChunks(3, 5, 512)
      const kept = near.getChunk(3, 5)
      near.tryLoadRegion(3, 5)
      expect(near.getChunk(3, 5)).toBe(kept)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('directoryNamesDecideTheDimension', () => {
    expect(BaritoneRegion.dimensionOf('/a/b/the_nether_128/cache')).toBe(NetherPathfinder.Dimension.NETHER)
    expect(BaritoneRegion.dimensionOf('/a/b/overworld_384/cache')).toBe(NetherPathfinder.Dimension.OVERWORLD)
    expect(BaritoneRegion.dimensionOf('/a/b/the_end_256/cache')).toBe(NetherPathfinder.Dimension.END)
    expect(BaritoneRegion.dimensionOf('/a/b/somewhere/cache')).toBeNull()
  })
})
