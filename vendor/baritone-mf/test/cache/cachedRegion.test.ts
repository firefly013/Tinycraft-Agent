// Ported from Baritone (LGPL-3.0): src/test/java/baritone/cache/CachedRegionTest.java
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { Settings } from '../../src/api/Settings'
import { BlockState } from '../../src/utils/BlockState'
import type { ChunkSnapshot } from '../../src/utils/WorldView'
import { CachedChunk, BitSet } from '../../src/cache/CachedChunk'
import { CachedRegion } from '../../src/cache/CachedRegion'
import { ChunkPacker } from '../../src/cache/ChunkPacker'
import { NETHER, OVERWORLD, worldHeight, type DimensionInfo } from '../../src/cache/DimensionInfo'
import { BaritoneRegion } from '../../src/process/elytra/pathfinder/BaritoneRegion'
import { Dimension } from '../../src/process/elytra/pathfinder/NetherPathfinder'
import type { Chunk as PathfinderChunk } from '../../src/process/elytra/pathfinder/Chunk'

const AIR = BlockState.fromName('air')
const tmpDirs: string[] = []

function tempDir (): string {
  const dir = mkdtempSync(join(tmpdir(), 'baritone-cache-'))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true })
  }
})

function snapshotOf (chunkX: number, chunkZ: number, dimension: DimensionInfo = OVERWORLD): ChunkSnapshot {
  const height = worldHeight(dimension)
  return {
    chunkX,
    chunkZ,
    minY: dimension.minY,
    height,
    states: new Uint16Array(height * 256).fill(AIR.stateId)
  }
}

function setBlock (snapshot: ChunkSnapshot, x: number, y: number, z: number, block: BlockState): void {
  const relY = y - snapshot.minY
  snapshot.states[(relY * 256) + (z * 16) + x] = block.stateId
}

