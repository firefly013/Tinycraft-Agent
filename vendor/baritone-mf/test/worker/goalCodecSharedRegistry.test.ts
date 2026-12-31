import { afterEach, describe, expect, it, vi } from 'vitest'

describe('shared goal codec registry', () => {
  afterEach(() => {
    vi.resetModules()
  })

  it('shares registrations between separate module instances in the same thread', async () => {
    vi.resetModules()
    const first = await import('../../src/api/pathing/goals/goalSupport')
    const type = 'SharedRegistryTestGoal'
    first.registerGoalCodec(type, json => {
      const x = json.x as number
      const y = json.y as number
      const z = json.z as number
      return {
        isInGoal: (px, py, pz) => px === x && py === y && pz === z,
        heuristic: (px, py, pz) => Math.abs(px - x) + Math.abs(py - y) + Math.abs(pz - z),
        toString: () => `SharedRegistryTestGoal{x=${x},y=${y},z=${z}}`,
        toJSON: () => ({ type, x, y, z })
      }
    })

    // A fresh module instance (like the worker bundle's own copy of goalSupport).
    vi.resetModules()
    const second = await import('../../src/api/pathing/goals/goalSupport')
    const goal = second.goalFromJSON({ type, x: 4, y: 64, z: -2 })
    expect(goal.isInGoal(4, 64, -2)).toBe(true)
    expect(goal.toJSON()).toEqual({ type, x: 4, y: 64, z: -2 })
  })

  it('makes a workerSetupModule registration visible to a freshly loaded worker module graph', async () => {
    vi.resetModules()
    const setup = await import('./setupGoalCodecFixture')

    // Simulate the built worker bundle's separate module copy.
    vi.resetModules()
    const goals = await import('../../src/api/pathing/goals/goalSupport')
    expect(goals.goalFromJSON({ type: setup.SETUP_GOAL_TYPE, x: 3, y: 64, z: 0 }).toJSON()).toEqual({
      type: setup.SETUP_GOAL_TYPE,
      x: 3,
      y: 64,
      z: 0
    })

    vi.resetModules()
    const { handleSearchRequest } = await import('../../src/worker/pathWorker')
    const { makeSearchMessage, makeWorkerState } = await import('./pathWorkerFixtures')
    const state = makeWorkerState([[-1, -1], [-1, 0], [0, -1], [0, 0]])
    const message = makeSearchMessage(1, [0, 64, 0], {
      isInGoal: () => false,
      heuristic: () => 0,
      toString: () => 'placeholder',
      toJSON: () => ({ type: setup.SETUP_GOAL_TYPE, x: 3, y: 64, z: 0 })
    })
    const result = handleSearchRequest(message, state)
    expect(result.status).toBe('success')
    expect(result.positions?.at(-1)).toEqual([3, 64, 0])
  })
})
