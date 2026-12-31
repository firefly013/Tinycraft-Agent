import { afterEach, describe, expect, it, vi } from 'vitest'
import { Vec3 } from 'vec3'
import { Settings } from '../../src/api/Settings'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { Direction } from '../../src/api/utils/Direction'
import { BlockHitResult } from '../../src/api/utils/HitResult'
import { Input } from '../../src/api/utils/input/Input'
import { BlockState } from '../../src/utils/BlockState'
import { registerBreakGuard, type BreakGuardWorld } from '../../src/pathing/BreakGuard'
import { handleSearchRequest } from '../../src/worker/pathWorker'
import { CalculationContext } from '../../src/pathing/movement/CalculationContext'
import { TestContext, TestPlayer, TestWorld, fakeWorldData, makeTestBaritone } from '../pathing/movement/helpers'
import {
  FLOOR_Y,
  STONE_ID,
  makeContextSnapshot,
  makeSearchMessage,
  makeWorkerState
} from '../worker/pathWorkerFixtures'

const ROOM_CHUNKS: [number, number][] = [[-1, -1], [-1, 0], [0, -1], [0, 0]]

/** Floor y=63; a sealed corridor x=0..2, z=0 with a stone plug at (1,64..65,0) to break. */
function wallFill (x: number, y: number, z: number): number | null {
  if (y === FLOOR_Y) return STONE_ID
  if (y !== 64 && y !== 65) return null
  if ((z === -1 || z === 1) && x >= 0 && x <= 2) return STONE_ID
  if ((x === -1 || x === 3) && z >= -2 && z <= 2) return STONE_ID
  if (x === 1 && z === 0) return STONE_ID
  return null
}

afterEach(() => {
  registerBreakGuard(null)
})

describe('break guard search side', () => {
  it('avoids breaking a block rejected by the registered guard', () => {
    const state = makeWorkerState(ROOM_CHUNKS, wallFill)
    const message = makeSearchMessage(1, [0, 64, 0], new GoalBlock(2, 64, 0), {
      context: makeContextSnapshot(new Settings()),
      primaryTimeoutMS: 5000,
      failureTimeoutMS: 5000
    })

    const baseline = handleSearchRequest(message, state)
    expect(baseline.status).toBe('success')

    const calls: Array<{ pos: BlockPos; name: string; stateId: number; loaded: boolean }> = []
    registerBreakGuard((pos, info, world) => {
      calls.push({
        pos,
        name: info.name,
        stateId: info.stateId,
        loaded: world.isLoaded(pos.x, pos.z)
      })
      // Reject every break attempt: the sealed corridor has no way through without digging.
      return false
    })

    const guarded = handleSearchRequest({ ...message, id: 2 }, state)
    expect(guarded.status).toBe('failure')
    expect(guarded.failureReason).toBe('exhausted')
    expect(calls.some(call => call.pos.x === 1 && call.pos.y === 64 && call.pos.z === 0 &&
      call.name === 'stone' && call.stateId === STONE_ID && call.loaded)).toBe(true)
  })

  it('passes a readable worker world to the guard', () => {
    const state = makeWorkerState(ROOM_CHUNKS, wallFill)
    let sawWater = false
    registerBreakGuard((_pos, _info, world) => {
      const stateAt = world.getBlockState(1, 64, 1)
      sawWater = stateAt?.getName() === 'stone'
      return true
    })
    const result = handleSearchRequest(makeSearchMessage(1, [0, 64, 0], new GoalBlock(2, 64, 0), {
      context: makeContextSnapshot(new Settings()),
      primaryTimeoutMS: 5000,
      failureTimeoutMS: 5000
    }), state)
    expect(result.status).toBe('success')
    expect(sawWater).toBe(true)
  })

  it('exposes a worker world revision that advances with chunk loads and block updates', () => {
    const state = makeWorkerState(ROOM_CHUNKS, wallFill)
    const revisions: number[] = []
    registerBreakGuard((_pos, _info, world) => {
      revisions.push(world.revision)
      return true
    })
    const message = makeSearchMessage(1, [0, 64, 0], new GoalBlock(2, 64, 0), {
      context: makeContextSnapshot(new Settings()),
      primaryTimeoutMS: 5000,
      failureTimeoutMS: 5000
    })
    expect(handleSearchRequest(message, state).status).toBe('success')
    const firstRevision = revisions.at(-1)!
    expect(typeof firstRevision).toBe('number')

    state.mirror.applyBlockUpdate({ type: 'blockUpdate', x: 0, y: 63, z: 0, stateId: STONE_ID })
    const second = handleSearchRequest({ ...message, id: 2 }, state)
    expect(second.status).toBe('success')
    expect(revisions.at(-1)!).toBeGreaterThan(firstRevision)
  })
})

