// Ported from Baritone (LGPL-3.0): src/test/java/baritone/process/elytra/pathfinder/PathFindTest.java
import { Worker } from 'node:worker_threads'
import { describe, expect, it } from 'vitest'
import { NetherPathfinder, type Dimension } from '../../../../src/process/elytra/pathfinder/NetherPathfinder'
import { PathSegment } from '../../../../src/process/elytra/pathfinder/PathSegment'
import * as Oracle from './oracle'

describe('PathFind', () => {
  const NETHER = NetherPathfinder.Dimension.NETHER

  it('straightThroughAirWhenNothingIsKnown', () => {
    const ctx = new NetherPathfinder(1, null, NETHER, 128)
    const segment = ctx.pathFind(0, 60, 0, 500, 60, 0, true, false, 10000, true, 8.0)
    expect(segment).not.toBeNull()
    expect(segment!.finished).toBe(true)
    expect(segment!.blocks.length).toBeGreaterThanOrEqual(2)
    let lastX = Number.MIN_SAFE_INTEGER
    for (const packed of segment!.blocks) {
      const x = packed.getX()
      expect(x > lastX, 'x goes forward').toBe(true)
      lastX = x
      expect(Math.abs(packed.getZ())).toBeLessThanOrEqual(16)
      expect(Math.abs(packed.getY() - 60)).toBeLessThanOrEqual(16)
    }
    expect(Math.abs(lastX - 500)).toBeLessThanOrEqual(16)
  })

  it('refiningAStraightPathLeavesItsEnds', () => {
    // refining raytraces in generate mode, so the chunks have to be known and empty for the rays to pass
    const ctx = new NetherPathfinder(1, null, NETHER, 128)
    for (let x = -1; x <= 32; x++) {
      for (let z = -1; z <= 1; z++) ctx.allocateAndInsertChunk(x, z)
    }
    const segment = ctx.pathFind(0, 60, 0, 500, 60, 0, true, true, 10000, true, 8.0)
    expect(segment).not.toBeNull()
    expect(segment!.finished).toBe(true)
    expect(segment!.blocks.length, `refined to ${segment!.blocks.length} points`).toBeLessThanOrEqual(3)
  })

  it('givesUpAfterAHundredUnknownChunks', () => {
    const ctx = new NetherPathfinder(1, null, NETHER, 128)
    const segment = ctx.pathFind(0, 60, 0, 20000, 60, 0, true, false, 10000, true, 8.0)
    expect(segment).not.toBeNull()
    expect(segment!.finished).toBe(false)
    expect(segment!.blocks[segment!.blocks.length - 1]!.getX()).toBeGreaterThan(100)
  })

  it('reachesTheGoalOverRealTerrain', () => {
    const ctx = Oracle.generatedWorld(24)
    const segment = ctx.pathFind(20, 60, 20, 340, 60, 200, true, false, 10000, true, 8.0)
    expect(segment).not.toBeNull()
    expect(segment!.finished).toBe(true)
    // every point of the path is in air
    for (const packed of segment!.blocks) {
      const x = packed.getX()
      const y = packed.getY()
      const z = packed.getZ()
      expect(
        ctx.getChunkOrDefault(x >> 4, z >> 4, true).isSolid(x & 15, y, z & 15),
        `path goes through a block at ${x},${y},${z}`
      ).toBe(false)
    }
  })

  it('generatesTerrainWhenAskedTo', () => {
    const ctx = new NetherPathfinder(Oracle.SEED, null, NETHER, 128)
    const segment = ctx.pathFind(20, 60, 20, 300, 60, 20, true, false, 10000, false, 1.0)
    expect(segment).not.toBeNull()
    expect(segment!.finished).toBe(true)
    expect(ctx.chunkCount(), 'generated chunks along the way').toBeGreaterThan(20)
    expect(ctx.hasChunkFromCaller(1, 1)).toBe(false)
  })

  it('cancelStopsARunningSearch', async () => {
    const ctx = new NetherPathfinder(Oracle.SEED, null, NETHER, 128)
    const cancelFlag = (ctx as unknown as { cancelFlag: Int32Array }).cancelFlag
    expect(Atomics.load(cancelFlag, 0), 'not cancelled before').toBe(0)
    // In Java a Thread runs pathFind while the test thread sleeps 150 ms and calls ctx.cancel().
    // Here pathFind is synchronous, so a worker thread sets the same shared atomic flag that
    // ctx.cancel() sets, at the same moment the Java test would call cancel().
    const worker = new Worker(
      `const { parentPort, workerData } = require('node:worker_threads');
       setTimeout(() => {
         Atomics.store(new Int32Array(workerData.flag), 0, 1);
         parentPort.postMessage('cancelled');
       }, 150);`,
      { eval: true, workerData: { flag: cancelFlag.buffer } }
    )
    try {
      const t0 = Date.now()
      const result: PathSegment | null = ctx.pathFind(0, 50, 0, 100000, 50, 0, true, false, 0, false, 1.0)
      const elapsed = Date.now() - t0
      expect(result).toBeNull()
      expect(elapsed, `returned ${elapsed} ms after the start`).toBeLessThan(1000)
      // The search that was stopped clears the flag as it returns, so this cancel is the first
      // one again. It used to be cleared at the start of the next search instead, which dropped a
      // cancel that arrived while that search was still queued -- see CancelTest.
      expect(ctx.cancel(), 'the cancelled search cleared the flag on its way out').toBe(false)
    } finally {
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 1000)
        worker.once('message', () => { clearTimeout(timer); resolve() })
        worker.once('error', () => { clearTimeout(timer); resolve() })
      })
      await worker.terminate()
    }
  })

  it('aSearchThatCannotFinishReturnsWhatItHasAfterHalfASecond', () => {
    const ctx = new NetherPathfinder(Oracle.SEED, null, NETHER, 128)
    const t0 = Date.now()
    const segment = ctx.pathFind(0, 50, 0, 100000, 50, 0, true, false, 0, false, 1.0)
    const ms = Date.now() - t0
    expect(segment).not.toBeNull()
    expect(segment!.finished).toBe(false)
    expect(ms >= 500 && ms < 5000, `took ${ms} ms`).toBe(true)
    expect(segment!.blocks[segment!.blocks.length - 1]!.getX()).toBeGreaterThan(50)
  })

  it('rejectsBadArguments', () => {
    const ctx = new NetherPathfinder(1, null, NETHER, 128)
    expect(() => ctx.pathFind(0, -1, 0, 10, 60, 0, true, false, 0, true, 1.0)).toThrow()
    expect(() => new NetherPathfinder(1, null, NETHER, 500)).toThrow()
    expect(() => new NetherPathfinder(1, null, null as unknown as Dimension, 128)).toThrow()
  })
})
