import { describe, expect, it } from 'vitest'
import { WorldMirror } from '../../src/worker/worldMirror'
import { BlockState } from '../../src/utils/BlockState'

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
})
