import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { Vec3 } from 'vec3'
import { Settings } from '../../src/api/Settings'
import { PlayerUpdateEvent } from '../../src/api/event/events/PlayerUpdateEvent'
import { TickType, type TickEvent } from '../../src/api/event/events/TickEvent'
import { installTickDriver } from '../../src/mineflayer/tickDriver'
import { getPhysicsExtension } from '../../src/mineflayer/physicsExtension'
import { LookBehavior, type LookEntityOutput } from '../../src/behavior/LookBehavior'
import { InputOverrideHandler } from '../../src/utils/InputOverrideHandler'
import { Input } from '../../src/api/utils/input/Input'
import { Rotation } from '../../src/api/utils/Rotation'
import { BlockHitResult } from '../../src/api/utils/HitResult'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { Direction } from '../../src/api/utils/Direction'

const tick = () => new Promise<void>(resolve => process.nextTick(resolve))

function createFakeWorld () {
  return {
    getBlock (pos: Vec3) {
      const y = Math.floor(pos.y)
      const water = y >= 60 && y <= 64
      return {
        type: water ? 35 : 0,
        metadata: 0,
        name: water ? 'water' : 'air',
        isWaterlogged: false,
        shapes: [],
        boundingBox: 'empty'
      }
    }
  }
}

function makeSimState (bot: any) {
  return {
    pos: bot.entity.position.clone(),
    vel: new Vec3(0, 0, 0),
    onGround: false,
    isInWater: false,
    isInLava: false,
    isSprinting: false,
    elytraFlying: false,
    jumpTicks: 0,
    jumpQueued: false,
    fireworkRocketDuration: 0,
    flying: false,
    yaw: bot.entity.yaw,
    pitch: bot.entity.pitch,
    control: { forward: true, back: false, left: false, right: false, jump: false, sprint: true, sneak: false },
    slowFalling: 0,
    dolphinsGrace: 0,
    depthStrider: 0
  }
}

function createHarness () {
  const events: string[] = []
  const settings = new Settings()
  settings.allowSwimming.value = true

  const listeners: Array<{
    onTick?(e: TickEvent): void
    onPostTick?(e: TickEvent): void
    onPlayerUpdate?(e: PlayerUpdateEvent): void
    onPlayerSprintState?(e: { setState(v: boolean): void; getState(): boolean | null }): void
  }> = []
  const gameEventHandler = {
    registerEventListener (l: (typeof listeners)[number]) {
      listeners.push(l)
    },
    onTick (e: TickEvent): void {
      events.push('dispatch')
      for (const l of [...listeners]) {
        l.onTick?.(e)
      }
    },
    onPostTick (e: TickEvent): void {
      events.push(`gameEventHandler.onPostTick:${e.getState()}:${e.getType()}:${e.getCount()}`)
      for (const l of [...listeners]) {
        l.onPostTick?.(e)
      }
    },
    onPlayerUpdate (e: PlayerUpdateEvent): void {
      events.push(`playerUpdate:${e.getState()}`)
      for (const l of [...listeners]) {
        l.onPlayerUpdate?.(e)
      }
    },
    onPlayerSprintState (e: { setState(v: boolean): void; getState(): boolean | null }): void {
      for (const l of [...listeners]) {
        l.onPlayerSprintState?.(e)
      }
    }
  }

  let pathing = true
  let attachedExtension: LookEntityOutput | null = null
  const lookBehavior = {
    onTick (_e: TickEvent): void { events.push('look.onTick') },
    onPlayerUpdate (e: PlayerUpdateEvent): void { events.push(`look.onPlayerUpdate:${e.getState()}`) },
    attachPhysicsExtension (output: LookEntityOutput | null): void { attachedExtension = output }
  }
  let deferredBlockActions = false
  const inputOverrideHandler = {
    onTick (_e: TickEvent): void { events.push('input.onTick') },
    setDeferredBlockActions (enabled: boolean): void { deferredBlockActions = enabled },
    tickBlockActions (): void { events.push('input.tickBlockActions') }
  }

  const controlManager = {
    registerProcess: vi.fn(),
    mostRecentInControl: () => null,
    mostRecentCommand: () => null,
    preTick (): void { events.push('preTick') },
    postTick (): void { events.push('postTick') }
  }
  const originalPreTick = controlManager.preTick

  let currentSprinting = false
  const pathingBehavior = {
    isPathing: () => pathing,
    getCurrent: () => (pathing ? { isSprinting: () => currentSprinting } : null),
    onPlayerSprintState (e: { setState(v: boolean): void }): void {
      if (pathing && currentSprinting !== undefined) {
        e.setState(currentSprinting)
      }
    },
    onTick (_e: TickEvent): void {
      events.push('pathing.onTick')
      // Upstream PathingBehavior.onTick calls preTick itself; tickDriver must not run it twice.
      controlManager.preTick()
    }
  }

  const baritone = {
    bsi: 'present' as unknown,
    getGameEventHandler: () => gameEventHandler,
    getPlayerContext: () => ({}) as any,
    getPathingBehavior: () => pathingBehavior,
    getLookBehavior: () => lookBehavior,
    getInputOverrideHandler: () => inputOverrideHandler,
    getPathingControlManager: () => controlManager,
    settings: () => settings
  }

  listeners.push(lookBehavior, pathingBehavior, inputOverrideHandler)

  const bot = new EventEmitter() as any
  bot.entity = {
    position: new Vec3(0.5, 64 + 8 / 9 - 0.15, 0.5),
    velocity: new Vec3(0, 0, 0),
    yaw: 0,
    pitch: 0,
    onGround: false,
    isSwimming: false,
    isUnderWater: false,
    isInWater: false,
    height: 1.8,
    eyeHeight: 1.62,
    pose: 'standing'
  }
  bot.physics = { simulatePlayer: vi.fn((state: any) => state) }
  bot.look = vi.fn()
  const controlCalls: string[] = []
  bot.controlState = {}
  bot.getControlState = (control: string) => bot.controlState[control] === true
  bot.setControlState = vi.fn((control: string, state: boolean) => {
    bot.controlState[control] = state
    controlCalls.push(`${control}:${state}`)
  })
  return {
    events,
    controlCalls,
    settings,
    gameEventHandler,
    lookBehavior,
    inputOverrideHandler,
    controlManager,
    originalPreTick,
    pathingBehavior,
    baritone,
    bot,
    getAttachedExtension: () => attachedExtension,
    isDeferred: () => deferredBlockActions,
    setPathing: (value: boolean) => { pathing = value },
    setSprinting: (value: boolean) => { currentSprinting = value }
  }
}

