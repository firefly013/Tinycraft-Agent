import { describe, expect, it, vi } from 'vitest'
import { Settings } from '../../src/api/Settings'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import { GoalXZ } from '../../src/api/pathing/goals/GoalXZ'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { preflightPath } from '../../src/pathing/PathPreflight'
import type { PathPreflightOutcome } from '../../src/worker/pathWorkerClient'
import { snapshotSettings } from '../../src/worker/settingsSnapshot'
import { TestContext, TestPlayer, TestWorld, fakeWorldData } from '../pathing/movement/helpers'

function setup (options: {
  settings?: Settings
  world?: TestWorld
  preflightOutcome?: Partial<PathPreflightOutcome>
  pathStart?: BetterBlockPos
} = {}) {
  const world = options.world ?? new TestWorld()
  if (options.world === undefined) {
    world.fill(-2, 63, -2, 12, 63, 2, 'stone')
  }
  const player = new TestPlayer({ pos: { x: 0.5, y: 64, z: 0.5 }, onGround: true })
  const settings = options.settings ?? new Settings()
  const ctx = new TestContext({
    world,
    player,
    settings,
    worldData: fakeWorldData({ dimension: { name: 'overworld', logicalHeight: 384, minY: -64 } })
  })
  const requests: unknown[] = []
  const signals: Array<AbortSignal | undefined> = []
  const preflight = vi.fn(async (request: unknown, handlers?: { signal?: AbortSignal }) => {
    requests.push(request)
    signals.push(handlers?.signal)
    return {
      status: 'success',
      positions: [[0, 64, 0], [3, 64, 0]],
      steps: [
        { move: 'TRAVERSE_EAST', kind: 'TRAVERSE', src: [0, 64, 0], dest: [1, 64, 0], cost: 1, calculatedWhileLoaded: true },
        { move: 'TRAVERSE_EAST', kind: 'TRAVERSE', src: [1, 64, 0], dest: [2, 64, 0], cost: 1, calculatedWhileLoaded: true },
        { move: 'TRAVERSE_EAST', kind: 'TRAVERSE', src: [2, 64, 0], dest: [3, 64, 0], cost: 1, calculatedWhileLoaded: true }
      ],
      numNodesConsidered: 7,
      reachedGoal: true,
      ...options.preflightOutcome
    } satisfies PathPreflightOutcome
  })
  const pathStart = vi.fn(() => options.pathStart ?? new BetterBlockPos(0, 64, 0))
  const forbidden = vi.fn(() => { throw new Error('must not touch PathingBehavior execution state') })
  const pathingBehavior = {
    pathStart,
    getCurrent: forbidden,
    getGoal: forbidden,
    cancelEverything: forbidden,
    forceCancel: forbidden,
    getInProgress: forbidden
  }
  const search = vi.fn(() => { throw new Error('must not use the live path search') })
  const baritone = {
    settings: () => settings,
    getPlayerContext: () => ctx,
    getPathingBehavior: () => pathingBehavior,
    pathWorker: {
      search,
      preflight
    }
  }
  return { world, player, settings, ctx, baritone, requests, signals, preflight, pathStart, forbidden, search }
}

describe('read-only path preflight API', () => {
  it('uses the current settings snapshot by default and leaves PathingBehavior/inputs untouched', async () => {
    const h = setup()
    h.settings.waterPathCost.value = 777
    const controller = new AbortController()
    const result = await preflightPath(h.baritone as never, new GoalBlock(3, 64, 0), {
      signal: controller.signal
    })

    expect(result.status).toBe('success')
    expect(result.positions?.at(-1)).toEqual([3, 64, 0])
    expect(result.reachedGoal).toBe(true)
    expect(h.preflight).toHaveBeenCalledTimes(1)
    expect(h.search).not.toHaveBeenCalled()
    expect(h.pathStart).toHaveBeenCalledTimes(1)
    expect(h.forbidden).not.toHaveBeenCalled()
    expect(h.signals[0]).toBe(controller.signal)

    const request = h.requests[0] as {
      start: { x: number; y: number; z: number }
      realStart: { x: number; y: number; z: number }
      goal: unknown
      context: { settings: Record<string, unknown>; dimensionName: string }
      primaryTimeoutMS: number
      failureTimeoutMS: number
    }
    expect(request.start).toEqual({ x: 0, y: 64, z: 0 })
    expect(request.realStart).toEqual({ x: 0, y: 64, z: 0 })
    expect(request.goal).toBeInstanceOf(GoalBlock)
    expect(request.context.settings.waterPathCost).toBe(777)
    expect(request.context.dimensionName).toBe('overworld')
    expect(request.primaryTimeoutMS).toBe(h.settings.primaryTimeoutMS.value)
    expect(request.failureTimeoutMS).toBe(h.settings.failureTimeoutMS.value)
  })

  it('accepts an explicit settings snapshot without mutating the live settings', async () => {
    const h = setup()
    const override = new Settings()
    override.allowBreak.value = false
    override.waterPathCost.value = 999
    override.primaryTimeoutMS.value = 111
    override.failureTimeoutMS.value = 222
    const snapshot = snapshotSettings(override)
    const result = await preflightPath(h.baritone as never, new GoalBlock(3, 64, 0), {
      settings: snapshot,
      primaryTimeoutMS: 333,
      failureTimeoutMS: 444
    })
    expect(result.status).toBe('success')
    const request = h.requests[0] as {
      context: { settings: Record<string, unknown> }
      primaryTimeoutMS: number
      failureTimeoutMS: number
    }
    expect(request.context.settings.allowBreak).toBe(false)
    expect(request.context.settings.waterPathCost).toBe(999)
    expect(request.primaryTimeoutMS).toBe(333)
    expect(request.failureTimeoutMS).toBe(444)
    // live settings were not changed
    expect(h.settings.allowBreak.value).toBe(true)
    expect(h.settings.waterPathCost.value).toBe(0)
    expect(h.settings.primaryTimeoutMS.value).toBe(500)
  })

  it('simplifies an unloaded GoalBlock to GoalXZ like the live search does', async () => {
    const world = new TestWorld({ unloadedChunks: true })
    const h = setup({ world })
    await preflightPath(h.baritone as never, new GoalBlock(100, 70, 50))
    const request = h.requests[0] as { goal: unknown }
    expect(request.goal).toBeInstanceOf(GoalXZ)
  })

  it('returns error rather than noPath when no path worker is available', async () => {
    const h = setup()
    ;(h.baritone as unknown as { pathWorker: unknown }).pathWorker = null
    const result = await preflightPath(h.baritone as never, new GoalBlock(3, 64, 0))
    expect(result.status).toBe('error')
    expect(result.error).toContain('No path worker')
  })

  it('passes through timeout and canceled outcomes without conflating them with noPath', async () => {
    for (const status of ['noPath', 'timeout', 'canceled', 'error'] as const) {
      const h = setup({
        preflightOutcome: {
          status,
          positions: null,
          steps: null,
          reachedGoal: false,
          ...(status === 'error' ? { error: 'engine failed' } : {})
        }
      })
      const result = await preflightPath(h.baritone as never, new GoalBlock(3, 64, 0))
      expect(result.status).toBe(status)
    }
  })
})
