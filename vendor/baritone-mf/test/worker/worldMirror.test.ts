import { describe, expect, it } from 'vitest'
import { WorldMirror } from '../../src/worker/worldMirror'
import { MirrorCachedWorld } from '../../src/worker/mirrorCachedWorld'
import { createCalculationContext } from '../../src/worker/workerContext'
import { Settings } from '../../src/api/Settings'
import { BlockState } from '../../src/utils/BlockState'
import type { PathWorkerState } from '../../src/worker/workerContext'
import {
  FLAT_DIMENSION,
  FLAT_HEIGHT,
  FLAT_MIN_Y,
  flatFloor,
  makeChunkLoad,
  makeContextSnapshot
} from './pathWorkerFixtures'

const STONE = BlockState.fromName('stone')
const AIR = BlockState.fromName('air')

function loadChunk (mirror: WorldMirror, chunkX: number, chunkZ: number): Uint16Array {
  const minY = -64
  const height = 384
  const states = new Uint16Array(16 * 16 * height)
  states.fill(0)
  const index = ((64 - minY) * 256) + ((5 & 15) * 16) + (5 & 15)
  states[index] = STONE.stateId
  mirror.applyChunkLoad({ type: 'chunkLoad', chunkX, chunkZ, minY, height, states })
  return states
}

describe('WorldMirror', () => {
  it('serves states from loaded chunks and null from unloaded ones', () => {
    const mirror = new WorldMirror(-64, 384)
    loadChunk(mirror, 0, 0)
    expect(mirror.hasChunk(0, 0)).toBe(true)
    expect(mirror.hasChunk(1, 0)).toBe(false)
    expect(mirror.getState(5, 64, 5)).toBe(STONE)
    expect(mirror.getState(6, 64, 5)).toBe(AIR)
    expect(mirror.getState(5, 64, 21)).toBeNull() // chunk (1,0) not loaded
    expect(mirror.getState(5, -65, 5)).toBeNull()
  })

  it('applies block updates and chunk unloads', () => {
    const mirror = new WorldMirror(-64, 384)
    loadChunk(mirror, 0, 0)
    mirror.applyBlockUpdate({ type: 'blockUpdate', x: 6, y: 64, z: 5, stateId: STONE.stateId })
    expect(mirror.getState(6, 64, 5)).toBe(STONE)
    // updates outside loaded chunks are ignored
    mirror.applyBlockUpdate({ type: 'blockUpdate', x: 100, y: 64, z: 100, stateId: STONE.stateId })
    expect(mirror.getState(100, 64, 100)).toBeNull()
    mirror.applyChunkUnload({ type: 'chunkUnload', chunkX: 0, chunkZ: 0 })
    expect(mirror.hasChunk(0, 0)).toBe(false)
    expect(mirror.getState(5, 64, 5)).toBeNull()
    expect(mirror.loadedChunkCount).toBe(0)
  })

  it('increments revision on chunk load/unload and block updates', () => {
    const mirror = new WorldMirror(-64, 384)
    expect(mirror.revision).toBe(0)
    loadChunk(mirror, 0, 0)
    const afterLoad = mirror.revision
    expect(afterLoad).toBeGreaterThan(0)
    mirror.applyBlockUpdate({ type: 'blockUpdate', x: 6, y: 64, z: 5, stateId: STONE.stateId })
    const afterUpdate = mirror.revision
    expect(afterUpdate).toBeGreaterThan(afterLoad)
    mirror.applyChunkUnload({ type: 'chunkUnload', chunkX: 0, chunkZ: 0 })
    expect(mirror.revision).toBeGreaterThan(afterUpdate)
  })

  it('exposes combined loaded+cached revision through WorkerWorld CalculationContext breakGuardWorld', () => {
    const state: PathWorkerState = {
      mirror: new WorldMirror(FLAT_MIN_Y, FLAT_HEIGHT),
      cachedWorld: new MirrorCachedWorld(FLAT_DIMENSION),
      settings: new Settings()
    }
    const { context } = createCalculationContext({
      context: makeContextSnapshot(),
      dimension: FLAT_DIMENSION
    }, state)
    const initial = context.breakGuardWorld.revision
    expect(typeof initial).toBe('number')

    state.mirror.applyChunkLoad(makeChunkLoad(0, 0, flatFloor))
    const afterChunkLoad = context.breakGuardWorld.revision
    expect(afterChunkLoad).toBeGreaterThan(initial)
    expect(context.breakGuardWorld.getBlockState(0, 63, 0)?.getName()).toBe('stone')
    expect(context.breakGuardWorld.isLoaded(0, 0)).toBe(true)

    state.mirror.applyBlockUpdate({ type: 'blockUpdate', x: 0, y: 64, z: 0, stateId: STONE.stateId })
    const afterBlockUpdate = context.breakGuardWorld.revision
    expect(afterBlockUpdate).toBeGreaterThan(afterChunkLoad)

    // Cached-chunk mirror changes (put/evict) also invalidate the guard world revision.
    state.cachedWorld.evictRegion(0, 0)
    expect(context.breakGuardWorld.revision).toBeGreaterThan(afterBlockUpdate)
  })
})
