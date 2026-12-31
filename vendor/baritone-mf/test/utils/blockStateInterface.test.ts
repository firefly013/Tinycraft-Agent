import { describe, expect, it } from 'vitest'
import { BlockStateInterface } from '../../src/utils/BlockStateInterface'
import { BlockState } from '../../src/utils/BlockState'
import type { LoadedChunkSource } from '../../src/utils/WorldView'
import type { IWorldData } from '../../src/api/cache/IWorldData'
import type { ICachedRegion } from '../../src/api/cache/ICachedRegion'
import type { ICachedWorld } from '../../src/api/cache/ICachedWorld'
import type { IWaypointCollection } from '../../src/api/cache/IWaypointCollection'

class FakeLoadedChunkSource implements LoadedChunkSource {
  readonly minY = -64
  readonly height = 384
  constructor (private readonly states: Map<string, BlockState>) {}

  getState (x: number, y: number, z: number): BlockState | null {
    if ((x >> 4) !== 0 || (z >> 4) !== 0) return null
    return this.states.get(`${x},${y},${z}`) ?? BlockState.fromName('air')
  }

  hasChunk (chunkX: number, chunkZ: number): boolean {
    return chunkX === 0 && chunkZ === 0
  }
}

function fakeWorldData (region: ICachedRegion | null): IWorldData {
  const cachedWorld: ICachedWorld = {
    getRegion: () => region,
    queueForPacking: () => {},
    isCached: () => region !== null,
    getLocationsOf: () => [],
    reloadAllFromDisk: () => {},
    save: () => {}
  }
  const waypoints: IWaypointCollection = {
    addWaypoint: () => {},
    removeWaypoint: () => {},
    getMostRecentByTag: () => null,
    getByTag: () => new Set(),
    getAllWaypoints: () => new Set()
  }
  return {
    getCachedWorld: () => cachedWorld,
    getWaypoints: () => waypoints
  }
}

describe('BlockStateInterface', () => {
  const stone = BlockState.fromName('stone')
  const cobble = BlockState.fromName('cobblestone')

  it('reads loaded chunks before the cached world', () => {
    const loaded = new FakeLoadedChunkSource(new Map([['5,64,5', stone]]))
    const region: ICachedRegion = {
      getBlock: () => cobble,
      getBlockPos: () => cobble,
      isCached: () => true,
      getX: () => 0,
      getZ: () => 0
    }
    const bsi = new BlockStateInterface(loaded, fakeWorldData(region))
    expect(bsi.get0(5, 64, 5)).toBe(stone)
    // unloaded coordinates fall back to the cached region
    expect(bsi.get0(100, 64, 100)).toBe(cobble)
  })

  it('returns air when neither loaded nor cached', () => {
    const loaded = new FakeLoadedChunkSource(new Map())
    const bsi = new BlockStateInterface(loaded, fakeWorldData(null))
    expect(bsi.get0(5, 64, 5).isAir()).toBe(true)
    expect(bsi.get0(100, 64, 100).isAir()).toBe(true)
  })

  it('returns air outside the vertical range', () => {
    const loaded = new FakeLoadedChunkSource(new Map())
    const bsi = new BlockStateInterface(loaded, fakeWorldData(null))
    expect(bsi.get0(5, -65, 5).isAir()).toBe(true)
    expect(bsi.get0(5, 320, 5).isAir()).toBe(true)
  })

  it('reports loaded chunks and cached regions', () => {
    const loaded = new FakeLoadedChunkSource(new Map())
    const region: ICachedRegion = {
      getBlock: () => null,
      getBlockPos: () => null,
      isCached: (x, z) => x === 1 && z === 1,
      getX: () => 1,
      getZ: () => 0
    }
    const bsi = new BlockStateInterface(loaded, fakeWorldData(region))
    expect(bsi.worldContainsLoadedChunk(5, 5)).toBe(true)
    expect(bsi.worldContainsLoadedChunk(100, 100)).toBe(false)
    expect(bsi.isLoaded(5, 5)).toBe(true)
    // region (1,0): blocks x 512..1023, z 0..511 -> cached at local (1,1) => (513, 1)
    expect(bsi.isLoaded(513, 1)).toBe(true)
    expect(bsi.isLoaded(100, 100)).toBe(false)
  })

  it('keeps lookups consistent across claimCache/releaseCache', () => {
    const loaded = new FakeLoadedChunkSource(new Map([['5,64,5', stone]]))
    const bsi = new BlockStateInterface(loaded, fakeWorldData(null))
    const before = bsi.get0(5, 64, 5)
    bsi.claimCache()
    expect(bsi.get0(5, 64, 5)).toBe(before)
    expect(bsi.get0(5, 64, 5)).toBe(before)
    bsi.releaseCache()
    expect(bsi.get0(5, 64, 5)).toBe(before)
  })
})