describe('break guard execution side', () => {
  function setupExecution (guard: (pos: BlockPos, world: BreakGuardWorld) => boolean) {
    const settings = new Settings()
    const player = new TestPlayer({ pos: { x: 0.5, y: 64, z: 0.5 } })
    const world = new TestWorld()
    world.set(0, 63, 0, 'stone')
    world.set(0, 64, 0, 'stone')
    const ctx = new TestContext({ world, player, settings, worldData: fakeWorldData() })
    const look = new BlockHitResult(new Vec3(0.5, 64.5, 0.5), Direction.UP, new BlockPos(0, 64, 0))
    ctx.objectLook = look
    const resetBlockRemoving = vi.fn()
    ctx._controller.resetBlockRemoving = resetBlockRemoving
    const onPlayerDamageBlock = vi.fn(() => true)
    ctx._controller.onPlayerDamageBlock = onPlayerDamageBlock
    const clickBlock = vi.fn(() => true)
    ctx._controller.clickBlock = clickBlock
    const setHittingBlock = vi.fn()
    ctx._controller.setHittingBlock = setHittingBlock
    const cancelForBreakGuard = vi.fn()
    const inputs = new Map<Input, boolean>()
    const baritone = {
      settings: () => settings,
      getPlayerContext: () => ctx,
      getBreakGuard: () => (pos: BlockPos, info: { name: string }, guardWorld: BreakGuardWorld) =>
        guard(pos, guardWorld) && info.name === 'stone',
      getInputOverrideHandler: () => inputHandler,
      getPathingBehavior: () => ({ isPathing: () => true, cancelForBreakGuard }),
      getLookBehavior: () => ({ updateTarget: () => {}, getAimProcessor: () => ({ peekRotation: (r: unknown) => r }) }),
      logDirect: () => {},
      logDebug: () => {},
      logNotification: () => {}
    }
    const inputHandler = {
      isInputForcedDown: (input: Input) => inputs.get(input) ?? false,
      setInputForceState: (input: Input, forced: boolean) => { inputs.set(input, forced) },
      clearAllKeys: () => { inputs.clear() },
      getBlockBreakHelper: () => ({ stopBreakingBlock: () => {} })
    }
    return {
      ctx, settings, world, baritone, inputs, inputHandler,
      resetBlockRemoving, onPlayerDamageBlock, clickBlock, setHittingBlock, cancelForBreakGuard
    }
  }

  it('does not dig and cancels the path when the guard rejects the target at action time', async () => {
    const { InputOverrideHandler } = await import('../../src/utils/InputOverrideHandler')
    let allowed = true
    const h = setupExecution(() => allowed)
    const handler = new InputOverrideHandler(h.baritone as never)
    // Wire the fake break helper so cancel is observable through InputOverrideHandler.
    handler.setInputForceState(Input.CLICK_LEFT, true)
    allowed = false
    handler.tickBlockActions()
    expect(h.onPlayerDamageBlock).not.toHaveBeenCalled()
    expect(h.clickBlock).not.toHaveBeenCalled()
    expect(h.resetBlockRemoving).toHaveBeenCalled()
    expect(h.cancelForBreakGuard).toHaveBeenCalledTimes(1)
    expect(handler.isInputForcedDown(Input.CLICK_LEFT)).toBe(false)
  })

  it('digs normally when the guard allows the target', async () => {
    const { InputOverrideHandler } = await import('../../src/utils/InputOverrideHandler')
    const h = setupExecution(() => true)
    const handler = new InputOverrideHandler(h.baritone as never)
    handler.setInputForceState(Input.CLICK_LEFT, true)
    handler.tickBlockActions()
    expect(h.onPlayerDamageBlock).toHaveBeenCalledTimes(1)
    expect(h.resetBlockRemoving).not.toHaveBeenCalled()
    expect(h.cancelForBreakGuard).not.toHaveBeenCalled()
  })

  it('re-evaluates the guard on every dig tick and stops/replans when the world turns unsafe', async () => {
    const { InputOverrideHandler } = await import('../../src/utils/InputOverrideHandler')
    let allowed = true
    const h = setupExecution(() => allowed)
    const handler = new InputOverrideHandler(h.baritone as never)
    handler.setInputForceState(Input.CLICK_LEFT, true)
    handler.tickBlockActions()
    expect(h.onPlayerDamageBlock).toHaveBeenCalledTimes(1)

    allowed = false
    handler.tickBlockActions()
    expect(h.onPlayerDamageBlock).toHaveBeenCalledTimes(1) // never digs the now-unsafe block again
    expect(h.clickBlock).not.toHaveBeenCalled()
    expect(h.resetBlockRemoving).toHaveBeenCalledTimes(1)
    expect(h.cancelForBreakGuard).toHaveBeenCalledTimes(1)
  })

  it('passes a world revision that changes with block updates to the execution-side guard', async () => {
    const { InputOverrideHandler } = await import('../../src/utils/InputOverrideHandler')
    const seen: number[] = []
    const h = setupExecution((_pos, world) => {
      expect(typeof world.revision).toBe('number')
      seen.push(world.revision)
      return true
    })
    const handler = new InputOverrideHandler(h.baritone as never)
    handler.setInputForceState(Input.CLICK_LEFT, true)
    handler.tickBlockActions()
    const first = seen.at(-1)!
    h.world.set(0, 63, 0, 'dirt')
    handler.tickBlockActions()
    expect(seen.at(-1)!).toBeGreaterThan(first)
  })

  it('main-thread CalculationContext breakGuardWorld exposes the world revision', () => {
    const world = new TestWorld()
    world.set(0, 63, 0, 'stone')
    const player = new TestPlayer({ pos: { x: 0.5, y: 64, z: 0.5 } })
    const settings = new Settings()
    const ctx = new TestContext({ world, player, settings, worldData: fakeWorldData() })
    const context = new CalculationContext(makeTestBaritone(ctx))
    const initial = context.breakGuardWorld.revision
    expect(typeof initial).toBe('number')
    world.set(1, 63, 0, 'stone')
    expect(context.breakGuardWorld.revision).toBeGreaterThan(initial)
  })
})
