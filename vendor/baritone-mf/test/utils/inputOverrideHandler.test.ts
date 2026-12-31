import { describe, expect, it, vi } from 'vitest'
import { Settings } from '../../src/api/Settings'
import { Input } from '../../src/api/utils/input/Input'
import { EventState } from '../../src/api/event/events/type/EventState'
import { TickEvent, TickType } from '../../src/api/event/events/TickEvent'
import { InputOverrideHandler } from '../../src/utils/InputOverrideHandler'
import { BlockBreakHelper } from '../../src/utils/BlockBreakHelper'
import { BlockPlaceHelper } from '../../src/utils/BlockPlaceHelper'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { Direction } from '../../src/api/utils/Direction'
import { BlockHitResult } from '../../src/api/utils/HitResult'
import type { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import type { IPlayerController } from '../../src/api/utils/IPlayerController'
import type { PlayerLike, ItemLike } from '../../src/api/utils/PlayerLike'
import { Vec3 } from 'vec3'

const TICK_IN = new TickEvent(EventState.PRE, TickType.IN, 0)

interface HarnessOptions {
  mouseOver?: unknown
  hasBrokenBlock?: () => boolean
  onPlayerDamageBlock?: () => boolean
  processRightClickBlock?: (...args: any[]) => 'SUCCESS' | 'CONSUME' | 'PASS' | 'FAIL'
  processRightClick?: (...args: any[]) => 'SUCCESS' | 'CONSUME' | 'PASS' | 'FAIL'
  playerBusy?: () => boolean
  mainHandItem?: () => ItemLike | null
  offHandItem?: () => ItemLike | null
}

function createHarness (opts: HarnessOptions = {}) {
  const settings = new Settings()
  const controlState: Record<string, boolean> = {
    forward: false,
    back: false,
    left: false,
    right: false,
    jump: false,
    sprint: false,
    sneak: false
  }
  const controlCalls: [string, boolean][] = []
  const bot = {
    controlState,
    setControlState (control: string, state: boolean): void {
      controlCalls.push([control, state])
      if (controlState[control] === state) return
      controlState[control] = state
    },
    getControlState (control: string): boolean {
      return controlState[control] ?? false
    }
  }

  const swing = vi.fn()
  const player = {
    swing,
    isHandsBusy: () => opts.playerBusy?.() ?? false,
    getItemInHand: () => opts.mainHandItem?.() ?? null,
    getInventory: () => ({ offhand: opts.offHandItem ? [opts.offHandItem()].filter(x => x !== null) : [], items: [], selected: 0, getItem: () => { throw new Error('unused') } })
  } as unknown as PlayerLike

  const setHittingBlock = vi.fn()
  const setDestroyDelay = vi.fn()
  const resetBlockRemoving = vi.fn()
  const syncHeldItem = vi.fn()
  const clickBlock = vi.fn(() => true)
  const onPlayerDamageBlock = vi.fn(opts.onPlayerDamageBlock ?? (() => true))
  const hasBrokenBlock = vi.fn(opts.hasBrokenBlock ?? (() => false))
  const processRightClickBlock = vi.fn(opts.processRightClickBlock ?? (() => 'FAIL' as const))
  const processRightClick = vi.fn(opts.processRightClick ?? (() => 'FAIL' as const))
  const controller = {
    setHittingBlock,
    setDestroyDelay,
    resetBlockRemoving,
    syncHeldItem,
    clickBlock,
    onPlayerDamageBlock,
    hasBrokenBlock,
    processRightClickBlock,
    processRightClick,
    windowClick: vi.fn(),
    getGameType: () => 'survival',
    getBlockReachDistance: () => 4.5
  } as unknown as IPlayerController

  let pathing = false
  const ctx = {
    player: () => player,
    playerController: () => controller,
    world: () => ({}),
    objectMouseOver: () => opts.mouseOver ?? null,
    settings: () => settings
  } as unknown as IPlayerContext

  const baritone = {
    bot,
    getPlayerContext: () => ctx,
    settings: () => settings,
    getPathingBehavior: () => ({ isPathing: () => pathing })
  }

  const handler = new InputOverrideHandler(baritone)
  return {
    settings,
    bot,
    controlState,
    controlCalls,
    player,
    swing,
    controller,
    setHittingBlock,
    setDestroyDelay,
    resetBlockRemoving,
    syncHeldItem,
    clickBlock,
    onPlayerDamageBlock,
    hasBrokenBlock,
    processRightClickBlock,
    processRightClick,
    ctx,
    baritone,
    handler,
    setPathing: (value: boolean) => { pathing = value }
  }
}

const BLOCK_HIT = new BlockHitResult(
  new Vec3(0.5, 64.5, 0.5),
  Direction.UP,
  new BlockPos(0, 64, 0)
)

describe('InputOverrideHandler', () => {
  it('applies forced inputs only while inControl()', () => {
    const h = createHarness()
    // SPRINT is not part of upstream's inControl() input set; with pathing off nothing is written
    h.handler.setInputForceState(Input.SPRINT, true)
    h.handler.onTick(TICK_IN)
    expect(h.controlState.sprint).toBe(false)
    expect(h.controlCalls).toEqual([])

    // A forced movement input makes inControl() true
    h.handler.setInputForceState(Input.MOVE_FORWARD, true)
    h.handler.onTick(TICK_IN)
    expect(h.controlState.forward).toBe(true)
  })

  it('drives forced inputs while pathing is active', () => {
    const h = createHarness()
    h.setPathing(true)
    h.handler.setInputForceState(Input.MOVE_FORWARD, true)
    h.handler.setInputForceState(Input.SNEAK, true)
    h.handler.onTick(TICK_IN)
    expect(h.controlState.forward).toBe(true)
    expect(h.controlState.sneak).toBe(true)
  })

  it('clears only the control keys Baritone set when stopping', () => {
    const h = createHarness()
    // Pretend another plugin is holding left down
    h.controlState.left = true
    h.setPathing(true)
    h.handler.setInputForceState(Input.MOVE_FORWARD, true)
    h.handler.onTick(TICK_IN)
    expect(h.controlState.forward).toBe(true)

    h.handler.clearAllKeys()
    h.setPathing(false)
    h.handler.onTick(TICK_IN)
    expect(h.controlState.forward).toBe(false)
    expect(h.controlState.left).toBe(true)
    expect(h.controlCalls.some(([control, state]) => control === 'left' && state === false)).toBe(false)
  })

  it('does not claim or clobber keys already held by another plugin', () => {
    const h = createHarness()
    h.controlState.left = true
    h.setPathing(true)
    h.handler.setInputForceState(Input.MOVE_LEFT, true)
    h.handler.onTick(TICK_IN)
    expect(h.controlState.left).toBe(true)
    expect(h.controlCalls.some(([control]) => control === 'left')).toBe(false)

    h.handler.clearAllKeys()
    h.setPathing(false)
    h.handler.onTick(TICK_IN)
    expect(h.controlState.left).toBe(true)
  })

  it('releases keys forced on a previous tick when the force is dropped', () => {
    const h = createHarness()
    h.setPathing(true)
    h.handler.setInputForceState(Input.MOVE_FORWARD, true)
    h.handler.onTick(TICK_IN)
    expect(h.controlState.forward).toBe(true)

    h.handler.setInputForceState(Input.MOVE_FORWARD, false)
    h.handler.onTick(TICK_IN)
    expect(h.controlState.forward).toBe(false)
  })

  it('ignores TickEvent OUT', () => {
    const h = createHarness()
    h.setPathing(true)
    h.handler.setInputForceState(Input.MOVE_FORWARD, true)
    h.handler.onTick(new TickEvent(EventState.POST, TickType.OUT, 0))
    expect(h.controlState.forward).toBe(false)
  })

  it('cancels CLICK_RIGHT when CLICK_LEFT is forced and does not touch controlState', () => {
    const h = createHarness()
    h.handler.setInputForceState(Input.CLICK_LEFT, true)
    h.handler.setInputForceState(Input.CLICK_RIGHT, true)
    h.handler.onTick(TICK_IN)
    expect(h.handler.isInputForcedDown(Input.CLICK_LEFT)).toBe(true)
    expect(h.handler.isInputForcedDown(Input.CLICK_RIGHT)).toBe(false)
    expect(h.controlCalls).toEqual([])
  })

  it('can defer block actions to tickBlockActions() so packets run after the look packet', () => {
    const h = createHarness({ mouseOver: BLOCK_HIT })
    h.handler.setDeferredBlockActions(true)
    h.setPathing(true)
    h.handler.setInputForceState(Input.MOVE_FORWARD, true)
    h.handler.setInputForceState(Input.CLICK_LEFT, true)

    h.handler.onTick(TICK_IN)
    // controls are applied during the tick, but no block_dig / raycast happens yet
    expect(h.controlState.forward).toBe(true)
    expect(h.onPlayerDamageBlock).not.toHaveBeenCalled()
    expect(h.handler.isInputForcedDown(Input.CLICK_LEFT)).toBe(true)

    h.handler.tickBlockActions()
    expect(h.onPlayerDamageBlock).toHaveBeenCalledTimes(1)
    expect(h.swing).toHaveBeenCalledTimes(1)
  })

  it('isInputForcedDown returns false for null or unknown inputs', () => {
    const h = createHarness()
    expect(h.handler.isInputForcedDown(null)).toBe(false)
    h.handler.setInputForceState(Input.JUMP, true)
    expect(h.handler.isInputForcedDown(Input.JUMP)).toBe(true)
    h.handler.setInputForceState(Input.JUMP, false)
    expect(h.handler.isInputForcedDown(Input.JUMP)).toBe(false)
  })
})

describe('BlockBreakHelper through InputOverrideHandler', () => {
  it('damages the targeted block and swings', () => {
    const h = createHarness({ mouseOver: BLOCK_HIT })
    h.handler.setInputForceState(Input.CLICK_LEFT, true)
    h.handler.onTick(TICK_IN)

    expect(h.onPlayerDamageBlock).toHaveBeenCalledWith(new BlockPos(0, 64, 0), Direction.UP)
    expect(h.swing).toHaveBeenCalledTimes(1)
    expect(h.setHittingBlock).toHaveBeenNthCalledWith(1, false)
    expect(h.setHittingBlock).toHaveBeenNthCalledWith(2, false)
  })

  it('uses wasHitting to preserve multi-tick breaking state', () => {
    const h = createHarness({ mouseOver: BLOCK_HIT })
    h.handler.setInputForceState(Input.CLICK_LEFT, true)
    h.handler.onTick(TICK_IN)
    h.handler.onTick(TICK_IN)
    // first tick wasHitting=false; second tick restores true before damaging
    expect(h.setHittingBlock).toHaveBeenNthCalledWith(3, true)
    expect(h.setHittingBlock).toHaveBeenNthCalledWith(4, false)
  })

  it('waits blockBreakSpeed - 1 ticks after breaking a block', () => {
    let broken = false
    const h = createHarness({
      mouseOver: BLOCK_HIT,
      hasBrokenBlock: () => broken
    })
    h.onPlayerDamageBlock.mockImplementation(() => {
      broken = true
      return true
    })
    h.settings.blockBreakSpeed.value = 2

    h.handler.setInputForceState(Input.CLICK_LEFT, true)
    h.handler.onTick(TICK_IN)
    expect(h.onPlayerDamageBlock).toHaveBeenCalledTimes(1)
    expect(h.clickBlock).not.toHaveBeenCalled()
    expect(h.setDestroyDelay).toHaveBeenCalledWith(0)

    broken = false
    const callsAfterBreak = h.onPlayerDamageBlock.mock.calls.length
    // one tick delayed: uses breakDelayTimer = blockBreakSpeed - BASE_BREAK_DELAY = 1
    h.handler.onTick(TICK_IN)
    expect(h.onPlayerDamageBlock).toHaveBeenCalledTimes(callsAfterBreak)
    h.handler.onTick(TICK_IN)
    expect(h.onPlayerDamageBlock).toHaveBeenCalledTimes(callsAfterBreak + 1)
  })

  it('clicks a block that was already broken and syncs the held item', () => {
    const h = createHarness({ mouseOver: BLOCK_HIT, hasBrokenBlock: () => true })
    h.handler.setInputForceState(Input.CLICK_LEFT, true)
    h.handler.onTick(TICK_IN)
    expect(h.syncHeldItem).toHaveBeenCalledTimes(1)
    expect(h.clickBlock).toHaveBeenCalledWith(new BlockPos(0, 64, 0), Direction.UP)
    expect(h.swing).toHaveBeenCalledTimes(1)
    expect(h.onPlayerDamageBlock).not.toHaveBeenCalled()
  })

  it('stopBreakingBlock resets the controller only when it was hitting', () => {
    const h = createHarness({ mouseOver: BLOCK_HIT })
    const helper = h.handler.getBlockBreakHelper()
    helper.tick(true)
    h.setHittingBlock.mockClear()
    helper.stopBreakingBlock()
    expect(h.setHittingBlock).toHaveBeenCalledWith(false)
    expect(h.resetBlockRemoving).toHaveBeenCalledTimes(1)

    h.setHittingBlock.mockClear()
    h.resetBlockRemoving.mockClear()
    helper.stopBreakingBlock()
    expect(h.setHittingBlock).not.toHaveBeenCalled()
    expect(h.resetBlockRemoving).not.toHaveBeenCalled()
  })

  it('can be constructed directly with the context', () => {
    const h = createHarness({ mouseOver: BLOCK_HIT })
    const helper = new BlockBreakHelper(h.ctx)
    helper.tick(true)
    expect(h.onPlayerDamageBlock).toHaveBeenCalledTimes(1)
  })
})

describe('BlockPlaceHelper through InputOverrideHandler', () => {
  it('right-clicks a block, swings and respects rightClickSpeed', () => {
    const h = createHarness({
      mouseOver: BLOCK_HIT,
      processRightClickBlock: () => 'SUCCESS'
    })
    h.settings.rightClickSpeed.value = 2
    h.handler.setInputForceState(Input.CLICK_RIGHT, true)

    h.handler.onTick(TICK_IN)
    expect(h.processRightClickBlock).toHaveBeenCalledTimes(1)
    expect(h.processRightClickBlock.mock.calls[0]![3]).toBe(BLOCK_HIT)
    expect(h.swing).toHaveBeenCalledTimes(1)

    // timer = rightClickSpeed - 1 = 1: the next tick is skipped
    h.handler.onTick(TICK_IN)
    expect(h.processRightClickBlock).toHaveBeenCalledTimes(1)
    h.handler.onTick(TICK_IN)
    expect(h.processRightClickBlock).toHaveBeenCalledTimes(2)
  })

  it('does not place while hands are busy or when not forced', () => {
    const h = createHarness({
      mouseOver: BLOCK_HIT,
      processRightClickBlock: () => 'SUCCESS',
      playerBusy: () => true
    })
    h.handler.setInputForceState(Input.CLICK_RIGHT, true)
    h.handler.onTick(TICK_IN)
    expect(h.processRightClickBlock).not.toHaveBeenCalled()

    h.handler.setInputForceState(Input.CLICK_RIGHT, false)
    h.handler.onTick(TICK_IN)
    expect(h.processRightClickBlock).not.toHaveBeenCalled()
  })

  it('falls back to processRightClick when the held item is not empty', () => {
    const item = { type: 1, name: 'stone', count: 1, isEmpty: () => false } as ItemLike
    const h = createHarness({
      mouseOver: BLOCK_HIT,
      mainHandItem: () => item,
      processRightClickBlock: () => 'FAIL',
      processRightClick: () => 'SUCCESS'
    })
    h.handler.setInputForceState(Input.CLICK_RIGHT, true)
    h.handler.onTick(TICK_IN)
    expect(h.processRightClickBlock).toHaveBeenCalledWith(h.ctx.player(), expect.anything(), 'main_hand', BLOCK_HIT)
    expect(h.processRightClick).toHaveBeenCalledWith(h.ctx.player(), expect.anything(), 'main_hand')
    expect(h.swing).not.toHaveBeenCalled()
  })

  it('tries the off hand and checks its item', () => {
    const offhandItem = { type: 2, name: 'food', count: 1, isEmpty: () => false } as ItemLike
    const h = createHarness({
      mouseOver: BLOCK_HIT,
      offHandItem: () => offhandItem,
      processRightClickBlock: (_p: unknown, _w: unknown, hand?: unknown) => (hand === 'off_hand' ? 'SUCCESS' : 'FAIL'),
      processRightClick: () => 'FAIL'
    })
    h.handler.setInputForceState(Input.CLICK_RIGHT, true)
    h.handler.onTick(TICK_IN)
    expect(h.processRightClickBlock).toHaveBeenCalledTimes(2)
    expect(h.processRightClickBlock.mock.calls[1]![2]).toBe('off_hand')
    expect(h.swing).toHaveBeenCalledTimes(1)
  })

  it('can be constructed directly with the context', () => {
    const h = createHarness({ mouseOver: BLOCK_HIT, processRightClickBlock: () => 'SUCCESS' })
    const helper = new BlockPlaceHelper(h.ctx)
    helper.tick(true)
    expect(h.processRightClickBlock).toHaveBeenCalledTimes(1)
  })
})
