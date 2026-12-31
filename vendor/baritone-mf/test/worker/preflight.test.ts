import { describe, expect, it } from 'vitest'
import { PathWorkerClient, type PathPreflightOutcome, type PathWorkerLike } from '../../src/worker/pathWorkerClient'
import { handleSearchRequest } from '../../src/worker/pathWorker'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import type { Goal } from '../../src/api/pathing/goals/Goal'
import type { PathWorkerState } from '../../src/worker/pathWorker'
import type {
  MainToWorkerMessage,
  SearchRequestMessage,
  SearchResultMessage
} from '../../src/worker/protocol'
import {
  FLAT_DIMENSION,
  FLAT_HEIGHT,
  FLAT_MIN_Y,
  makeChunkLoad,
  makeContextSnapshot,
  makeWorkerState,
  STONE_ID
} from './pathWorkerFixtures'

const ROOM_CHUNKS: [number, number][] = [[-1, -1], [-1, 0], [0, -1], [0, 0]]

interface FakeHandle {
  worker: PathWorkerLike
  posted: MainToWorkerMessage[]
  emit: (value: unknown) => void
  setRunSearch: (value: boolean) => void
  pendingMessages: SearchRequestMessage[]
}

function makeFakeWorker (state: PathWorkerState, initialRunSearch = true): FakeHandle {
  let runSearch = initialRunSearch
  const listeners = new Map<string, ((arg: any) => void)[]>()
  const posted: MainToWorkerMessage[] = []
  const pendingMessages: SearchRequestMessage[] = []
  const emit = (value: unknown): void => {
    for (const listener of listeners.get('message') ?? []) listener(value)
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
          pendingMessages.push(message)
          if (!runSearch) return
          state.postMessage = progress => {
            if (progress.type === 'progress') queueMicrotask(() => emit(progress))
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
    terminate: async () => 0
  }
  return {
    worker,
    posted,
    emit,
    pendingMessages,
    setRunSearch: (value: boolean) => { runSearch = value }
  }
}

function makeClient (
  pathFake: FakeHandle,
  preFake: FakeHandle
): PathWorkerClient {
  return new PathWorkerClient({
    minY: FLAT_MIN_Y,
    height: FLAT_HEIGHT,
    dimension: FLAT_DIMENSION,
    createWorker: () => pathFake.worker,
    createPreflightWorker: () => preFake.worker
  })
}

function request (goal: Goal, overrides: Partial<{ primaryTimeoutMS: number; failureTimeoutMS: number }> = {}) {
  return {
    start: { x: 0, y: 64, z: 0 },
    goal,
    context: makeContextSnapshot(),
    previousPath: null,
    primaryTimeoutMS: overrides.primaryTimeoutMS ?? 5000,
    failureTimeoutMS: overrides.failureTimeoutMS ?? 5000
  }
}

const tick = async (): Promise<void> => {
  await new Promise(resolve => setImmediate(resolve))
}

describe('PathWorkerClient preflight', () => {
  it('computes a route read-only on a dedicated replay worker without disturbing an active path search', async () => {
    const pathState = makeWorkerState(ROOM_CHUNKS)
    const preState = makeWorkerState([])
    const pathFake = makeFakeWorker(pathState, false)
    const preFake = makeFakeWorker(preState, true)
    const client = makeClient(pathFake, preFake)

    client.chunkLoad(makeChunkLoad(0, 0, (_x, y) => (y === 63 ? STONE_ID : null)))

    const pathPending = client.search(request(new GoalBlock(4, 64, 0)))
    const pathSearchMessage = pathFake.pendingMessages[0]!
    expect(pathSearchMessage.type).toBe('search')

    const outcome = await client.preflight(request(new GoalBlock(3, 64, 0)))
    expect(outcome.status).toBe('success')
    expect(outcome.positions?.at(-1)).toEqual([3, 64, 0])
    expect(outcome.reachedGoal).toBe(true)
    expect(outcome.steps).not.toBeNull()

    // The active path search was never canceled or superseded.
    expect(Atomics.load(new Int32Array(pathSearchMessage.cancelBuffer!), 0)).toBe(0)
    expect(pathFake.pendingMessages).toHaveLength(1)
    expect(preFake.pendingMessages).toHaveLength(1)

    // Resolving the active path search still works.
    pathState.postMessage = undefined
    const pathResult: SearchResultMessage = {
      type: 'result',
      id: pathSearchMessage.id,
      status: 'success',
      positions: [[0, 64, 0], [1, 64, 0]],
      steps: [{
        move: 'TRAVERSE_EAST',
        kind: 'TRAVERSE',
        src: [0, 64, 0],
        dest: [1, 64, 0],
        cost: 1,
        calculatedWhileLoaded: true
      }],
      numNodesConsidered: 1
    }
    pathFake.emit(pathResult)
    await expect(pathPending).resolves.toMatchObject({ status: 'success' })
    await client.terminate()
  })

  it('distinguishes noPath, timeout and canceled outcomes', async () => {
    const pathFake = makeFakeWorker(makeWorkerState([]), true)
    const preFake = makeFakeWorker(makeWorkerState(ROOM_CHUNKS, () => null), true)
    const client = makeClient(pathFake, preFake)
    client.chunkLoad(makeChunkLoad(0, 0, () => null))

    // noPath: empty world, A* exhausts its reachable moves without finding a path.
    const noPath = await client.preflight(request(new GoalBlock(3, 64, 0)))
    expect(noPath.status).toBe('noPath')

    // Timeout (failureTimeoutMS=0 breaks out of A* before exhausting the open set).
    const timeout = await client.preflight(request(new GoalBlock(100, 64, 100), {
      primaryTimeoutMS: 0,
      failureTimeoutMS: 0
    }))
    expect(timeout.status).toBe('timeout')
    expect(timeout.positions).toBeNull()

    // Canceled before starting: does not post any search.
    const controller = new AbortController()
    controller.abort()
    const before = preFake.posted.filter(m => m.type === 'search').length
    const canceled = await client.preflight(request(new GoalBlock(3, 64, 0)), { signal: controller.signal })
    expect(canceled.status).toBe('canceled')
    expect(preFake.posted.filter(m => m.type === 'search')).toHaveLength(before)
    await client.terminate()
  })

  it('cancels an in-flight preflight search through the signal', async () => {
    const pathFake = makeFakeWorker(makeWorkerState([]), true)
    const preFake = makeFakeWorker(makeWorkerState(ROOM_CHUNKS), false)
    const client = makeClient(pathFake, preFake)
    client.chunkLoad(makeChunkLoad(0, 0, (_x, y) => (y === 63 ? STONE_ID : null)))

    const controller = new AbortController()
    const pending = client.preflight(request(new GoalBlock(3, 64, 0)), { signal: controller.signal })
    for (let i = 0; i < 20 && preFake.pendingMessages.length === 0; i++) {
      await tick()
    }
    const message = preFake.pendingMessages[0]
    expect(message).toBeDefined()
    controller.abort()
    const outcome = await pending
    expect(outcome.status).toBe('canceled')
    expect(Atomics.load(new Int32Array(message!.cancelBuffer!), 0)).toBe(1)
    await client.terminate()
  })

  it('replays mirror snapshot updates to the preflight worker between calls', async () => {
    const pathFake = makeFakeWorker(makeWorkerState([]), true)
    const preState = makeWorkerState([])
    const preFake = makeFakeWorker(preState, true)
    const client = makeClient(pathFake, preFake)
    client.chunkLoad(makeChunkLoad(0, 0, (x, y, z) => (y === 63 && x === 0 && z === 0 ? STONE_ID : null)))

    const before = await client.preflight(request(new GoalBlock(1, 64, 0)))
    expect(before.status).toBe('noPath')

    // Build a single-block platform at (0,63,0) then remove the goal support -> still noPath;
    // restore it with a block update -> next preflight sees the new snapshot and succeeds.
    client.blockUpdate(1, 63, 0, STONE_ID)
    const connected = await client.preflight(request(new GoalBlock(1, 64, 0)))
    expect(connected.status).toBe('success')
    client.blockUpdate(1, 63, 0, 0)
    const removed = await client.preflight(request(new GoalBlock(1, 64, 0)))
    expect(removed.status).toBe('noPath')
    await client.terminate()
  })

  it('validates outcomes do not report exceptions as noPath', async () => {
    const pathFake = makeFakeWorker(makeWorkerState([]), true)
    const preFake = makeFakeWorker(makeWorkerState(ROOM_CHUNKS), false)
    const client = makeClient(pathFake, preFake)
    client.chunkLoad(makeChunkLoad(0, 0, (_x, y) => (y === 63 ? STONE_ID : null)))
    const pending = client.preflight(request(new GoalBlock(3, 64, 0)))
    for (let i = 0; i < 20 && preFake.pendingMessages.length === 0; i++) {
      await tick()
    }
    const message = preFake.pendingMessages[0]!
    preFake.emit({
      type: 'result',
      id: message.id,
      status: 'exception',
      positions: null,
      steps: null,
      numNodesConsidered: 0,
      error: 'boom'
    } satisfies SearchResultMessage)
    const outcome: PathPreflightOutcome = await pending
    expect(outcome.status).toBe('error')
    expect(outcome.error).toContain('boom')
    await client.terminate()
  })
})
