import { describe, expect, it } from 'vitest'
import { handlePackRequest } from '../../src/worker/packerWorker'
import { PackerClient, type PackerWorkerLike } from '../../src/worker/packerClient'
import { ChunkPacker } from '../../src/cache/ChunkPacker'
import { Settings } from '../../src/api/Settings'
import { BlockState } from '../../src/utils/BlockState'
import type { DimensionInfo } from '../../src/cache/DimensionInfo'
import type { ChunkSnapshot } from '../../src/utils/WorldView'
import type { PackRequestMessage } from '../../src/worker/protocol'

const dim: DimensionInfo = { name: 'overworld', logicalHeight: 384, minY: -64 }

function makeSnapshot (): ChunkSnapshot {
  const snapshot: ChunkSnapshot = { chunkX: 0, chunkZ: 0, minY: -64, height: 384, states: new Uint16Array(256 * 384) }
  const index = ((64 - -64) * 256) + (5 * 16) + 5
  snapshot.states[index] = BlockState.fromName('dirt').stateId
  return snapshot
}

describe('packerWorker.handlePackRequest', () => {
  it('packs a snapshot and returns the same serialized chunk as the main thread path', () => {
    const snapshot = makeSnapshot()
    const message = handlePackRequest({ type: 'pack', id: 7, snapshot }, dim)
    expect(message.x).toBe(0)
    expect(message.z).toBe(0)
    expect(message.height).toBe(384)
    expect(message.overviewStateIds.length).toBe(256)
    // matches a direct ChunkPacker pack's byte payload
    const direct = ChunkPacker.packChunk(snapshot, dim)
    expect(Array.from(message.bytes)).toEqual(Array.from(direct.toByteArray()))
  })
})

describe('PackerClient', () => {
  function makeFakeWorker () {
    const listeners = new Map<string, ((arg: any) => void)[]>()
    const posted: any[] = []
    const worker: PackerWorkerLike = {
      postMessage: (value: unknown) => {
        posted.push(value)
        const request = value as PackRequestMessage
        const result = handlePackRequest(request, dim)
        queueMicrotask(() => {
          for (const listener of listeners.get('message') ?? []) {
            listener({ type: 'packed', id: request.id, message: result })
          }
        })
      },
      on: (event: string, listener: (arg: any) => void) => {
        const list = listeners.get(event) ?? []
        list.push(listener)
        listeners.set(event, list)
        return worker
      },
      terminate: async () => 0
    }
    return { worker, posted, listeners }
  }

  it('packs snapshots through the worker and resolves by request id', async () => {
    const fake = makeFakeWorker()
    const client = new PackerClient(dim, () => fake.worker)
    const message = await client.pack(makeSnapshot())
    expect(message.x).toBe(0)
    expect(fake.posted).toHaveLength(1)
    expect(fake.posted[0].type).toBe('pack')
    await client.terminate()
  })

  it('threads settings through PackRequestMessage to ChunkPacker', async () => {
    const settings = new Settings()
    settings.allowWalkOnMagmaBlocks.value = true
    const snapshot: ChunkSnapshot = {
      chunkX: 0,
      chunkZ: 0,
      minY: -64,
      height: 384,
      states: new Uint16Array(256 * 384)
    }
    const set = (x: number, y: number, z: number, name: string): void => {
      snapshot.states[((y + 64) * 256) + (z * 16) + x] = BlockState.fromName(name).stateId
    }
    set(5, 64, 5, 'magma_block')
    set(5, 65, 5, 'stone')

    const fake = makeFakeWorker()
    const client = new PackerClient(dim, () => fake.worker, settings)
    const message = await client.pack(snapshot)
    const direct = ChunkPacker.packChunk(snapshot, dim, settings)
    expect(fake.posted[0].settings.allowWalkOnMagmaBlocks).toBe(true)
    expect(Array.from(message.bytes)).toEqual(Array.from(direct.toByteArray()))
    await client.terminate()
  })

  it('rejects packs after terminate instead of respawning the worker', async () => {
    const fake = makeFakeWorker()
    const client = new PackerClient(dim, () => fake.worker)
    await client.terminate()
    await expect(client.pack(makeSnapshot())).rejects.toThrow('packer client terminated')
    expect(fake.posted).toHaveLength(0)
  })

  it('rejects pending packs when the worker exits', async () => {
    const listeners = new Map<string, ((arg: any) => void)[]>()
    const worker: PackerWorkerLike = {
      postMessage: () => {},
      on: (event: string, listener: (arg: any) => void) => {
        const list = listeners.get(event) ?? []
        list.push(listener)
        listeners.set(event, list)
        return worker
      },
      terminate: async () => 0
    }
    const client = new PackerClient(dim, () => worker)
    const promise = client.pack(makeSnapshot())
    for (const listener of listeners.get('exit') ?? []) listener(1)
    await expect(promise).rejects.toThrow('packer worker exited')
  })
})
