// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/CachedWorld.java
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { Settings } from '../../src/api/Settings'
import { BlockState } from '../../src/utils/BlockState'
import type { ChunkSnapshot } from '../../src/utils/WorldView'
import { CachedWorld, type CachedWorldPacker } from '../../src/cache/CachedWorld'
import { InlineChunkPacker } from '../../src/worker/inlinePacker'
import { ChunkPacker } from '../../src/cache/ChunkPacker'
import { chunkToCacheMessage } from '../../src/worker/cacheSerialize'
import type { CacheChunkMessage } from '../../src/worker/protocol'
import { BitSet, CachedChunk } from '../../src/cache/CachedChunk'
import { WorldProvider } from '../../src/cache/WorldProvider'
import { WorldData } from '../../src/cache/WorldData'
import { OVERWORLD, worldHeight } from '../../src/cache/DimensionInfo'

const AIR = BlockState.fromName('air')

function syncWorld (dir: string, settings?: Settings): CachedWorld {
  return new CachedWorld(dir, OVERWORLD, settings, { packer: new InlineChunkPacker(OVERWORLD, settings) })
}
const tmpDirs: string[] = []

function tempDir (): string {
  const dir = mkdtempSync(join(tmpdir(), 'baritone-world-'))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true })
  }
})

function snapshotOf (chunkX: number, chunkZ: number): ChunkSnapshot {
  const height = worldHeight(OVERWORLD)
  return {
    chunkX,
    chunkZ,
    minY: OVERWORLD.minY,
    height,
    states: new Uint16Array(height * 256).fill(AIR.stateId)
  }
}

function setBlock (snapshot: ChunkSnapshot, x: number, y: number, z: number, block: BlockState): void {
  const relY = y - snapshot.minY
  snapshot.states[(relY * 256) + (z * 16) + x] = block.stateId
}

function findPos (positions: BlockPos[], x: number, y: number, z: number): boolean {
  return positions.some(pos => pos.x === x && pos.y === y && pos.z === z)
}

