import { describe, expect, it } from 'vitest'
import { PathWorkerClient, type PathWorkerLike } from '../../src/worker/pathWorkerClient'
import { handleSearchRequest } from '../../src/worker/pathWorker'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import type { Goal } from '../../src/api/pathing/goals/Goal'
import type { PathWorkerState } from '../../src/worker/pathWorker'
import type {
  BlockCoord,
  CacheChunkMessage,
  MainToWorkerMessage,
  PathStepDescriptor,
  PathWorkerInitData,
  SearchRequestMessage
} from '../../src/worker/protocol'
import {
  FLAT_DIMENSION,
  FLAT_HEIGHT,
  FLAT_MIN_Y,
  flatFloor,
  loadFlatChunks,
  makeChunkLoad,
  makeContextSnapshot,
  makeWorkerState
} from './pathWorkerFixtures'

const ROOM_CHUNKS: [number, number][] = [[-1, -1], [-1, 0], [0, -1], [0, 0]]
const CORRIDOR_CHUNKS: [number, number][] = [[-1, 0], [0, 0], [1, 0]]

interface FakeWorker {
  worker: PathWorkerLike
  posted: MainToWorkerMessage[]
  emit: (value: unknown) => void
  emitEvent: (event: string, arg: unknown) => void
  terminated: () => boolean
}

function makeFakeWorker (state: PathWorkerState, options: { runSearch?: boolean } = {}): FakeWorker {
  const runSearch = options.runSearch ?? true
  const listeners = new Map<string, ((arg: any) => void)[]>()
  const posted: MainToWorkerMessage[] = []
  let terminated = false
  const emit = (value: unknown): void => {
    for (const listener of listeners.get('message') ?? []) {
      listener(value)
    }
  }
  const emitEvent = (event: string, arg: unknown): void => {
    for (const listener of listeners.get(event) ?? []) {
      listener(arg)
    }
  }
  const worker: PathWorkerLike = {
    postMessage: (raw: unknown) => {
      const message = raw as MainToWorkerMessage
      posted.push(message)
      switch (message.type) {
        case 'chunkLoad':
          state.mirror.applyChunkLoad(message)
          return
        case 'chunkUnload':
          state.mirror.applyChunkUnload(message)
          return
        case 'blockUpdate':
          state.mirror.applyBlockUpdate(message)
          return
        case 'cacheChunk':
          state.cachedWorld.putChunk(message)
          return
        case 'search': {
          if (!runSearch) return
          state.postMessage = progress => {
            if (progress.type === 'progress') {
              queueMicrotask(() => emit(progress))
            }
          }
          const result = handleSearchRequest(message, state)
          queueMicrotask(() => emit(result))
          return
        }
        case 'cancel':
          return
      }
    },
    on: (event: string, listener: (arg: any) => void) => {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return worker
    },
    terminate: async () => {
      terminated = true
      return 0
    }
  }
  return { worker, posted, emit, emitEvent, terminated: () => terminated }
}

function makeClient (fake: FakeWorker, overrides: Partial<{ workerSetupModule: string }> = {}): PathWorkerClient {
  return new PathWorkerClient({
    minY: FLAT_MIN_Y,
    height: FLAT_HEIGHT,
    dimension: FLAT_DIMENSION,
    ...overrides,
    createWorker: () => fake.worker
  })
}

function request (goal: Goal, overrides: Partial<{
  start: { x: number; y: number; z: number }
  context: ReturnType<typeof makeContextSnapshot>
  previousPath: { x: number; y: number; z: number }[] | null
  primaryTimeoutMS: number
  failureTimeoutMS: number
}> = {}) {
  return {
    start: overrides.start ?? { x: 0, y: 64, z: 0 },
    goal,
    context: overrides.context ?? makeContextSnapshot(),
    previousPath: overrides.previousPath ?? null,
    primaryTimeoutMS: overrides.primaryTimeoutMS ?? 5000,
    failureTimeoutMS: overrides.failureTimeoutMS ?? 5000
  }
}

