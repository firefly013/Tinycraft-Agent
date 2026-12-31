// Drives Baritone's per-tick event pipeline from mineflayer's physicsTick.
//
// mineflayer emits physicsTick after physics.simulatePlayer(...).apply(bot) and before
// updatePosition sends the tick's position/look packet. So inside this handler:
//   - TickEvent(IN) refreshes the main-thread BlockStateInterface and dispatches behaviors
//     (Look -> Pathing -> Inventory -> InputOverride -> Waypoint registration order), which
//     updates forced inputs/controlState and the look target. PathingBehavior.onTick calls
//     PathingControlManager.preTick() itself; guardedPreTick/guardedPostTick after the dispatch
//     are no-ops unless a port omitted the call;
//   - PlayerUpdateEvent(PRE) applies the look target to bot.entity (force-sent with this tick's
//     packet), then process.nextTick runs after updatePosition: PlayerUpdateEvent(POST) first
//     (restore SERVER rotations / write smoothLook averages / clear the tick's target), then
//     InputOverrideHandler.tickBlockActions() (block_dig/block_place/use_item raycast and packets);
//   - the BlockStateInterface is cleared at the end of the tick.
//
// The commands computed on tick N take effect in the physics simulation of tick N+1, while the
// rotation packet goes out with tick N's updatePosition (the same ordering as upstream Baritone's
// tick bridge).

import { EventState } from '../api/event/events/type/EventState'
import { PlayerUpdateEvent } from '../api/event/events/PlayerUpdateEvent'
import { SprintStateEvent } from '../api/event/events/SprintStateEvent'
import { TickEvent, TickType } from '../api/event/events/TickEvent'
import type { IEventBus } from '../api/event/listener/IEventBus'
import type { IPathingControlManager } from '../api/pathing/calc/IPathingControlManager'
import type { Settings } from '../api/Settings'
import type { IPlayerContext } from '../api/utils/IPlayerContext'
import type { Rotation } from '../api/utils/Rotation'
import type { LookEntityOutput } from '../behavior/LookBehavior'
import {
  installPhysicsExtension,
  type PhysicsBotLike,
  type PhysicsExtension
} from './physicsExtension'

export interface TickDriverBaritoneLike {
  getGameEventHandler(): IEventBus
  getPlayerContext(): IPlayerContext
  getPathingBehavior(): {
    onTick?(event: TickEvent): void
    isPathing?(): boolean
    getCurrent?(): { isSprinting(): boolean } | null
  }
  getLookBehavior(): {
    updateTarget?(rotation: Rotation, blockInteract: boolean): void
    getAimProcessor?(): unknown
    attachPhysicsExtension?(output: LookEntityOutput | null): void
  }
  getInputOverrideHandler(): {
    onTick?(event: TickEvent): void
    tickBlockActions?(): void
    setDeferredBlockActions?(enabled: boolean): void
  }
  getPathingControlManager(): IPathingControlManager & {
    preTick?(): void
    postTick?(): void
  }
  settings(): Settings
  bsi?: unknown
}

export interface TickDriverBotLike extends PhysicsBotLike {
  on?(event: string, listener: (...args: any[]) => void): unknown
  removeListener?(event: string, listener: (...args: any[]) => void): unknown
}

export interface TickDriverHandle {
  uninstall(): void
}

const installedDrivers = new WeakMap<object, TickDriverHandle>()