describe('installTickDriver', () => {
  it('drives TickEvent IN dispatch (preTick inside PathingBehavior.onTick) -> postTick -> PlayerUpdate PRE/POST -> block actions', async () => {
    const h = createHarness()
    const handle = installTickDriver(h.baritone as any, h.bot)
    expect(h.isDeferred()).toBe(true)

    h.gameEventHandler.registerEventListener({
      onPostTick: (event: TickEvent) => { h.events.push(`listener.onPostTick:${event.getType()}:${event.getCount()}`) }
    })
    h.bot.emit('physicsTick')
    expect(h.events).toEqual([
      'dispatch',
      'look.onTick',
      'pathing.onTick',
      'preTick',
      'input.onTick',
      'postTick',
      'playerUpdate:PRE',
      'look.onPlayerUpdate:PRE'
    ])
    // POST, block actions and GameEventHandler.onPostTick are deferred until after
    // mineflayer's updatePosition sends the packet.
    expect(h.events.some(e => e === 'playerUpdate:POST')).toBe(false)
    expect(h.events.some(e => e === 'input.tickBlockActions')).toBe(false)
    expect(h.events.some(e => e.startsWith('gameEventHandler.onPostTick'))).toBe(false)
    await tick()
    expect(h.events.slice(-5)).toEqual([
      'playerUpdate:POST',
      'look.onPlayerUpdate:POST',
      'input.tickBlockActions',
      'gameEventHandler.onPostTick:POST:IN:0',
      'listener.onPostTick:IN:0'
    ])
    // end-of-tick cleanup clears the BlockStateInterface
    expect(h.baritone.bsi).toBeNull()
    handle.uninstall()
  })

  it('wires LookBehavior and the swim-start override into the physics extension', () => {
    const h = createHarness()
    const handle = installTickDriver(h.baritone as any, h.bot)

    const ext = getPhysicsExtension(h.bot)
    expect(ext).toBeDefined()
    expect(h.getAttachedExtension()).toBe(ext)
    expect(h.bot.physics.simulatePlayer).not.toBe(undefined)

    // MixinEntity.allowSwimStart equivalent: pathing + PathExecutor sprinting + allowSwimming
    // lets a surface swimmer latch (PathingBehavior answers the sprint key query true).
    h.setSprinting(true)
    const state = makeSimState(h.bot)
    h.bot.physics.simulatePlayer(state, createFakeWorld())
    expect(h.bot.entity.isSwimming).toBe(true)
    expect(h.bot.entity.pose).toBe('swimming')

    h.setPathing(false)
    handle.uninstall()
  })

  it('wires PathingBehavior#onPlayerSprintState as the sprint-key override (MixinClientPlayerEntity)', () => {
    const h = createHarness()
    const handle = installTickDriver(h.baritone as any, h.bot)

    // PathExecutor reports sprinting -> vanilla sees the sprint key held even though control.sprint
    // is false (InputOverrideHandler clears the forced SPRINT key in PathExecutor#shouldSprintNextTick).
    h.setSprinting(true)
    const sprintingState = makeSimState(h.bot)
    sprintingState.control.sprint = false
    h.bot.physics.simulatePlayer(sprintingState, createFakeWorld())
    expect(sprintingState.isSprinting).toBe(true)
    expect(h.bot.entity.isSprinting).toBe(true)

    // PathExecutor not sprinting -> the query is answered false, not the real key.
    h.setSprinting(false)
    const idleState = makeSimState(h.bot)
    idleState.control.sprint = true
    h.bot.physics.simulatePlayer(idleState, createFakeWorld())
    expect(idleState.isSprinting).toBe(false)
    expect(h.bot.entity.isSprinting).toBe(false)

    // Not pathing -> event.state stays null and the real control key is used.
    h.setPathing(false)
    const manualState = makeSimState(h.bot)
    h.bot.physics.simulatePlayer(manualState, createFakeWorld())
    expect(manualState.isSprinting).toBe(true)
    expect(h.bot.entity.isSprinting).toBe(true)

    handle.uninstall()
  })

  it('mirrors the effective sprint state into bot control state so mineflayer sends entity_action packets', () => {
    const h = createHarness()
    const handle = installTickDriver(h.baritone as any, h.bot)

    expect(h.controlCalls).toEqual([])
    h.setSprinting(true)
    h.bot.emit('physicsTick')
    expect(h.bot.controlState.sprint).toBe(true)
    expect(h.controlCalls).toEqual(['sprint:true'])

    // Still sprinting: no duplicate start_sprinting packet.
    h.bot.emit('physicsTick')
    expect(h.controlCalls).toEqual(['sprint:true'])

    h.setSprinting(false)
    h.bot.emit('physicsTick')
    expect(h.bot.controlState.sprint).toBe(false)
    expect(h.controlCalls).toEqual(['sprint:true', 'sprint:false'])

    // Sprint set by the driver is released when pathing stops (event.state null).
    h.setSprinting(true)
    h.bot.emit('physicsTick')
    expect(h.controlCalls).toEqual(['sprint:true', 'sprint:false', 'sprint:true'])
    h.setPathing(false)
    h.bot.emit('physicsTick')
    expect(h.bot.controlState.sprint).toBe(false)
    expect(h.controlCalls).toEqual(['sprint:true', 'sprint:false', 'sprint:true', 'sprint:false'])

    handle.uninstall()
  })

  it('is idempotent and restores the control manager methods on uninstall', () => {
    const h = createHarness()
    const handle1 = installTickDriver(h.baritone as any, h.bot)
    const handle2 = installTickDriver(h.baritone as any, h.bot)
    expect(handle2).toBe(handle1)

    h.bot.emit('physicsTick')
    expect(h.events.filter(e => e === 'preTick')).toEqual(['preTick'])
    expect(h.events.filter(e => e === 'postTick')).toEqual(['postTick'])

    handle1.uninstall()
    expect(h.controlManager.preTick).toBe(h.originalPreTick)
  })
})


