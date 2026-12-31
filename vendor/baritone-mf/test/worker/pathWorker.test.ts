import { describe, expect, it } from 'vitest'
import { handleSearchRequest } from '../../src/worker/pathWorker'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import { Settings } from '../../src/api/Settings'
import { Moves } from '../../src/pathing/movement/Moves'
import type { SearchProgressMessage } from '../../src/worker/protocol'
import {
  AIR_ID,
  FLOOR_Y,
  STONE_ID,
  emptyPlayerSnapshot,
  loadFlatChunks,
  makeContextSnapshot,
  makeSearchMessage,
  makeWorkerState
} from './pathWorkerFixtures'

const ROOM_CHUNKS: [number, number][] = [[-1, -1], [-1, 0], [0, -1], [0, 0]]
const CORRIDOR_CHUNKS: [number, number][] = [[-1, 0], [0, 0], [1, 0]]

describe('handleSearchRequest', () => {
  it('finds a path across a flat floor and reports positions, steps and costs', () => {
    const state = makeWorkerState(ROOM_CHUNKS)
    const result = handleSearchRequest(makeSearchMessage(1, [0, 64, 0], new GoalBlock(3, 64, 0)), state)

    expect(result.type).toBe('result')
    expect(result.id).toBe(1)
    expect(result.status).toBe('success')
    expect(result.error).toBeUndefined()
    expect(result.numNodesConsidered).toBeGreaterThan(0)
    expect(result.positions?.[0]).toEqual([0, 64, 0])
    expect(result.positions?.at(-1)).toEqual([3, 64, 0])
    expect(result.steps).not.toBeNull()
    expect(result.steps!.length).toBe(result.positions!.length - 1)
    for (let i = 0; i < result.steps!.length; i++) {
      const step = result.steps![i]!
      expect(Moves.byName(step.move)).not.toBeNull()
      expect(step.src).toEqual(result.positions![i])
      expect(step.dest).toEqual(result.positions![i + 1])
      expect(Number.isFinite(step.cost)).toBe(true)
      expect(step.cost).toBeGreaterThan(0)
      expect(step.kind).toBe('TRAVERSE')
      expect(step.calculatedWhileLoaded).toBe(true)
    }
  })

  it('returns failure when the goal cannot be reached', () => {
    const state = makeWorkerState([[0, 0]], () => null)
    const result = handleSearchRequest(makeSearchMessage(2, [5, 64, 5], new GoalBlock(9, 64, 5)), state)

    expect(result.status).toBe('failure')
    expect(result.positions).toBeNull()
    expect(result.steps).toBeNull()
    expect(result.numNodesConsidered).toBeGreaterThan(0)
  })

  it('returns cancelled when the shared cancel flag is already set', () => {
    const state = makeWorkerState(ROOM_CHUNKS)
    const cancelBuffer = new SharedArrayBuffer(4)
    Atomics.store(new Int32Array(cancelBuffer), 0, 1)

    const result = handleSearchRequest(
      makeSearchMessage(3, [0, 64, 0], new GoalBlock(3, 64, 0), { cancelBuffer }),
      state
    )

    expect(result.status).toBe('cancelled')
    expect(result.positions).toBeNull()
    expect(result.steps).toBeNull()
  })

  it('posts progress during a long search and cancels when the flag is set from progress', () => {
    const progress: SearchProgressMessage[] = []
    const cancelBuffer = new SharedArrayBuffer(4)
    const state = makeWorkerState(CORRIDOR_CHUNKS, undefined, message => {
      if (message.type === 'progress') {
        progress.push(message)
        Atomics.store(new Int32Array(cancelBuffer), 0, 1)
      }
    })

    const context = makeContextSnapshot()
    // Food level 6 disables sprinting so the search explores enough nodes to emit progress.
    context.player.foodLevel = 6
    const result = handleSearchRequest(
      makeSearchMessage(4, [0, 64, 8], new GoalBlock(30, 64, 8), {
        cancelBuffer,
        context,
        primaryTimeoutMS: 10_000,
        failureTimeoutMS: 10_000
      }),
      state
    )

    expect(progress.length).toBeGreaterThan(0)
    expect(progress[0]!.id).toBe(4)
    expect(progress[0]!.steps).toEqual([])
    expect(progress[0]!.positions.length).toBeGreaterThan(0)
    expect(result.status).toBe('cancelled')
  })

  it('applies world updates between searches and sees them on the next search', () => {
    const state = makeWorkerState(ROOM_CHUNKS)
    const first = handleSearchRequest(makeSearchMessage(1, [0, 64, 0], new GoalBlock(3, 64, 0)), state)
    expect(first.status).toBe('success')

    // Removing the floor under the goal cell makes GoalBlock(1, 64, 0) unreachable without throwaway blocks.
    state.mirror.applyBlockUpdate({
      type: 'blockUpdate',
      x: 1,
      y: FLOOR_Y,
      z: 0,
      stateId: AIR_ID
    })
    const second = handleSearchRequest(makeSearchMessage(2, [0, 64, 0], new GoalBlock(1, 64, 0)), state)
    expect(second.status).toBe('failure')

    for (const [chunkX, chunkZ] of ROOM_CHUNKS) {
      state.mirror.applyChunkUnload({ type: 'chunkUnload', chunkX, chunkZ })
    }
    const unloaded = handleSearchRequest(makeSearchMessage(3, [0, 64, 0], new GoalBlock(1, 64, 0)), state)
    expect(unloaded.status).toBe('failure')

    loadFlatChunks(state, ROOM_CHUNKS)
    const reloaded = handleSearchRequest(makeSearchMessage(4, [0, 64, 0], new GoalBlock(1, 64, 0)), state)
    expect(reloaded.status).toBe('success')
  })

  it('reads the player food level from the snapshot into sprint cost', () => {
    const state = makeWorkerState(ROOM_CHUNKS)
    const fed = handleSearchRequest(makeSearchMessage(1, [0, 64, 0], new GoalBlock(3, 64, 0)), state)

    const hungryContext = makeContextSnapshot()
    hungryContext.player.foodLevel = 6
    const hungry = handleSearchRequest(
      makeSearchMessage(2, [0, 64, 0], new GoalBlock(3, 64, 0), { context: hungryContext }),
      state
    )

    expect(fed.status).toBe('success')
    expect(hungry.status).toBe('success')
    expect(fed.steps![0]!.cost).toBeLessThan(hungry.steps![0]!.cost)
  })

  it('bridges a one block gap when the snapshot inventory carries a throwaway block', () => {
    const gapFloor = (x: number, y: number, _z: number): number | null => {
      if (y !== FLOOR_Y) return null
      return x === 0 || x === 2 ? STONE_ID : null
    }
    const state = makeWorkerState([[0, 0]], gapFloor)
    const withoutBlocks = handleSearchRequest(makeSearchMessage(1, [0, 64, 0], new GoalBlock(2, 64, 0)), state)
    expect(withoutBlocks.status).toBe('failure')

    const context = makeContextSnapshot()
    context.player.inventory.items[0] = { type: 1, name: 'dirt', count: 10 }
    const withBlocks = handleSearchRequest(
      makeSearchMessage(2, [0, 64, 0], new GoalBlock(2, 64, 0), { context }),
      state
    )
    expect(withBlocks.status).toBe('success')
    expect(withBlocks.positions?.at(-1)).toEqual([2, 64, 0])
  })

  it('skips a nearly broken tool when itemSaver is enabled via snapshot durability', () => {
    const corridor = (x: number, y: number, z: number): number | null => {
      if (x < 0 || x > 2 || z < -1 || z > 1) return null
      if (y === FLOOR_Y) return STONE_ID
      if (y === 66) return STONE_ID
      if (y === 64 || y === 65) {
        if (z === -1 || z === 1) return STONE_ID
        if (x === 1 && z === 0) return STONE_ID
      }
      return null
    }
    const state = makeWorkerState([[0, 0]], corridor)

    const searchWithTool = (damage: number, itemSaver: boolean) => {
      const settings = new Settings()
      settings.itemSaver.value = itemSaver
      const player = emptyPlayerSnapshot()
      player.inventory.items[0] = {
        type: 1,
        name: 'diamond_pickaxe',
        count: 1,
        damage,
        maxDamage: 1561
      }
      return handleSearchRequest(
        makeSearchMessage(1, [0, 64, 0], new GoalBlock(2, 64, 0), {
          context: makeContextSnapshot(settings, player)
        }),
        state
      )
    }
    const totalCost = (result: ReturnType<typeof handleSearchRequest>): number =>
      result.steps?.reduce((sum, step) => sum + step.cost, 0) ?? 0

    const wornUnsaved = searchWithTool(1555, false)
    const wornSaved = searchWithTool(1555, true)
    const freshSaved = searchWithTool(0, true)

    expect(wornUnsaved.status).toBe('success')
    expect(wornSaved.status).toBe('success')
    expect(freshSaved.status).toBe('success')
    const unsavedCost = totalCost(wornUnsaved)
    const savedCost = totalCost(wornSaved)
    const freshCost = totalCost(freshSaved)
    expect(savedCost).toBeGreaterThan(unsavedCost * 2)
    expect(freshCost).toBeCloseTo(unsavedCost, 5)
  })

  it('returns an exception result for an unknown goal payload', () => {
    const state = makeWorkerState(ROOM_CHUNKS)
    const message = makeSearchMessage(9, [0, 64, 0], new GoalBlock(3, 64, 0))
    message.goal = { type: 'NoSuchGoal' }

    const result = handleSearchRequest(message, state)

    expect(result.status).toBe('exception')
    expect(result.positions).toBeNull()
    expect(result.steps).toBeNull()
    expect(result.error).toContain('Unknown goal type')
  })

  it('handles a previousPath for favoring without verification', () => {
    const state = makeWorkerState(ROOM_CHUNKS)
    const result = handleSearchRequest(
      makeSearchMessage(10, [0, 64, 0], new GoalBlock(3, 64, 0), {
        previousPath: [[0, 64, 0], [1, 64, 0], [2, 64, 0], [3, 64, 0]]
      }),
      state
    )
    expect(result.status).toBe('success')
    expect(result.positions?.at(-1)).toEqual([3, 64, 0])
  })

  it('reports the concrete movement kind for dynamic moves from the worker snapshot', () => {
    const stepDown = (x: number, y: number, _z: number): number | null => {
      if (y === FLOOR_Y && x <= 0) return STONE_ID
      if (y === FLOOR_Y - 1 && x >= 1) return STONE_ID
      return null
    }
    const state = makeWorkerState([[0, 0]], stepDown)
    const result = handleSearchRequest(makeSearchMessage(1, [0, 64, 0], new GoalBlock(2, 63, 0)), state)
    expect(result.status).toBe('success')
    const descend = result.steps!.find(step => step.move.startsWith('DESCEND_'))
    expect(descend).toBeDefined()
    expect(['DESCEND', 'FALL']).toContain(descend!.kind)
    expect(descend!.src).toEqual([0, 64, 0])
    expect(descend!.dest[1]).toBeLessThan(64)
  })

  it('applies spawner avoidance inputs to the worker Favoring', () => {
    const settings = new Settings()
    settings.avoidance.value = true
    settings.mobSpawnerAvoidanceCoefficient.value = 10
    settings.mobSpawnerAvoidanceRadius.value = 2
    settings.mobAvoidanceCoefficient.value = 1.0
    const context = makeContextSnapshot(settings)
    const state = makeWorkerState(ROOM_CHUNKS)
    const baseline = handleSearchRequest(
      makeSearchMessage(1, [0, 64, 0], new GoalBlock(6, 64, 0), { context }),
      state
    )
    const avoided = handleSearchRequest(
      makeSearchMessage(2, [0, 64, 0], new GoalBlock(6, 64, 0), {
        context,
        avoidance: { spawners: [[3, 64, 0]], entities: [] }
      }),
      state
    )
    expect(baseline.status).toBe('success')
    expect(avoided.status).toBe('success')
    const cost = (result: ReturnType<typeof handleSearchRequest>): number =>
      result.steps!.reduce((sum, step) => sum + step.cost, 0)
    const rerouted = avoided.positions!.some(([, , z]) => z !== 0)
    expect(cost(avoided) > cost(baseline) || rerouted).toBe(true)
    expect(avoided.positions!.at(-1)).toEqual([6, 64, 0])
  })

  it('applies entity avoidance inputs and filters endermen via creepy metadata', () => {
    const settings = new Settings()
    settings.avoidance.value = true
    settings.mobSpawnerAvoidanceCoefficient.value = 1.0
    settings.mobAvoidanceCoefficient.value = 10
    settings.mobAvoidanceRadius.value = 2
    const context = makeContextSnapshot(settings)
    const state = makeWorkerState(ROOM_CHUNKS)
    const cost = (result: ReturnType<typeof handleSearchRequest>): number =>
      result.steps!.reduce((sum, step) => sum + step.cost, 0)
    const baseline = handleSearchRequest(
      makeSearchMessage(1, [0, 64, 0], new GoalBlock(6, 64, 0), { context }),
      state
    )
    const zombie = {
      name: 'zombie',
      type: 'minecraft:zombie',
      category: 'Hostile mobs',
      mob: true,
      living: true,
      alive: true,
      creepy: null,
      x: 3,
      y: 64,
      z: 0
    }
    const avoided = handleSearchRequest(
      makeSearchMessage(2, [0, 64, 0], new GoalBlock(6, 64, 0), {
        context,
        avoidance: { spawners: [], entities: [zombie] }
      }),
      state
    )
    expect(avoided.status).toBe('success')
    expect(cost(avoided) > cost(baseline) || avoided.positions!.some(([, , z]) => z !== 0)).toBe(true)

    // Not-creepy enderman is excluded (same as a baseline search).
    const calmEnderman = handleSearchRequest(
      makeSearchMessage(3, [0, 64, 0], new GoalBlock(6, 64, 0), {
        context,
        avoidance: {
          spawners: [],
          entities: [{ ...zombie, name: 'enderman', type: 'minecraft:enderman', creepy: false }]
        }
      }),
      state
    )
    expect(cost(calmEnderman)).toBeCloseTo(cost(baseline), 5)
  })

})
