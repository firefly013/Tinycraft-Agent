// Real worker_threads integration: workerSetupModule registers the break guard used by A*.
import { Worker } from 'node:worker_threads'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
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

function corridorChunk () {
  return makeChunkLoad(0, 0, (x, y, z) => {
    if (y === 63) return STONE_ID
    if (y !== 64 && y !== 65) return null
    if ((z === -1 || z === 1) && x >= 0 && x <= 3) return STONE_ID
    if (x === 3 && z >= -1 && z <= 1) return STONE_ID
    if (x === 1 && z === 0) return STONE_ID
    return null
  })
}

function searchRequest () {
  return {
    start: { x: 0, y: 64, z: 0 },
    goal: new GoalBlock(2, 64, 0),
    context: makeContextSnapshot(),
    previousPath: null,
    primaryTimeoutMS: 5000,
    failureTimeoutMS: 5000
  }
}

describe('path worker break guard via workerSetupModule', () => {
  let bundled: BundledWorker
  let setupDir: string
  let setupUrl: string

  beforeAll(async () => {
    bundled = await bundleWorker('pathWorker')
    setupDir = mkdtempSync(join(tmpdir(), 'baritone-guard-setup-'))
    const setupFile = join(setupDir, 'guardSetup.mjs')
    writeFileSync(
      setupFile,
      "globalThis[Symbol.for('baritone-mf.breakGuard')] = () => false\n",
      'utf8'
    )
    setupUrl = pathToFileURL(setupFile).href
  })

  afterAll(() => {
    bundled.cleanup()
    rmSync(setupDir, { recursive: true, force: true })
  })

  function realWorker (data: PathWorkerInitData): PathWorkerLike {
    return new Worker(bundled.url, { workerData: data }) as unknown as PathWorkerLike
  }

  it('applies a guard registered by the worker setup module during A*', async () => {
    const withoutGuard = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      createWorker: realWorker
    })
    const withGuard = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      workerSetupModule: setupUrl,
      createWorker: realWorker
    })
    try {
      withoutGuard.chunkLoad(corridorChunk())
      withGuard.chunkLoad(corridorChunk())

      const baseline = await withoutGuard.search(searchRequest())
      expect(baseline.status).toBe('success')

      const guarded = await withGuard.search(searchRequest())
      expect(guarded.status).toBe('failure')
      expect(guarded.failureReason).toBe('exhausted')
    } finally {
      await withoutGuard.terminate()
      await withGuard.terminate()
    }
  })
})