export function installTickDriver (
  baritone: TickDriverBaritoneLike,
  bot: TickDriverBotLike
): TickDriverHandle {
  const existing = installedDrivers.get(baritone)
  if (existing !== undefined) {
    return existing
  }

  // 1. Install / configure the physics extension used for rotation steering, swimming state and
  //    1.21.4 swim travel corrections. LookBehavior writes entity rotations through it.
  const extension: PhysicsExtension = getOrInstallPhysicsExtension(bot)
  extension.setAutoApply(false)
  // MixinEntity.allowSwimStart: Baritone actively swimming pretends the eye is under water so the
  // swim state latches at the surface immediately instead of waiting to sink.
  extension.setAllowSwimStart(
    () => baritone.settings().allowSwimming.value && baritone.getPathingBehavior().isPathing?.() === true
  )
  const gameEventHandler = baritone.getGameEventHandler()
  // MixinClientPlayerEntity#isKeyDown: vanilla's sprint-key check asks Baritone; while a path is
  // executing, PathingBehavior answers with PathExecutor#isSprinting, else the real key applies.
  const querySprintState = (): boolean | null => {
    const event = new SprintStateEvent()
    gameEventHandler.onPlayerSprintState?.(event)
    return event.getState()
  }
  extension.setSprintKeyOverride(querySprintState)
  // Vanilla LocalPlayer sends start_sprinting/stop_sprinting from its sprint key state; mineflayer
  // only writes those entity_action packets from bot.setControlState('sprint', ...). Mirror the
  // effective sprint state into the bot control state so the server sees the sprinting player.
  let driverOwnsSprint = false
  const syncSprintControl = (): void => {
    const desired = querySprintState()
    const setControl = (bot as unknown as { setControlState?: (c: string, s: boolean) => void }).setControlState
    const getControl = (bot as unknown as { getControlState?: (c: string) => boolean }).getControlState
    if (desired === null) {
      if (driverOwnsSprint) {
        driverOwnsSprint = false
        if (typeof getControl === 'function' && getControl.call(bot, 'sprint') === true) {
          setControl?.call(bot, 'sprint', false)
        }
      }
      return
    }
    driverOwnsSprint = true
    if (typeof getControl === 'function') {
      if (getControl.call(bot, 'sprint') !== desired) {
        setControl?.call(bot, 'sprint', desired)
      }
    } else {
      setControl?.call(bot, 'sprint', desired)
    }
  }
  const lookBehavior = baritone.getLookBehavior()
  lookBehavior.attachPhysicsExtension?.(extension)
  const inputOverrideHandler = baritone.getInputOverrideHandler() as {
    setBot?(bot: unknown): void
    setDeferredBlockActions?(enabled: boolean): void
    tickBlockActions?(): void
  }
  if (typeof inputOverrideHandler.setBot === 'function') {
    inputOverrideHandler.setBot(bot)
  }
  inputOverrideHandler.setDeferredBlockActions?.(true)
  const controlManager = baritone.getPathingControlManager()

  // 2. Guard PathingControlManager.preTick/postTick so they run exactly once per tick even if
  //    the ported PathingBehavior.onTick (or a registered control-manager listener) calls them too.
  let preTickDone = false
  let postTickDone = false

  const originalPreTick = typeof controlManager.preTick === 'function' ? controlManager.preTick.bind(controlManager) : null
  const originalPostTick = typeof controlManager.postTick === 'function' ? controlManager.postTick.bind(controlManager) : null

  const guardedPreTick = (): void => {
    if (preTickDone || originalPreTick === null) {
      return
    }
    preTickDone = true
    originalPreTick()
  }
  const guardedPostTick = (): void => {
    if (postTickDone || originalPostTick === null) {
      return
    }
    postTickDone = true
    originalPostTick()
  }

  const hadOwnPreTick = Object.prototype.hasOwnProperty.call(controlManager, 'preTick')
  const hadOwnPostTick = Object.prototype.hasOwnProperty.call(controlManager, 'postTick')
  const previousOwnPreTick = (controlManager as { preTick?: () => void }).preTick
  const previousOwnPostTick = (controlManager as { postTick?: () => void }).postTick
  if (originalPreTick !== null) {
    ;(controlManager as { preTick?: () => void }).preTick = guardedPreTick
  }
  if (originalPostTick !== null) {
    ;(controlManager as { postTick?: () => void }).postTick = guardedPostTick
  }

  let tickCount = 0

  const onPhysicsTick = (): void => {
    preTickDone = false
    postTickDone = false

    const tick = tickCount++
    const tickEvent = new TickEvent(EventState.PRE, TickType.IN, tick)

    // 1. TickEvent(IN): GameEventHandler.onTick refreshes the BlockStateInterface and dispatches
    // to all registered listeners (behaviors run in registration order; PathingBehavior.onTick
    // calls PathingControlManager.preTick itself). guardedPreTick/guardedPostTick below are
    // no-ops when the dispatch already called them (PathingControlManager's listener calls
    // postTick at the end of the dispatch in upstream port order).
    if (typeof gameEventHandler.onTick !== 'function') {
      throw new Error('tickDriver requires a GameEventHandler with onTick')
    }
    gameEventHandler.onTick.call(gameEventHandler, tickEvent)
    guardedPreTick()
    guardedPostTick()
    syncSprintControl()
    // Forced controls changed during the dispatch (e.g. sneak); refresh pose/eye height so the
    // rest of this tick's ray traces match the control state sent to the server.
    extension.syncEntityPoseFromControls()

    // 2. Look output: PRE applies the target rotation via bot.look(..., force=true) / injects the
    // next simulation's movement target BEFORE mineflayer's synchronous updatePosition sends
    // this tick's position/look packet.
    gameEventHandler.onPlayerUpdate?.call(gameEventHandler, new PlayerUpdateEvent(EventState.PRE))

    // 3. POST phase: process.nextTick runs after updatePosition. Look POST first (restore SERVER
    // rotation / smoothLook write-back), then block break/place actions so their objectMouseOver
    // raycast and block_dig/block_place/use_item packets happen after the look/position packet,
    // then GameEventHandler.onPostTick (upstream TickEvent POST, type IN at end of tick; Elytra
    // listens for it to schedule its off-thread angle solve after the player's position update).
    process.nextTick(() => {
      gameEventHandler.onPlayerUpdate?.call(gameEventHandler, new PlayerUpdateEvent(EventState.POST))
      inputOverrideHandler.tickBlockActions?.()
      gameEventHandler.onPostTick?.call(gameEventHandler, new TickEvent(EventState.POST, TickType.IN, tick))
    })

    // End-of-tick TickEvent(OUT) equivalent: clear the BlockStateInterface. We deliberately do
    // not dispatch TickEvent(OUT) here because upstream uses that event to cancel all pathing
    // when the player/world disappears; emitting it every physics tick would cancel every path.
    if ('bsi' in baritone) {
      ;(baritone as { bsi?: unknown }).bsi = null
    }
  }

  if (typeof bot.on === 'function') {
    bot.on('physicsTick', onPhysicsTick)
  }

  const handle: TickDriverHandle = {
    uninstall: (): void => {
      if (typeof bot.removeListener === 'function') {
        bot.removeListener('physicsTick', onPhysicsTick)
      }
      if (driverOwnsSprint) {
        driverOwnsSprint = false
        const getControl = (bot as unknown as { getControlState?: (c: string) => boolean }).getControlState
        const setControl = (bot as unknown as { setControlState?: (c: string, s: boolean) => void }).setControlState
        if (typeof getControl === 'function' && getControl.call(bot, 'sprint') === true) {
          setControl?.call(bot, 'sprint', false)
        }
      }
      if (originalPreTick !== null) {
        if (hadOwnPreTick) {
          ;(controlManager as { preTick?: () => void }).preTick = previousOwnPreTick
        } else {
          delete (controlManager as { preTick?: () => void }).preTick
        }
      }
      if (originalPostTick !== null) {
        if (hadOwnPostTick) {
          ;(controlManager as { postTick?: () => void }).postTick = previousOwnPostTick
        } else {
          delete (controlManager as { postTick?: () => void }).postTick
        }
      }
      extension.setSprintKeyOverride(null)
      installedDrivers.delete(baritone)
    }
  }
  installedDrivers.set(baritone, handle)
  return handle
}

function getOrInstallPhysicsExtension (bot: TickDriverBotLike): PhysicsExtension {
  return installPhysicsExtension(bot, null)
}
