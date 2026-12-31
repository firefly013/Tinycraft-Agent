// End-to-end production wiring test: Baritone plugin + real path/scan worker + async packer +
// MineProcess worker-backed rescan.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createBaritonePlugin, getBaritone } from '../../src/mineflayer/plugin'
import { asBot, createFakeBot } from '../mineflayer/fakeBot'
import { PathWorkerClient, type PathWorkerLike } from '../../src/worker/pathWorkerClient'
import { InlineChunkPacker } from '../../src/worker/inlinePacker'
import { BlockState } from '../../src/utils/BlockState'
import { BlockOptionalMeta } from '../../src/api/utils/BlockOptionalMeta'
import type { ChunkSnapshot } from '../../src/utils/WorldView'
import { OVERWORLD } from '../../src/cache/DimensionInfo'
import { bundleWorker, type BundledWorker } from './bundleWorker'
import type { PathWorkerInitData } from '../../src/worker/protocol'

const DIAMOND_ORE_ID = BlockState.fromName('diamond_ore').stateId

describe('production scan wiring integration', () => {
  let bundled: BundledWorker

  beforeAll(async () => {
    bundled = await bundleWorker('pathWorker')
  })

  afterAll(() => {
    bundled.cleanup()
  })

  it('MineProcess on Baritone scans via the real worker, mirroring loaded chunks and packed cache', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'baritone-scan-process-'))
    const bot = createFakeBot({ loadedChunks: [] })
    bot.entity.position.set(0.5, 64, 0.5)
    const plugin = createBaritonePlugin({ dataDir: dir, logger: () => {} })
    plugin(asBot(bot), {} as never)
    const baritone = getBaritone(asBot(bot))
    const client = new PathWorkerClient({
      minY: OVERWORLD.minY,
      height: 384,
      dimension: OVERWORLD,
      createWorker: (data: PathWorkerInitData) => new Worker(bundled.url, { workerData: data }) as unknown as PathWorkerLike,
      createScanWorker: (data: PathWorkerInitData) => new Worker(bundled.url, { workerData: data }) as unknown as PathWorkerLike
    })
    baritone.pathWorker = client
    const world = baritone.getWorldProvider().getCurrentWorld()!
    world.cache.setPacker(new InlineChunkPacker(world.dimension))

    try {
      bot.setBlockState(5, 64, 5, DIAMOND_ORE_ID)
      bot.addChunk(0, 0)
      bot.emit('chunkColumnLoad', { x: 0, z: 0 })

      const mine = baritone.getMineProcess()
      mine.mineByName('diamond_ore')
      let found = false
      const deadline = Date.now() + 5000
      while (Date.now() < deadline && !found) {
        await new Promise(resolve => setTimeout(resolve, 5))
        const cmd = mine.onTick(false, true)
        if (cmd?.goal?.isInGoal(5, 64, 5) === true) {
          found = true
        }
      }
      expect(found).toBe(true)
    } finally {
      bot.emit('end', 'cleanup')
      await client.terminate()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('GetToBlock resolves a tracked block packed into the cache through the real scan worker', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'baritone-scan-process-'))
    const bot = createFakeBot({ loadedChunks: [] })
    const plugin = createBaritonePlugin({ dataDir: dir, logger: () => {} })
    plugin(asBot(bot), {} as never)
    const baritone = getBaritone(asBot(bot))
    const client = new PathWorkerClient({
      minY: OVERWORLD.minY,
      height: 384,
      dimension: OVERWORLD,
      createWorker: (data: PathWorkerInitData) => new Worker(bundled.url, { workerData: data }) as unknown as PathWorkerLike,
      createScanWorker: (data: PathWorkerInitData) => new Worker(bundled.url, { workerData: data }) as unknown as PathWorkerLike
    })
    baritone.pathWorker = client
    const world = baritone.getWorldProvider().getCurrentWorld()!
    world.cache.setPacker(new InlineChunkPacker(world.dimension))

    try {
      const states = new Uint16Array(256 * 384)
      states[((64 - -64) * 256) + (3 * 16) + 5] = BlockState.fromName('chest').stateId
      const snapshot: ChunkSnapshot = { chunkX: 2, chunkZ: 0, minY: -64, height: 384, states }
      world.cache.queueForPacking(snapshot)

      const getTo = baritone.getGetToBlockProcess()
      getTo.getToBlock(new BlockOptionalMeta('chest'))
      let found = false
      const deadline = Date.now() + 5000
      while (Date.now() < deadline && !found) {
        await new Promise(resolve => setTimeout(resolve, 5))
        const cmd = getTo.onTick(false, true)
        if (cmd.goal?.isInGoal(38, 64, 3) === true) {
          found = true
        }
      }
      expect(found).toBe(true)
      expect(getTo.displayName0()).toContain('1 known locations')
    } finally {
      bot.emit('end', 'cleanup')
      await client.terminate()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