describe('CachedRegion', () => {
  it('packs and unpacks positions in the region special-block byte', () => {
    for (let x = 0; x < 16; x++) {
      for (let z = 0; z < 16; z++) {
        for (let y = 0; y < 256; y++) {
          const part1 = (z << 4) | x
          const xz = part1 & 0xff
          const X = xz & 0x0f
          const Z = (xz >>> 4) & 0x0f
          const Y = y & 0xff
          expect(X).toBe(x)
          expect(Y).toBe(y)
          expect(Z).toBe(z)
        }
      }
    }
  })

  it('reads blocks using region-local x/z and world y', () => {
    const region = new CachedRegion(0, 0, OVERWORLD)
    const snapshot = snapshotOf(0, 0)
    setBlock(snapshot, 2, 0, 3, BlockState.fromName('stone'))
    setBlock(snapshot, 2, 1, 3, BlockState.fromName('grass_block'))
    setBlock(snapshot, 4, 64, 5, BlockState.fromName('water'))
    setBlock(snapshot, 6, 64, 7, BlockState.fromName('chest'))
    setBlock(snapshot, 6, 65, 7, BlockState.fromName('stone'))
    region.packChunk(snapshot)

    expect(region.getX()).toBe(0)
    expect(region.getZ()).toBe(0)
    expect(region.isCached(2, 3)).toBe(true)
    expect(region.isCached(20, 20)).toBe(false)
    expect(region.getBlock(2, 1, 3)!.getName()).toBe('grass_block')
    expect(region.getBlock(2, 0, 3)!.getName()).toBe('stone')
    expect(region.getBlock(2, 63, 3)!.isAir()).toBe(true)
    expect(region.getBlock(4, 64, 5)!.getName()).toBe('water')
    expect(region.getBlock(6, 64, 7)!.getName()).toBe('chest')
    expect(region.getBlock(6, 65, 7)!.getName()).toBe('stone')
    expect(region.getChunk(0, 0)).not.toBeNull()
    expect(region.getChunk(32, 0)).toBeNull()

    const other = new CachedRegion(1, 0, OVERWORLD)
    expect(other.isCached(0, 0)).toBe(false)
    expect(other.getBlock(0, 64, 0)).toBeNull()
  })

  it('saves and loads chunks in the upstream region file format', () => {
    const dir = tempDir()
    const region = new CachedRegion(0, 0, OVERWORLD)
    const chunk0 = snapshotOf(0, 0)
    setBlock(chunk0, 2, 0, 3, BlockState.fromName('stone'))
    setBlock(chunk0, 4, 64, 5, BlockState.fromName('chest'))
    const chunk1 = snapshotOf(1, 0)
    setBlock(chunk1, 1, 64, 2, BlockState.fromName('furnace'))
    const packed0 = region.packChunk(chunk0)
    region.packChunk(chunk1)
    const timestamp = packed0.cacheTimestamp

    region.save(dir)
    const file = join(dir, 'r.0.0.bcr')
    expect(readdirSync(dir)).toEqual(['r.0.0.bcr'])

    const loaded = new CachedRegion(0, 0, OVERWORLD)
    loaded.load(dir)
    expect(loaded.isCached(2, 3)).toBe(true)
    expect(loaded.isCached(20, 2)).toBe(true)
    expect(loaded.isCached(20, 20)).toBe(false)
    expect(loaded.getBlock(2, 0, 3)!.getName()).toBe('stone')
    expect(loaded.getBlock(4, 64, 5)!.getName()).toBe('chest')
    expect(loaded.getBlock(16 + 1, 64, 2)!.getName()).toBe('furnace')
    expect(loaded.getLocationsOf('chest')).toEqual([new BlockPos(4, 64, 5)])
    expect(loaded.getLocationsOf('furnace')).toEqual([new BlockPos(17, 64, 2)])
    const loadedChunk = loaded.getChunk(0, 0)
    expect(loadedChunk).not.toBeNull()
    expect(loadedChunk!.cacheTimestamp).toBe(timestamp)

    // The elytra pathfinder's reader understands the same file.
    const sink = new Map<string, PathfinderChunk>()
    BaritoneRegion.parse(gunzipSync(readFileSync(file)), 0, 0, Dimension.OVERWORLD, (cx, cz, chunk) => {
      sink.set(`${cx},${cz}`, chunk)
    })
    expect(sink.has('0,0')).toBe(true)
    expect(sink.has('1,0')).toBe(true)
    const parsed = sink.get('0,0')!
    expect(parsed.isSolid(2, 0 - OVERWORLD.minY, 3)).toBe(true)
    expect(parsed.isSolid(3, 0 - OVERWORLD.minY, 3)).toBe(false)
  })

  it('saves and loads nether chunks with the 256-height layout', () => {
    const dir = tempDir()
    const region = new CachedRegion(0, 0, NETHER)
    const snapshot = snapshotOf(0, 0, NETHER)
    setBlock(snapshot, 2, 127, 3, BlockState.fromName('stone'))
    setBlock(snapshot, 2, 128, 3, BlockState.fromName('stone'))
    setBlock(snapshot, 4, 64, 5, BlockState.fromName('chest'))
    region.packChunk(snapshot)
    region.save(dir)

    const loaded = new CachedRegion(0, 0, NETHER)
    loaded.load(dir)
    expect(loaded.getBlock(2, 127, 3)!.getName()).toBe('bedrock')
    expect(loaded.getBlock(2, 128, 3)!.getName()).toBe('stone')
    expect(loaded.getLocationsOf('chest')).toEqual([new BlockPos(4, 64, 5)])

    const sink = new Map<string, PathfinderChunk>()
    BaritoneRegion.parse(gunzipSync(readFileSync(join(dir, 'r.0.0.bcr'))), 0, 0, Dimension.NETHER, (cx, cz, chunk) => {
      sink.set(`${cx},${cz}`, chunk)
    })
    expect(sink.get('0,0')!.isSolid(2, 127, 3)).toBe(true)
  })

  it('names region files by positive and negative region coordinates', () => {
    const dir = tempDir()
    const region = new CachedRegion(-1, 2, OVERWORLD)
    const snapshot = snapshotOf(-32, 64)
    setBlock(snapshot, 0, 64, 0, BlockState.fromName('chest'))
    region.packChunk(snapshot)
    region.save(dir)
    expect(readdirSync(dir)).toEqual(['r.-1.2.bcr'])

    const loaded = new CachedRegion(-1, 2, OVERWORLD)
    loaded.load(dir)
    expect(loaded.isCached(0, 0)).toBe(true)
    expect(loaded.getChunk(-32, 64)).not.toBeNull()
    expect(loaded.getChunk(0, 0)).toBeNull()
    expect(loaded.getLocationsOf('chest')).toEqual([new BlockPos(-32 * 16, 64, 64 * 16)])
  })

  it('removes chunks older than cachedChunksExpirySeconds', () => {
    const settings = new Settings()
    settings.cachedChunksExpirySeconds.value = 10
    const region = new CachedRegion(0, 0, OVERWORLD, settings)
    const height = worldHeight(OVERWORLD)
    const overview = new Array<BlockState>(256).fill(AIR)
    const oldChunk = new CachedChunk(
      0, 0, height, new BitSet(CachedChunk.size(height)), overview, new Map(), Date.now() - 20_000
    )
    const freshChunk = new CachedChunk(
      1, 0, height, new BitSet(CachedChunk.size(height)), overview, new Map(), Date.now()
    )
    region.updateCachedChunk(0, 0, oldChunk)
    region.updateCachedChunk(1, 0, freshChunk)

    region.removeExpired()
    expect(region.getChunk(0, 0)).toBeNull()
    expect(region.getChunk(1, 0)).toBe(freshChunk)
    expect(region.mostRecentlyModified()).toBe(freshChunk)
  })

  it('keeps the most recently modified chunk', () => {
    const region = new CachedRegion(0, 0, OVERWORLD)
    const height = worldHeight(OVERWORLD)
    const overview = new Array<BlockState>(256).fill(AIR)
    const oldChunk = new CachedChunk(
      0, 0, height, new BitSet(CachedChunk.size(height)), overview, new Map(), 1000
    )
    const newChunk = new CachedChunk(
      1, 0, height, new BitSet(CachedChunk.size(height)), overview, new Map(), 2000
    )
    region.updateCachedChunk(0, 0, oldChunk)
    region.updateCachedChunk(1, 0, newChunk)
    expect(region.mostRecentlyModified()).toBe(newChunk)
  })

  it('ignores a corrupted region file instead of throwing', () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'r.0.0.bcr'), Buffer.from('not a gzip stream'))
    const region = new CachedRegion(0, 0, OVERWORLD)
    expect(() => region.load(dir)).not.toThrow()
    expect(region.isCached(0, 0)).toBe(false)
  })

  it('passes its Settings to ChunkPacker', () => {
    const settings = new Settings()
    settings.allowWalkOnMagmaBlocks.value = true
    const region = new CachedRegion(0, 0, OVERWORLD, settings)
    const snapshot = snapshotOf(0, 0)
    setBlock(snapshot, 5, 64, 6, BlockState.fromName('magma_block'))
    setBlock(snapshot, 5, 65, 6, BlockState.fromName('stone'))
    region.packChunk(snapshot)
    expect(region.getBlock(5, 64, 6)!.getName()).toBe('stone')
  })

  it('builds chunks through ChunkPacker.packChunk', () => {
    const snapshot = snapshotOf(0, 0)
    setBlock(snapshot, 1, 64, 1, BlockState.fromName('stone'))
    const chunk = ChunkPacker.packChunk(snapshot, OVERWORLD)
    expect(chunk.x).toBe(0)
    expect(chunk.z).toBe(0)
    expect(chunk.getAbsoluteBlocks('chest')).toBeNull()
  })
})
