// Real worker_threads integration for the read-only preflight API (dedicated replay worker).
import { Worker } from 'node:worker_threads'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PathWorkerClient, type PathWorkerLike } from '../../src/worker/pathWorkerClient'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import {
  FLAT_DIMENSION,
  FLAT_HEIGHT,
  FLAT_MIN_Y,
  STONE_ID,
  makeChunkLoad,
  makeContextSnapshot
} from './pathWorkerFixtures'
import { bundleWorker, type BundledWorker } from './bundleWorker'
import type { PathWorkerInitData } from '../../src/worker/protocol'

describe('real worker preflight integration', () => {
  let bundled: BundledWorker

  beforeAll(async () => {
    bundled = await bundleWorker('pathWorker')
  })

  afterAll(() => {
    bundled.cleanup()
  })

  function realWorker (data: PathWorkerInitData): PathWorkerLike {
    return new Worker(bundled.url, { workerData: data }) as unknown as PathWorkerLike
  }

  it('computes a path on the dedicated preflight worker using the replayed world mirror', async () => {
    const client = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      createWorker: realWorker
    })
    try {
      client.chunkLoad(makeChunkLoad(0, 0, (_x, y) => (y === 63 ? STONE_ID : null)))
      const outcome = await client.preflight({
        start: { x: 0, y: 64, z: 0 },
        goal: new GoalBlock(3, 64, 0),
        context: makeContextSnapshot(),
        previousPath: null,
        primaryTimeoutMS: 5000,
        failureTimeoutMS: 5000
      })
      expect(outcome.status).toBe('success')
      expect(outcome.positions?.at(-1)).toEqual([3, 64, 0])
      expect(outcome.reachedGoal).toBe(true)
      expect(outcome.steps?.length).toBeGreaterThan(0)
    } finally {
      await client.terminate()
    }
  })
})