describe('CachedWorld', () => {
  it('packs queued chunks synchronously and finds tracked blocks', () => {
    const world = syncWorld(tempDir())
    const chunk0 = snapshotOf(0, 0)
    setBlock(chunk0, 5, 64, 6, BlockState.fromName('chest'))
    setBlock(chunk0, 1, 64, 1, BlockState.fromName('stone'))
    const chunkNeg = snapshotOf(-1, -1)
    setBlock(chunkNeg, 2, 10, 3, BlockState.fromName('furnace'))

    world.queueForPacking(chunk0)
    world.queueForPacking(chunkNeg)

    expect(world.getCachedChunk(0, 0)).not.toBeNull()
    expect(world.isCached(5, 6)).toBe(true)
    expect(world.isCached(100, 100)).toBe(false)
    expect(world.getRegion(0, 0)).not.toBeNull()
    expect(world.getRegion(-1, -1)).not.toBeNull()

    const chests = world.getLocationsOf('chest', 64, 0, 0, 2)
    expect(chests).toEqual([new BlockPos(5, 64, 6)])
    const furnaces = world.getLocationsOf('furnace', 64, 0, 0, 4)
    expect(findPos(furnaces, -14, 10, -13)).toBe(true)
    expect(world.getLocationsOf('stone', 64, 0, 0, 2)).toEqual([])

    // Re-queueing the same chunk replaces the pending snapshot with the newest one.
    const updated = snapshotOf(0, 0)
    world.queueForPacking(updated)
    expect(world.getLocationsOf('chest', 64, 0, 0, 2)).toEqual([])
  })

  it('saves regions to disk and loads them back on demand', () => {
    const dir = tempDir()
    const world = syncWorld(dir)
    const snapshot = snapshotOf(0, 0)
    setBlock(snapshot, 5, 64, 6, BlockState.fromName('chest'))
    world.queueForPacking(snapshot)
    world.save()
    expect(readdirSync(dir)).toEqual(['r.0.0.bcr'])

    const reopened = syncWorld(dir)
    expect(reopened.getRegion(0, 0)).toBeNull()
    expect(reopened.getLocationsOf('chest', 64, 0, 0, 0)).toEqual([new BlockPos(5, 64, 6)])
    expect(reopened.getRegion(0, 0)).not.toBeNull()
    expect(reopened.isCached(5, 6)).toBe(true)
    expect(reopened.getCachedChunk(0, 0)).not.toBeNull()
  })

  it('passes its Settings to ChunkPacker', () => {
    const settings = new Settings()
    settings.allowWalkOnMagmaBlocks.value = true
    const world = syncWorld(tempDir(), settings)
    const snapshot = snapshotOf(0, 0)
    setBlock(snapshot, 5, 64, 6, BlockState.fromName('magma_block'))
    setBlock(snapshot, 5, 65, 6, BlockState.fromName('stone'))
    world.queueForPacking(snapshot)
    expect(world.getRegion(0, 0)!.getBlock(5, 64, 6)!.getName()).toBe('stone')
  })

  it('does not write region files when chunkCaching is disabled', () => {
    const settings = new Settings()
    settings.chunkCaching.value = false
    const dir = tempDir()
    const world = syncWorld(dir, settings)
    const snapshot = snapshotOf(0, 0)
    setBlock(snapshot, 5, 64, 6, BlockState.fromName('chest'))
    world.queueForPacking(snapshot)
    world.save()
    expect(readdirSync(dir)).toEqual([])
    expect(world.getLocationsOf('chest', 64, 0, 0, 0)).toEqual([new BlockPos(5, 64, 6)])
  })

  it('prunes regions more than 1024 blocks from the player position on save', () => {
    const settings = new Settings()
    const dir = tempDir()
    const world = syncWorld(dir, settings)
    world.setPositionProvider(() => new BlockPos(0, 64, 0))

    const events: unknown[] = []
    world.setEvictionListener(event => events.push(event))
    const near = snapshotOf(0, 0)
    setBlock(near, 0, 64, 0, BlockState.fromName('chest'))
    const far = snapshotOf(100, 0) // block x 1600+, region (3, 0)
    setBlock(far, 0, 64, 0, BlockState.fromName('chest'))
    world.queueForPacking(near)
    world.queueForPacking(far)
    expect(world.getRegion(3, 0)).not.toBeNull()

    world.save()
    expect(world.getRegion(0, 0)).not.toBeNull()
    expect(world.getRegion(3, 0)).toBeNull()
    expect(events).toEqual([{ type: 'region', regionX: 3, regionZ: 0 }])
  })

  it('defers cached chunks and listener notifications until the asynchronous packer resolves', async () => {
    const pending: Array<{ snapshot: ChunkSnapshot; resolve: (message: CacheChunkMessage) => void }> = []
    const packer: CachedWorldPacker = {
      pack: snapshot => new Promise<CacheChunkMessage>(resolve => {
        pending.push({ snapshot, resolve })
      })
    }
    const world = new CachedWorld(tempDir(), OVERWORLD, undefined, { packer })
    const seen: CachedChunk[] = []
    world.setChunkListener(chunk => { seen.push(chunk) })
    const snapshot = snapshotOf(0, 0)
    setBlock(snapshot, 5, 64, 6, BlockState.fromName('chest'))
    world.queueForPacking(snapshot)

    expect(pending).toHaveLength(1)
    expect(world.getCachedChunk(0, 0)).toBeNull()
    expect(world.isCached(5, 6)).toBe(false)
    expect(seen).toHaveLength(0)
    expect(world.hasPendingWork()).toBe(true)

    pending[0]!.resolve(chunkToCacheMessage(ChunkPacker.packChunk(snapshot, OVERWORLD)))
    await world.whenIdle()
    expect(world.getCachedChunk(0, 0)).not.toBeNull()
    expect(world.getLocationsOf('chest', 64, 0, 0, 2)).toEqual([new BlockPos(5, 64, 6)])
    expect(seen).toHaveLength(1)
    expect(world.hasPendingWork()).toBe(false)
  })

  it('keeps the newest snapshot for queued chunks and preserves order while a pack is in flight', async () => {
    const pending: Array<{ snapshot: ChunkSnapshot; resolve: (message: CacheChunkMessage) => void }> = []
    const packer: CachedWorldPacker = {
      pack: snapshot => new Promise<CacheChunkMessage>(resolve => {
        pending.push({ snapshot, resolve })
      })
    }
    const world = new CachedWorld(tempDir(), OVERWORLD, undefined, { packer })
    const first = snapshotOf(0, 0)
    setBlock(first, 1, 64, 1, BlockState.fromName('chest'))
    world.queueForPacking(first)
    expect(pending).toHaveLength(1)

    // A newer snapshot for the same chunk and a second chunk arrive while the first pack runs.
    const firstUpdated = snapshotOf(0, 0)
    setBlock(firstUpdated, 2, 64, 2, BlockState.fromName('chest'))
    world.queueForPacking(firstUpdated)
    const second = snapshotOf(1, 0)
    setBlock(second, 3, 64, 3, BlockState.fromName('chest'))
    world.queueForPacking(second)
    const secondNewest = snapshotOf(1, 0)
    setBlock(secondNewest, 9, 64, 9, BlockState.fromName('chest'))
    world.queueForPacking(secondNewest)
    expect(pending).toHaveLength(1)

    pending[0]!.resolve(chunkToCacheMessage(ChunkPacker.packChunk(first, OVERWORLD)))
    await new Promise(resolve => setImmediate(resolve))
    expect(pending).toHaveLength(2)
    expect(pending[1]!.snapshot).toBe(firstUpdated)
    pending[1]!.resolve(chunkToCacheMessage(ChunkPacker.packChunk(firstUpdated, OVERWORLD)))
    await new Promise(resolve => setImmediate(resolve))
    expect(pending).toHaveLength(3)
    expect(pending[2]!.snapshot).toBe(secondNewest)
    pending[2]!.resolve(chunkToCacheMessage(ChunkPacker.packChunk(secondNewest, OVERWORLD)))
    await world.whenIdle()
    expect(world.getLocationsOf('chest', 64, 0, 0, 2)).toEqual([
      new BlockPos(2, 64, 2),
      new BlockPos(25, 64, 9)
    ])
  })

  it('drops the oldest queued chunks over chunkPackerQueueMaxSize like upstream', async () => {
    const settings = new Settings()
    settings.chunkPackerQueueMaxSize.value = 0
    const pending: Array<{ snapshot: ChunkSnapshot; resolve: (message: CacheChunkMessage) => void }> = []
    const packer: CachedWorldPacker = {
      pack: snapshot => new Promise<CacheChunkMessage>(resolve => {
        pending.push({ snapshot, resolve })
      })
    }
    const world = new CachedWorld(tempDir(), OVERWORLD, settings, { packer })
    const first = snapshotOf(0, 0)
    world.queueForPacking(first)
    const dropped = snapshotOf(1, 0)
    const kept = snapshotOf(2, 0)
    setBlock(kept, 4, 64, 4, BlockState.fromName('chest'))
    world.queueForPacking(dropped)
    world.queueForPacking(kept)

    pending[0]!.resolve(chunkToCacheMessage(ChunkPacker.packChunk(first, OVERWORLD)))
    await new Promise(resolve => setImmediate(resolve))
    expect(pending).toHaveLength(2)
    expect(pending[1]!.snapshot).toBe(kept)
    pending[1]!.resolve(chunkToCacheMessage(ChunkPacker.packChunk(kept, OVERWORLD)))
    await world.whenIdle()
    expect(world.getCachedChunk(1, 0)).toBeNull()
    expect(world.getCachedChunk(2, 0)).not.toBeNull()
  })

  it('saves pending chunks once the drain finishes when save() raced with packing', async () => {
    const dir = tempDir()
    const pending: Array<{ snapshot: ChunkSnapshot; resolve: (message: CacheChunkMessage) => void }> = []
    const packer: CachedWorldPacker = {
      pack: snapshot => new Promise<CacheChunkMessage>(resolve => {
        pending.push({ snapshot, resolve })
      })
    }
    const world = new CachedWorld(dir, OVERWORLD, undefined, { packer })
    const snapshot = snapshotOf(0, 0)
    setBlock(snapshot, 5, 64, 6, BlockState.fromName('chest'))
    world.queueForPacking(snapshot)
    world.save()
    expect(readdirSync(dir)).toEqual([])
    pending[0]!.resolve(chunkToCacheMessage(ChunkPacker.packChunk(snapshot, OVERWORLD)))
    await world.whenIdle()
    expect(readdirSync(dir)).toEqual(['r.0.0.bcr'])
  })

  it('emits chunk eviction events when cachedChunksExpirySeconds drops chunks on save', () => {
    const settings = new Settings()
    settings.cachedChunksExpirySeconds.value = 10
    const dir = tempDir()
    const world = syncWorld(dir, settings)
    const events: unknown[] = []
    world.setEvictionListener(event => events.push(event))
    const height = worldHeight(OVERWORLD)
    const overview = new Array<BlockState>(256).fill(AIR)
    const oldChunk = new CachedChunk(
      0, 0, height, new BitSet(CachedChunk.size(height)), overview, new Map(), Date.now() - 20_000
    )
    const freshChunk = new CachedChunk(
      1, 0, height, new BitSet(CachedChunk.size(height)), overview, new Map(), Date.now()
    )
    world.updateCachedChunk(oldChunk)
    world.updateCachedChunk(freshChunk)
    expect(world.getCachedChunk(0, 0)).toBe(oldChunk)

    world.save()
    expect(events).toEqual([{ type: 'chunk', chunkX: 0, chunkZ: 0 }])
    expect(world.getCachedChunk(0, 0)).toBeNull()
    expect(world.getCachedChunk(1, 0)).toBe(freshChunk)
  })

  it('close() saves and terminates an owned constructor packer but not an externally attached one', async () => {
    const terminated: string[] = []
    const ownedPacker: CachedWorldPacker = {
      pack: snapshot => new InlineChunkPacker(OVERWORLD).pack(snapshot),
      terminate: () => { terminated.push('owned') }
    }
    const owned = new CachedWorld(tempDir(), OVERWORLD, undefined, { packer: ownedPacker })
    owned.queueForPacking(snapshotOf(0, 0))
    await owned.close()
    expect(terminated).toEqual(['owned'])

    const external: CachedWorldPacker = {
      pack: snapshot => new InlineChunkPacker(OVERWORLD).pack(snapshot),
      terminate: () => { terminated.push('external') }
    }
    const externalWorld = new CachedWorld(tempDir(), OVERWORLD, undefined, { packer: new InlineChunkPacker(OVERWORLD) })
    externalWorld.setPacker(external)
    externalWorld.queueForPacking(snapshotOf(0, 0))
    await externalWorld.close()
    expect(terminated).toEqual(['owned'])
  })

  it('reloads all in-memory regions from disk', () => {
    const dir = tempDir()
    const world = syncWorld(dir)
    const snapshot = snapshotOf(0, 0)
    setBlock(snapshot, 5, 64, 6, BlockState.fromName('chest'))
    world.queueForPacking(snapshot)
    world.save()
    const onDisk = syncWorld(dir)
    onDisk.tryLoadFromDisk(0, 0)
    expect(onDisk.getLocationsOf('chest', 64, 0, 0, 0)).toEqual([new BlockPos(5, 64, 6)])

    world.reloadAllFromDisk()
    expect(world.getLocationsOf('chest', 64, 0, 0, 0)).toEqual([new BlockPos(5, 64, 6)])
  })
})

