// Real worker_threads integration: fatal initialization errors (bad workerSetupModule / startup
// crash) are exposed through getFatalError() and are not retried forever.
import { Worker } from 'node:worker_threads'
import { mkdtempSync, rmSync } from 'node:fs'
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
  flatFloor,
  makeChunkLoad,
  makeContextSnapshot
} from './pathWorkerFixtures'
import { bundleWorker, type BundledWorker } from './bundleWorker'
import type { PathWorkerInitData } from '../../src/worker/protocol'

function searchRequest () {
  return {
    start: { x: 0, y: 64, z: 0 },
    goal: new GoalBlock(1, 64, 0),
    context: makeContextSnapshot(),
    previousPath: null,
    primaryTimeoutMS: 5000,
    failureTimeoutMS: 5000
  }
}

describe('path worker fatal initialization', () => {
  let bundled: BundledWorker
  let dir: string

  beforeAll(async () => {
    bundled = await bundleWorker('pathWorker')
    dir = mkdtempSync(join(tmpdir(), 'baritone-worker-fatal-'))
  })

  afterAll(() => {
    bundled.cleanup()
    rmSync(dir, { recursive: true, force: true })
  })

  function realWorker (data: PathWorkerInitData): PathWorkerLike {
    return new Worker(bundled.url, { workerData: data }) as unknown as PathWorkerLike
  }

  it('exposes fatal error when workerSetupModule import fails and does not respawn', async () => {
    let created = 0
    const missing = pathToFileURL(join(dir, 'does-not-exist.mjs')).href
    const client = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      workerSetupModule: missing,
      createWorker: data => {
        created++
        return realWorker(data)
      }
    })
    try {
      client.chunkLoad(makeChunkLoad(0, 0, flatFloor))
      await expect(client.search(searchRequest())).rejects.toThrow()
      const fatal = client.getFatalError()
      expect(fatal).not.toBeNull()
      expect(fatal).not.toBe('')
      expect(client.getLastWorkerError()).toBeNull()
      expect(created).toBe(1)

      // Subsequent searches fail fast with the latched fatal error; no new worker is spawned.
      await expect(client.search(searchRequest())).rejects.toThrow(fatal!)
      expect(created).toBe(1)
    } finally {
      await client.terminate()
    }
  })

  it('reports no fatal error after a healthy real worker reports ready', async () => {
    const client = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      createWorker: realWorker
    })
    try {
      client.chunkLoad(makeChunkLoad(0, 0, flatFloor))
      const outcome = await client.search(searchRequest())
      expect(outcome.status).toBe('success')
      expect(client.getFatalError()).toBeNull()
      expect(client.getLastWorkerError()).toBeNull()
    } finally {
      await client.terminate()
    }
  })
})
