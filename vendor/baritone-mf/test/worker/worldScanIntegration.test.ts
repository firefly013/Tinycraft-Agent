// Real worker_threads integration test for the worker-backed world scan (scan role worker).
import { Worker } from 'node:worker_threads'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PathWorkerClient, type PathWorkerLike } from '../../src/worker/pathWorkerClient'
import { ChunkPacker } from '../../src/cache/ChunkPacker'
import { chunkToCacheMessage } from '../../src/worker/cacheSerialize'
import { BlockState } from '../../src/utils/BlockState'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import {
  FLAT_DIMENSION,
  FLAT_HEIGHT,
  FLAT_MIN_Y,
  makeChunkLoad,
  makeContextSnapshot
} from './pathWorkerFixtures'
import { bundleWorker, type BundledWorker } from './bundleWorker'
import type { ChunkSnapshot } from '../../src/utils/WorldView'
import type { PathWorkerInitData } from '../../src/worker/protocol'

const DIAMOND_ORE = BlockState.fromName('diamond_ore')
const CHEST = BlockState.fromName('chest')

function chunkWithBlocks (
  chunkX: number,
  chunkZ: number,
  height: number,
  blocks: Array<[number, number, number, BlockState]>
): ChunkSnapshot {
  const states = new Uint16Array(256 * height)
  const snapshot: ChunkSnapshot = { chunkX, chunkZ, minY: FLAT_MIN_Y, height, states }
  for (const [x, y, z, state] of blocks) {
    states[((y - FLAT_MIN_Y) * 256) + (z * 16) + x] = state.stateId
  }
  return snapshot
}

describe('real worker world scan integration', () => {
  let bundled: BundledWorker

  beforeAll(async () => {
    bundled = await bundleWorker('pathWorker')
  })

  afterAll(() => {
    bundled.cleanup()
  })

  function createRealWorker (data: PathWorkerInitData): PathWorkerLike {
    return new Worker(bundled.url, { workerData: data }) as unknown as PathWorkerLike
  }

  it('replays world mirror state into a real scan worker and returns cached + loaded locations', async () => {
    const client = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      createWorker: createRealWorker,
      createScanWorker: createRealWorker
    })
    try {
      client.chunkLoad(chunkWithBlocks(0, 0, FLAT_HEIGHT, [[5, 64, 5, DIAMOND_ORE]]))
      client.blockUpdate(6, 64, 6, DIAMOND_ORE.stateId)
      client.chunkLoad(chunkWithBlocks(1, 0, FLAT_HEIGHT, [[2, 64, 2, BlockState.fromName('stone')]]))
      const cacheSnapshot = chunkWithBlocks(2, 0, 384, [[5, 64, 3, CHEST]])
      client.cacheChunk(chunkToCacheMessage(ChunkPacker.packChunk(cacheSnapshot, {
        name: 'overworld',
        logicalHeight: 384,
        minY: FLAT_MIN_Y
      })))

      const context = makeContextSnapshot()
      context.player.position = [0.5, 64, 0.5]
      const outcome = await client.scan({
        filter: [
          { block: 'diamond_ore', stateIds: [DIAMOND_ORE.stateId] },
          { block: 'chest', stateIds: [CHEST.stateId] }
        ],
        max: 64,
        alreadyKnown: [],
        blacklist: [],
        dropped: [],
        context
      })
      expect(outcome.locations).toEqual([
        new BlockPos(5, 64, 5),
        new BlockPos(6, 64, 6),
        new BlockPos(37, 64, 3)
      ])
      expect(outcome.dropped).toEqual([])

      // Evicting the cached chunk removes it from the real scan worker too.
      client.cacheChunkEvict(2, 0)
      const afterEvict = await client.scan({
        filter: [
          { block: 'diamond_ore', stateIds: [DIAMOND_ORE.stateId] },
          { block: 'chest', stateIds: [CHEST.stateId] }
        ],
        max: 64,
        alreadyKnown: [],
        blacklist: [],
        dropped: [],
        context
      })
      expect(afterEvict.locations).toEqual([
        new BlockPos(5, 64, 5),
        new BlockPos(6, 64, 6)
      ])
    } finally {
      await client.terminate()
    }
  })

  it('serves scans on the scan worker while a real A* search occupies the path worker', async () => {
    const client = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      createWorker: createRealWorker,
      createScanWorker: createRealWorker
    })
    try {
      for (let x = -4; x <= 4; x++) {
        for (let z = -4; z <= 4; z++) {
          const snapshot = chunkWithBlocks(x, z, FLAT_HEIGHT, [
            [0, 70, 0, DIAMOND_ORE]
          ])
          // Flat stone floor at y=63 for pathing.
          for (let lz = 0; lz < 16; lz++) {
            for (let lx = 0; lx < 16; lx++) {
              snapshot.states[((63 - FLAT_MIN_Y) * 256) + (lz * 16) + lx] = BlockState.fromName('stone').stateId
            }
          }
          client.chunkLoad(snapshot)
        }
      }
      const context = makeContextSnapshot()
      context.player.position = [0.5, 64, 0.5]
      const search = client.search({
        start: { x: 0, y: 64, z: 0 },
        goal: new GoalBlock(60, 64, 60),
        context,
        previousPath: null,
        primaryTimeoutMS: 300,
        failureTimeoutMS: 300
      })
      const outcome = await client.scan({
        filter: [{ block: 'diamond_ore', stateIds: [DIAMOND_ORE.stateId] }],
        max: 64,
        alreadyKnown: [],
        blacklist: [],
        dropped: [],
        context
      })
      expect(outcome.locations.length).toBe(64)
      const searchResult = await search
      expect(['success', 'failure', 'cancelled']).toContain(searchResult.status)
    } finally {
      await client.terminate()
    }
  }, 15000)
})