describe('WorldData and WorldProvider', () => {
  it('creates the upstream world directory layout and loads the world', () => {
    const dataDir = tempDir()
    const provider = new WorldProvider()
    expect(provider.getCurrentWorld()).toBeNull()
    const seen: unknown[] = []
    provider.ifWorldLoaded(world => { seen.push(world) })
    expect(seen).toEqual([])

    provider.initWorld({
      serverKey: 'localhost:25565',
      dimensionName: 'overworld',
      dimensionHeight: 384,
      minY: -64,
      dataDir
    })
    const world = provider.getCurrentWorld()
    expect(world).toBeInstanceOf(WorldData)
    const expectedDir = join(dataDir, 'localhost:25565', 'minecraft', 'overworld_384')
    expect(world!.directory).toBe(expectedDir)
    expect(existsSync(join(expectedDir, 'cache'))).toBe(true)
    expect(existsSync(join(expectedDir, 'waypoints'))).toBe(true)
    expect(world!.dimension).toEqual({ name: 'overworld', logicalHeight: 384, minY: -64 })
    provider.ifWorldLoaded(loaded => { seen.push(loaded) })
    expect(seen).toEqual([world])

    const snapshot = snapshotOf(0, 0)
    setBlock(snapshot, 5, 64, 6, BlockState.fromName('chest'))
    ;(world!.getCachedWorld() as CachedWorld).setPacker(new InlineChunkPacker(OVERWORLD))
    world!.getCachedWorld().queueForPacking(snapshot)
    provider.closeWorld()
    expect(provider.getCurrentWorld()).toBeNull()
    expect(existsSync(join(expectedDir, 'cache', 'r.0.0.bcr'))).toBe(true)
    const callbacks = seen.length
    provider.ifWorldLoaded(() => { seen.push('unexpected') })
    expect(seen.length).toBe(callbacks)

    // Reopening the same directory reuses the cached WorldData instance.
    provider.initWorld({
      serverKey: 'localhost:25565',
      dimensionName: 'overworld',
      dimensionHeight: 384,
      minY: -64,
      dataDir
    })
    expect(provider.getCurrentWorld()).toBe(world)
    provider.closeWorld()
  })

  it('maps nether and end dimension aliases to upstream directory names', () => {
    const dataDir = tempDir()
    const provider = new WorldProvider()
    provider.initWorld({
      serverKey: 'play.example:25565',
      dimensionName: 'the_nether',
      dimensionHeight: 128,
      minY: 0,
      dataDir
    })
    expect(provider.getCurrentWorld()!.directory).toBe(
      join(dataDir, 'play.example:25565', 'minecraft', 'the_nether_128')
    )
    expect(provider.getCurrentWorld()!.dimension).toEqual({ name: 'nether', logicalHeight: 128, minY: 0 })
    provider.closeWorld()

    provider.initWorld({
      serverKey: 'play.example:25565',
      dimensionName: 'nether',
      dimensionHeight: 128,
      minY: 0,
      dataDir
    })
    expect(provider.getCurrentWorld()!.directory).toBe(
      join(dataDir, 'play.example:25565', 'minecraft', 'the_nether_128')
    )
    provider.closeWorld()

    provider.initWorld({
      serverKey: 'play.example:25565',
      dimensionName: 'minecraft:the_end',
      dimensionHeight: 256,
      minY: 0,
      dataDir
    })
    expect(provider.getCurrentWorld()!.directory).toBe(
      join(dataDir, 'play.example:25565', 'minecraft', 'the_end_256')
    )
    expect(provider.getCurrentWorld()!.dimension).toEqual({ name: 'end', logicalHeight: 256, minY: 0 })
    provider.closeWorld()
  })

  it('rejects unsupported dimension names', () => {
    const provider = new WorldProvider()
    expect(() => provider.initWorld({
      serverKey: 'host',
      dimensionName: 'minecraft:custom',
      dimensionHeight: 256,
      minY: 0,
      dataDir: tempDir()
    })).toThrow(/custom/)
  })
})