describe('PathWorkerClient', () => {
  it('passes init data including workerSetupModule to createWorker', async () => {
    const fake = makeFakeWorker(makeWorkerState([]))
    let received: PathWorkerInitData | null = null
    const client = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      workerSetupModule: '/tmp/workerSetup.mjs',
      createWorker: data => {
        received = data
        return fake.worker
      }
    })
    client.chunkUnload(0, 0)
    expect(received).toEqual({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      workerSetupModule: '/tmp/workerSetup.mjs'
    })
    await client.terminate()
  })

  it('forwards chunkLoad, blockUpdate, chunkUnload and cacheChunk messages', async () => {
    const state = makeWorkerState([])
    const fake = makeFakeWorker(state)
    const client = makeClient(fake)
    const cacheMessage: CacheChunkMessage = {
      type: 'cacheChunk',
      x: 0,
      z: 0,
      height: FLAT_HEIGHT,
      bytes: new Uint8Array(0),
      overviewStateIds: new Uint16Array(256),
      special: [],
      cacheTimestamp: 1
    }

    client.chunkLoad(makeChunkLoad(0, 0, flatFloor))
    expect(state.mirror.hasChunk(0, 0)).toBe(true)
    client.blockUpdate(1, 63, 0, 0)
    client.chunkUnload(0, 0)
    client.cacheChunk(cacheMessage)

    expect(fake.posted.map(m => m.type)).toEqual(['chunkLoad', 'blockUpdate', 'chunkUnload', 'cacheChunk'])
    expect(fake.posted[0]).toMatchObject({ chunkX: 0, chunkZ: 0, minY: FLAT_MIN_Y, height: FLAT_HEIGHT })
    expect(fake.posted[1]).toMatchObject({ x: 1, y: 63, z: 0, stateId: 0 })
    expect(fake.posted[3]).toBe(cacheMessage)
    expect(state.mirror.hasChunk(0, 0)).toBe(false)
    await client.terminate()
  })

  it('runs a search through the worker, serializes the goal and returns steps with cost', async () => {
    const state = makeWorkerState(ROOM_CHUNKS)
    const fake = makeFakeWorker(state)
    const client = makeClient(fake)

    const outcome = await client.search(request(new GoalBlock(3, 64, 0), {
      previousPath: [{ x: 0, y: 64, z: 0 }, { x: 1, y: 64, z: 0 }]
    }))

    expect(outcome.status).toBe('success')
    expect(outcome.positions?.[0]).toEqual([0, 64, 0])
    expect(outcome.positions?.at(-1)).toEqual([3, 64, 0])
    expect(outcome.steps!.length).toBe(outcome.positions!.length - 1)
    expect(outcome.numNodesConsidered).toBeGreaterThan(0)
    expect(outcome.error).toBeUndefined()
    for (const step of outcome.steps!) {
      expect(typeof step.cost).toBe('number')
      expect(step.cost).toBeGreaterThan(0)
    }

    const message = fake.posted.find(m => m.type === 'search') as SearchRequestMessage
    expect(message.goal).toEqual({ type: 'GoalBlock', x: 3, y: 64, z: 0 })
    expect(message.start).toEqual([0, 64, 0])
    expect(message.previousPath).toEqual([[0, 64, 0], [1, 64, 0]])
    expect(message.dimension).toEqual(FLAT_DIMENSION)
    expect(message.cancelBuffer).toBeInstanceOf(SharedArrayBuffer)
    await client.terminate()
  })

  it('forwards throttled progress messages to onProgress', async () => {
    const state = makeWorkerState(CORRIDOR_CHUNKS)
    const fake = makeFakeWorker(state)
    const client = makeClient(fake)
    const progress: { positions: BlockCoord[]; steps: PathStepDescriptor[] }[] = []

    const context = makeContextSnapshot()
    // Food level 6 disables sprinting so the search explores enough nodes to emit progress.
    context.player.foodLevel = 6
    const outcome = await client.search(
      request(new GoalBlock(30, 64, 8), {
        start: { x: 0, y: 64, z: 8 },
        context,
        primaryTimeoutMS: 10_000,
        failureTimeoutMS: 10_000
      }),
      { onProgress: p => progress.push(p) }
    )

    expect(outcome.status).toBe('success')
    expect(progress.length).toBeGreaterThan(0)
    expect(progress[0]!.steps).toEqual([])
    expect(progress[0]!.positions.length).toBeGreaterThan(0)
    await client.terminate()
  })

  it('sets the active search cancel flag and the worker returns cancelled', async () => {
    const state = makeWorkerState(ROOM_CHUNKS)
    const fake = makeFakeWorker(state, { runSearch: false })
    const client = makeClient(fake)

    const pending = client.search(request(new GoalBlock(3, 64, 0)))
    const message = fake.posted[0] as SearchRequestMessage
    expect(message.type).toBe('search')
    client.cancel()

    expect(Atomics.load(new Int32Array(message.cancelBuffer!), 0)).toBe(1)
    fake.emit(handleSearchRequest(message, state))
    const outcome = await pending
    expect(outcome.status).toBe('cancelled')
    expect(outcome.positions).toBeNull()
    expect(outcome.steps).toBeNull()

    // cancel with no active search is a no-op
    client.cancel()
    await client.terminate()
  })

  it('rejects the previous promise when a new search supersedes a pending one', async () => {
    const state = makeWorkerState(ROOM_CHUNKS)
    const fake = makeFakeWorker(state, { runSearch: false })
    const client = makeClient(fake)

    const first = client.search(request(new GoalBlock(3, 64, 0)))
    const second = client.search(request(new GoalBlock(2, 64, 0)))
    await expect(first).rejects.toThrow('superseded')

    const firstMessage = fake.posted[0] as SearchRequestMessage
    const secondMessage = fake.posted[1] as SearchRequestMessage
    expect(Atomics.load(new Int32Array(firstMessage.cancelBuffer!), 0)).toBe(1)

    fake.emit(handleSearchRequest(secondMessage, state))
    const outcome = await second
    expect(outcome.status).toBe('success')
    expect(outcome.positions?.at(-1)).toEqual([2, 64, 0])
    await client.terminate()
  })

  it('propagates goal serialization errors without posting a request', async () => {
    const fake = makeFakeWorker(makeWorkerState(ROOM_CHUNKS))
    const client = makeClient(fake)
    const badGoal = {
      isInGoal: () => false,
      heuristic: () => 0,
      toString: () => 'bad',
      toJSON: () => {
        throw new Error('bad goal json')
      }
    } as Goal

    await expect(client.search(request(badGoal))).rejects.toThrow('bad goal json')
    expect(fake.posted).toHaveLength(0)
    await client.terminate()
  })

  it('rejects the active search and records a fatal error when the worker fails before ready', async () => {
    const state = makeWorkerState(ROOM_CHUNKS)
    const errorFake = makeFakeWorker(state, { runSearch: false })
    const errorClient = makeClient(errorFake)
    const errorPromise = errorClient.search(request(new GoalBlock(3, 64, 0)))
    errorFake.emitEvent('error', new Error('worker crashed'))
    await expect(errorPromise).rejects.toThrow('worker crashed')
    expect(errorClient.getFatalError()).toBe('worker crashed')
    await errorClient.terminate()

    const exitFake = makeFakeWorker(state, { runSearch: false })
    const exitClient = makeClient(exitFake)
    const exitPromise = exitClient.search(request(new GoalBlock(3, 64, 0)))
    exitFake.emitEvent('exit', 2)
    await expect(exitPromise).rejects.toThrow('path worker exited with code 2')
    expect(exitClient.getFatalError()).toBe('path worker exited with code 2')
    await exitClient.terminate()
  })

  it('latches a fatal initialization error and does not respawn the worker on further searches', async () => {
    const state = makeWorkerState(ROOM_CHUNKS)
    const fake = makeFakeWorker(state, { runSearch: false })
    let created = 0
    const client = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      createWorker: () => {
        created++
        return fake.worker
      }
    })
    expect(client.getFatalError()).toBeNull()
    const pending = client.search(request(new GoalBlock(3, 64, 0)))
    fake.emitEvent('error', new Error('setup module import failed'))
    await expect(pending).rejects.toThrow('setup module import failed')
    expect(client.getFatalError()).toBe('setup module import failed')
    expect(client.getLastWorkerError()).toBeNull()

    await expect(client.search(request(new GoalBlock(3, 64, 0)))).rejects.toThrow('setup module import failed')
    expect(created).toBe(1)
    // World mirror updates after a fatal failure are ignored without throwing or respawning.
    expect(() => client.chunkLoad(makeChunkLoad(0, 0, flatFloor))).not.toThrow()
    expect(created).toBe(1)
    await client.terminate()
  })

  it('records createWorker throws as a fatal initialization error', async () => {
    const client = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      createWorker: () => {
        throw new Error('cannot spawn worker')
      }
    })
    await expect(client.search(request(new GoalBlock(3, 64, 0)))).rejects.toThrow('cannot spawn worker')
    expect(client.getFatalError()).toBe('cannot spawn worker')
    await client.terminate()
  })

  it('creates a fresh worker after a post-ready worker error and clears the recoverable error on ready', async () => {
    const state = makeWorkerState(ROOM_CHUNKS)
    const first = makeFakeWorker(state, { runSearch: false })
    const second = makeFakeWorker(state, { runSearch: false })
    let created = 0
    const client = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      createWorker: () => {
        created++
        return created === 1 ? first.worker : second.worker
      }
    })
    const pending = client.search(request(new GoalBlock(3, 64, 0)))
    first.emit({ type: 'ready' })
    expect(client.getFatalError()).toBeNull()
    expect(client.getLastWorkerError()).toBeNull()
    first.emitEvent('error', new Error('worker crashed'))
    await expect(pending).rejects.toThrow('worker crashed')
    expect(client.getFatalError()).toBeNull()
    expect(client.getLastWorkerError()).toBe('worker crashed')

    const nextSearch = client.search(request(new GoalBlock(3, 64, 0)))
    expect(created).toBe(2)
    second.emit({ type: 'ready' })
    expect(client.getLastWorkerError()).toBeNull()
    second.emit(handleSearchRequest((second.posted.at(-1) as SearchRequestMessage), state))
    const outcome = await nextSearch
    expect(outcome.status).toBe('success')
    expect(created).toBe(2)
    expect(client.getFatalError()).toBeNull()
    await client.terminate()
  })

  it('rejects a pending search and terminates the worker', async () => {
    const fake = makeFakeWorker(makeWorkerState(ROOM_CHUNKS), { runSearch: false })
    const client = makeClient(fake)
    const pending = client.search(request(new GoalBlock(3, 64, 0)))
    await client.terminate()
    await expect(pending).rejects.toThrow('terminated')
    expect(fake.terminated()).toBe(true)
  })

  it('lets a fake worker emit progress and resolves by matching request id', async () => {
    const fake = makeFakeWorker(makeWorkerState(ROOM_CHUNKS), { runSearch: false })
    const client = makeClient(fake)
    const onProgress: { positions: BlockCoord[]; steps: PathStepDescriptor[] }[] = []
    const pending = client.search(request(new GoalBlock(3, 64, 0)), { onProgress: p => onProgress.push(p) })
    const message = fake.posted[0] as SearchRequestMessage
    fake.emit({ type: 'progress', id: message.id - 1, positions: [[9, 9, 9]], steps: [] })
    fake.emit({ type: 'progress', id: message.id, positions: [[1, 64, 0]], steps: [] })
    fake.emit({
      type: 'result',
      id: message.id,
      status: 'success',
      positions: [[0, 64, 0], [1, 64, 0]],
      steps: [],
      numNodesConsidered: 4
    })
    const outcome = await pending
    expect(onProgress).toHaveLength(1)
    expect(onProgress[0]!.positions).toEqual([[1, 64, 0]])
    expect(outcome.numNodesConsidered).toBe(4)
    await client.terminate()
  })
})
