import { describe, expect, it } from 'vitest'
import { Chunk } from '../../../src/process/elytra/pathfinder/Chunk'
import { Dimension } from '../../../src/process/elytra/pathfinder/NetherPathfinder'
import {
  createElytraWorkerState,
  handleElytraWorkerMessage,
  type ElytraWorkerState
} from '../../../src/process/elytra/elytraWorker'
import type { ElytraWorkerToMainMessage } from '../../../src/process/elytra/elytraProtocol'

function makeState (cancelBuffer?: SharedArrayBuffer): { state: ElytraWorkerState; messages: ElytraWorkerToMainMessage[] } {
  const messages: ElytraWorkerToMainMessage[] = []
  const state = createElytraWorkerState({
    seed: 146008555100680,
    cacheDir: null,
    dimension: Dimension.NETHER,
    maxHeight: 128,
    minY: 0,
    ...(cancelBuffer === undefined ? {} : { cancelBuffer })
  })
  state.post = message => messages.push(message)
  return { state, messages }
}

describe('elytraWorker', () => {
  it('packs chunk bytes, applies block updates and culls chunks', () => {
    const { state, messages } = makeState()
    const chunk = new Chunk()
    chunk.setBlock(5, 64, 5, true)
    handleElytraWorkerMessage({
      type: 'chunkPacked',
      chunkX: 2,
      chunkZ: 2,
      bytes: chunk.toBytes()
    }, state)
    expect(state.pathfinder.hasChunk(2, 2)).toBe(true)
    expect(state.pathfinder.hasChunkFromCaller(2, 2)).toBe(true)
    expect(state.pathfinder.getChunk(2, 2)!.isSolid(5, 64, 5)).toBe(true)

    handleElytraWorkerMessage({
      type: 'blockUpdate',
      chunkX: 2,
      chunkZ: 2,
      x: 5,
      y: 64,
      z: 5,
      solid: false
    }, state)
    expect(state.pathfinder.getChunk(2, 2)!.isSolid(5, 64, 5)).toBe(false)

    // Unknown chunk block updates are ignored (upstream getChunk == null).
    handleElytraWorkerMessage({
      type: 'blockUpdate',
      chunkX: 4,
      chunkZ: 4,
      x: 1,
      y: 64,
      z: 1,
      solid: true
    }, state)
    expect(state.pathfinder.hasChunk(4, 4)).toBe(false)

    handleElytraWorkerMessage({
      type: 'cacheCull',
      chunkX: 0,
      chunkZ: 0,
      maxDistanceBlocks: 16
    }, state)
    expect(state.pathfinder.hasChunk(2, 2)).toBe(false)
    expect(messages).toEqual([])
  })

  it('runs a path search over supplied air chunks and replies with the segment', { timeout: 30_000 }, () => {
    const { state, messages } = makeState()
    const air = new Chunk().toBytes()
    handleElytraWorkerMessage({ type: 'chunkPacked', chunkX: 0, chunkZ: 0, bytes: air }, state)
    handleElytraWorkerMessage({ type: 'chunkPacked', chunkX: 1, chunkZ: 0, bytes: air }, state)

    handleElytraWorkerMessage({
      type: 'pathFind',
      id: 7,
      x1: 5,
      y1: 64,
      z1: 5,
      x2: 12,
      y2: 64,
      z2: 5,
      atLeastX4: false,
      refine: false,
      failTimeoutInMillis: 10_000,
      defaultAirElseGenerate: true,
      fakeChunkCost: 8.0
    }, state)

    expect(messages).toHaveLength(1)
    const result = messages[0]!
    expect(result.type).toBe('pathFindResult')
    if (result.type !== 'pathFindResult') throw new Error('unreachable')
    expect(result.id).toBe(7)
    expect(result.error).toBeUndefined()
    expect(result.segment).not.toBeNull()
    expect(result.segment!.blocks.length).toBeGreaterThan(0)
    expect(result.segment!.finished).toBe(true)
  })

  it('honours the shared cancel buffer and clears it after the search', { timeout: 30_000 }, () => {
    const cancelBuffer = new SharedArrayBuffer(4)
    const flag = new Int32Array(cancelBuffer)
    Atomics.store(flag, 0, 1)
    const { state, messages } = makeState(cancelBuffer)

    handleElytraWorkerMessage({
      type: 'pathFind',
      id: 9,
      x1: 0,
      y1: 60,
      z1: 0,
      x2: 100_000,
      y2: 60,
      z2: 0,
      atLeastX4: true,
      refine: false,
      failTimeoutInMillis: 10_000,
      defaultAirElseGenerate: false,
      fakeChunkCost: 8.0
    }, state)

    const results = messages.filter(m => m.type === 'pathFindResult')
    expect(results).toHaveLength(1)
    const result = results[0]!
    if (result.type !== 'pathFindResult') throw new Error('unreachable')
    expect(result.segment).toBeNull()
    expect(Atomics.load(flag, 0)).toBe(0)
  })

  it('reports errors in the result message instead of throwing', () => {
    const { state, messages } = makeState()
    handleElytraWorkerMessage({
      type: 'pathFind',
      id: 3,
      x1: 0,
      y1: -5,
      z1: 0,
      x2: 10,
      y2: 60,
      z2: 0,
      atLeastX4: false,
      refine: false,
      failTimeoutInMillis: 100,
      defaultAirElseGenerate: true,
      fakeChunkCost: 8.0
    }, state)
    const result = messages[0]!
    if (result.type !== 'pathFindResult') throw new Error('unreachable')
    expect(result.segment).toBeNull()
    expect(result.error).toContain('Invalid y1 or y2')
  })
})
