// Real worker_threads integration test: PackerClient + packerWorker + CachedWorld.
import { mkdtempSync, rmSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PackerClient, type PackerWorkerLike } from '../../src/worker/packerClient'
import { ChunkPacker } from '../../src/cache/ChunkPacker'
import { CachedWorld } from '../../src/cache/CachedWorld'
import { OVERWORLD, type DimensionInfo } from '../../src/cache/DimensionInfo'
import { Settings } from '../../src/api/Settings'
import { BlockState } from '../../src/utils/BlockState'
import type { ChunkSnapshot } from '../../src/utils/WorldView'
import { bundleWorker, type BundledWorker } from './bundleWorker'

const dim: DimensionInfo = OVERWORLD

function snapshotWith (chunkX: number, chunkZ: number, x: number, y: number, z: number, name: string): ChunkSnapshot {
  const height = 384
  const snapshot: ChunkSnapshot = {
    chunkX,
    chunkZ,
    minY: dim.minY,
    height,
    states: new Uint16Array(256 * height)
  }
  snapshot.states[((y - dim.minY) * 256) + (z * 16) + x] = BlockState.fromName(name).stateId
  return snapshot
}

describe('PackerClient real worker integration', () => {
  let bundled: BundledWorker

  beforeAll(async () => {
    bundled = await bundleWorker('packerWorker')
  })

  afterAll(() => {
    bundled.cleanup()
  })

  function realWorkerClient (settings?: Settings): PackerClient {
    return new PackerClient(
      dim,
      (dimension: DimensionInfo) => new Worker(bundled.url, { workerData: { dimension } }) as unknown as PackerWorkerLike,
      settings
    )
  }

  it('packs a snapshot on a real worker thread and matches ChunkPacker.packChunk byte-for-byte', async () => {
    const client = realWorkerClient()
    try {
      const snapshot = snapshotWith(0, 0, 5, 64, 5, 'chest')
      const message = await client.pack(snapshot)
      const direct = ChunkPacker.packChunk(snapshot, dim)
      expect(message.x).toBe(0)
      expect(message.z).toBe(0)
      expect(message.height).toBe(384)
      expect(Array.from(message.bytes)).toEqual(Array.from(direct.toByteArray()))
      expect(message.special.some(([name]) => name === 'chest')).toBe(true)
    } finally {
      await client.terminate()
    }
  })

  it('feeds packed chunks from a real PackerClient into CachedWorld, its listener and disk save', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'baritone-packer-integration-'))
    const client = realWorkerClient()
    const world = new CachedWorld(dir, dim, undefined, { packer: client })
    try {
      const seen: number[] = []
      world.setChunkListener(chunk => { seen.push(chunk.x) })
      world.queueForPacking(snapshotWith(0, 0, 5, 64, 6, 'chest'))
      expect(world.getCachedChunk(0, 0)).toBeNull()
      await world.whenIdle()
      expect(world.getLocationsOf('chest', 64, 0, 0, 2)).toHaveLength(1)
      expect(seen).toEqual([0])
      world.save()
    } finally {
      await client.terminate()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