interface PacketOrderOptions {
  click: 'left' | 'right'
  rightAction?: 'block_place' | 'use_item'
}

function createPacketOrderHarness (opts: PacketOrderOptions) {
  const events: string[] = []
  const settings = new Settings()
  settings.randomLooking.value = 0
  settings.randomLooking113.value = 0

  const bot = new EventEmitter() as any
  bot.entity = {
    position: new Vec3(0.5, 64, 0.5),
    velocity: new Vec3(0, 0, 0),
    yaw: 0,
    pitch: 0,
    onGround: true,
    width: 0.6,
    height: 1.8,
    eyeHeight: 1.62,
    pose: 'standing',
    isSwimming: false,
    isUnderWater: false,
    isInWater: false,
    isInLava: false,
    isSprinting: false,
    effects: {}
  }
  bot.physics = {
    simulatePlayer: vi.fn((state: any) => state),
    playerHeight: 1.8,
    playerHalfWidth: 0.3
  }
  bot.look = vi.fn((yaw: number, pitch: number, _force?: boolean) => {
    events.push('lookPacket')
    bot.entity.yaw = yaw
    bot.entity.pitch = pitch
  })
  bot.getControlState = () => false

  const mainItem = opts.rightAction === 'use_item'
    ? { type: 1, name: 'stone', count: 1, isEmpty: () => false }
    : null
  const playerLike = {
    getYRot: () => 0,
    getXRot: () => 0,
    setYRot: () => {},
    setXRot: () => {},
    isFallFlying: () => false,
    isSwimming: () => false,
    swing: vi.fn(),
    isHandsBusy: () => false,
    getItemInHand: () => mainItem,
    getInventory: () => ({ offhand: [], items: [], selected: 0, getItem: () => mainItem })
  }

  const controller = {
    onPlayerDamageBlock: vi.fn(() => {
      events.push('block_dig')
      return true
    }),
    setHittingBlock: vi.fn(),
    resetBlockRemoving: vi.fn(),
    syncHeldItem: vi.fn(),
    clickBlock: vi.fn(() => true),
    hasBrokenBlock: vi.fn(() => false),
    processRightClickBlock: vi.fn(() => {
      if (opts.rightAction === 'block_place') {
        events.push('block_place')
        return 'SUCCESS'
      }
      return 'FAIL'
    }),
    processRightClick: vi.fn(() => {
      events.push('use_item')
      return 'SUCCESS'
    }),
    setDestroyDelay: vi.fn(),
    windowClick: vi.fn(),
    getGameType: () => 'survival',
    getBlockReachDistance: () => 4.5
  }

  const blockHit = new BlockHitResult(new Vec3(0.5, 64.5, 0.5), Direction.UP, new BlockPos(0, 64, 0))
  const ctx = {
    player: () => playerLike,
    playerController: () => controller,
    world: () => ({}),
    objectMouseOver: () => blockHit,
    settings: () => settings,
    playerRotations: () => new Rotation(playerLike.getYRot(), playerLike.getXRot())
  }

  const listeners: Array<{ onTick?(e: TickEvent): void; onPostTick?(e: TickEvent): void; onPlayerUpdate?(e: PlayerUpdateEvent): void }> = []
  const gameEventHandler = {
    registerEventListener (l: { onTick?(e: TickEvent): void; onPostTick?(e: TickEvent): void; onPlayerUpdate?(e: PlayerUpdateEvent): void }) {
      listeners.push(l)
    },
    onTick (e: TickEvent): void {
      for (const l of [...listeners]) l.onTick?.(e)
    },
    onPlayerUpdate (e: PlayerUpdateEvent): void {
      for (const l of [...listeners]) l.onPlayerUpdate?.(e)
    }
  }

  const controlManager = {
    registerProcess: vi.fn(),
    mostRecentInControl: () => null,
    mostRecentCommand: () => null,
    preTick: vi.fn(),
    postTick: vi.fn()
  }

  let lookBehavior: LookBehavior
  let inputHandler: InputOverrideHandler
  const pathingBehavior = {
    isPathing: () => true,
    onTick (e: TickEvent): void {
      if (e.getType() !== TickType.IN) return
      controlManager.preTick()
      lookBehavior.updateTarget(new Rotation(90, 0), true)
      inputHandler.setInputForceState(Input.CLICK_LEFT, opts.click === 'left')
      inputHandler.setInputForceState(Input.CLICK_RIGHT, opts.click === 'right')
    }
  }

  const baritone: any = {
    bsi: null,
    settings: () => settings,
    getPlayerContext: () => ctx,
    getGameEventHandler: () => gameEventHandler,
    getPathingBehavior: () => pathingBehavior,
    getLookBehavior: () => lookBehavior,
    getInputOverrideHandler: () => inputHandler,
    getPathingControlManager: () => controlManager
  }
  lookBehavior = new LookBehavior(baritone)
  inputHandler = new InputOverrideHandler(baritone, bot)
  listeners.push(lookBehavior, pathingBehavior, inputHandler)

  return { bot, events, baritone, handle: installTickDriver(baritone, bot) }
}

describe('tickDriver action packet ordering', () => {
  it.each([
    ['block_dig', { click: 'left' as const }, 'block_dig'],
    ['block_place', { click: 'right' as const, rightAction: 'block_place' as const }, 'block_place'],
    ['use_item', { click: 'right' as const, rightAction: 'use_item' as const }, 'use_item']
  ])('sends the look/position packet before %s', async (_name, options, expectedAction) => {
    const h = createPacketOrderHarness(options)
    h.bot.emit('physicsTick')
    // Mineflayer's updatePosition runs synchronously after physicsTick returns and sends the
    // look/position packet containing the rotation applied in PlayerUpdate(PRE).
    expect(h.events).toEqual(['lookPacket'])
    h.events.push('positionPacket')
    // No block action packet may be emitted before the position/look packet is out.
    expect(h.events).not.toContain(expectedAction)
    await tick()
    expect(h.events).toEqual(['lookPacket', 'positionPacket', expectedAction])
    h.handle.uninstall()
  })
})
