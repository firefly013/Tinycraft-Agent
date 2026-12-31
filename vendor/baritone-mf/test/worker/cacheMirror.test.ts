import { describe, expect, it } from 'vitest'
import { ChunkPacker } from '../../src/cache/ChunkPacker'
import { chunkToCacheMessage } from '../../src/worker/cacheSerialize'
import { MirrorCachedWorld, mirrorWorldData } from '../../src/worker/mirrorCachedWorld'
import { WorldMirror } from '../../src/worker/worldMirror'
import { BlockStateInterface } from '../../src/utils/BlockStateInterface'
import { BlockState } from '../../src/utils/BlockState'
import { BlockPos } from '../../src/api/utils/BlockPos'
import type { DimensionInfo } from '../../src/cache/DimensionInfo'
import type { ChunkSnapshot, LoadedChunkSource } from '../../src/utils/WorldView'

const dim: DimensionInfo = { name: 'overworld', logicalHeight: 384, minY: -64 }

function setBlock (snapshot: ChunkSnapshot, x: number, y: number, z: number, name: string): void {
  const index = ((y - snapshot.minY) * 256) + (z * 16) + x
  snapshot.states[index] = BlockState.fromName(name).stateId
}

describe('worker cache mirror', () => {
  it('rehydrates cached chunks from CacheChunkMessage and serves them through BlockStateInterface', () => {
    const snapshot: ChunkSnapshot = {
      chunkX: 0,
      chunkZ: 0,
      minY: -64,
      height: 384,
      states: new Uint16Array(256 * 384)
    }
    setBlock(snapshot, 5, 64, 5, 'stone')
    setBlock(snapshot, 6, 64, 6, 'water')
    setBlock(snapshot, 1, 64, 1, 'chest')

    const packed = ChunkPacker.packChunk(snapshot, dim)
    const message = chunkToCacheMessage(packed)
    expect(message.x).toBe(0)
    expect(message.z).toBe(0)
    expect(message.overviewStateIds.length).toBe(256)

    const mirror = new MirrorCachedWorld(dim)
    mirror.putChunk(message)

    const emptyLoaded: LoadedChunkSource = {
      minY: -64,
      height: 384,
      getState: () => null,
      hasChunk: () => false
    }
    const bsi = new BlockStateInterface(emptyLoaded, mirrorWorldData(mirror))
    expect(bsi.get0(5, 64, 5).getBlock().name).toBe('stone')
    expect(bsi.get0(6, 64, 6).getBlock().name).toBe('water')
    expect(bsi.get0(1, 64, 1).getBlock().name).toBe('chest')
    expect(bsi.worldContainsLoadedChunk(5, 5)).toBe(false)
    expect(bsi.isLoaded(5, 5)).toBe(true)
    expect(bsi.isLoaded(500, 500)).toBe(false)
  })

  it('exposes loaded chunk snapshots from WorldMirror for worker-side scanners', () => {
    const mirror = new WorldMirror(-64, 384)
    const states = new Uint16Array(256 * 384)
    states[((64 - -64) * 256) + (5 * 16) + 5] = BlockState.fromName('diamond_ore').stateId
    mirror.applyChunkLoad({ type: 'chunkLoad', chunkX: 0, chunkZ: 0, minY: -64, height: 384, states })
    const snapshot = mirror.getChunk(0, 0)
    expect(snapshot).not.toBeNull()
    expect(snapshot!.states).toBe(states)
    mirror.applyBlockUpdate({ type: 'blockUpdate', x: 5, y: 64, z: 5, stateId: BlockState.fromName('air').stateId })
    expect(mirror.getState(5, 64, 5)?.isAir()).toBe(true)
    expect(snapshot!.states[((64 - -64) * 256) + (5 * 16) + 5]).toBe(BlockState.fromName('air').stateId)
    mirror.applyChunkUnload({ type: 'chunkUnload', chunkX: 0, chunkZ: 0 })
    expect(mirror.getChunk(0, 0)).toBeNull()
  })

  it('iterates cached chunks in CachedRegion 32x32 grid order regardless of arrival order', () => {
    const mirror = new MirrorCachedWorld(dim)
    const chunk1: ChunkSnapshot = { chunkX: 1, chunkZ: 0, minY: -64, height: 384, states: new Uint16Array(256 * 384) }
    setBlock(chunk1, 6, 64, 0, 'chest')
    const chunk0: ChunkSnapshot = { chunkX: 0, chunkZ: 0, minY: -64, height: 384, states: new Uint16Array(256 * 384) }
    setBlock(chunk0, 10, 64, 0, 'chest')
    mirror.putChunk(chunkToCacheMessage(ChunkPacker.packChunk(chunk1, dim)))
    mirror.putChunk(chunkToCacheMessage(ChunkPacker.packChunk(chunk0, dim)))
    expect(mirror.getLocationsOf('chest', 64, 16, 0, 0)).toEqual([
      new BlockPos(10, 64, 0),
      new BlockPos(22, 64, 0)
    ])
  })

  it('drops chunks and regions on eviction and reports chunk/region counts', () => {
    const mirror = new MirrorCachedWorld(dim)
    const make = (chunkX: number, chunkZ: number): ChunkSnapshot => {
      const snapshot: ChunkSnapshot = { chunkX, chunkZ, minY: -64, height: 384, states: new Uint16Array(256 * 384) }
      setBlock(snapshot, 5, 64, 5, 'chest')
      return snapshot
    }
    mirror.putChunk(chunkToCacheMessage(ChunkPacker.packChunk(make(0, 0), dim)))
    mirror.putChunk(chunkToCacheMessage(ChunkPacker.packChunk(make(1, 0), dim)))
    mirror.putChunk(chunkToCacheMessage(ChunkPacker.packChunk(make(32, 0), dim)))
    expect(mirror.chunkCount).toBe(3)
    expect(mirror.regionCount).toBe(2)

    mirror.evictChunk(0, 0)
    expect(mirror.chunkCount).toBe(2)
    expect(mirror.getRegion(0, 0)!.isCached(16 + 5, 5)).toBe(true)
    mirror.evictRegion(0, 0)
    expect(mirror.chunkCount).toBe(1)
    expect(mirror.regionCount).toBe(1)
    expect(mirror.getLocationsOf('chest', 64, 0, 0, 2)).toEqual([new BlockPos(32 * 16 + 5, 64, 5)])
    mirror.evictChunk(32, 0)
    expect(mirror.chunkCount).toBe(0)
    expect(mirror.regionCount).toBe(0)
  })
})
