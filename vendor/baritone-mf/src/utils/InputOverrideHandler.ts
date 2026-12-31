// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/InputOverrideHandler.java

import { AbstractGameEventListener } from '../api/event/listener/AbstractGameEventListener'
import { TickEvent, TickType } from '../api/event/events/TickEvent'
import type { IInputOverrideHandler } from '../api/utils/IInputOverrideHandler'
import type { IPlayerContext } from '../api/utils/IPlayerContext'
import { Input } from '../api/utils/input/Input'
import type { Settings } from '../api/Settings'
import type { BlockPos } from '../api/utils/BlockPos'
import { getRegisteredBreakGuard, type BreakGuard } from '../pathing/BreakGuard'
import { BlockBreakHelper } from './BlockBreakHelper'
import { BlockPlaceHelper } from './BlockPlaceHelper'

export type ControlKey = 'forward' | 'back' | 'left' | 'right' | 'jump' | 'sprint' | 'sneak'

export interface InputBotLike {
  setControlState(control: ControlKey, state: boolean): void
  getControlState?(control: ControlKey): boolean
  controlState?: Partial<Record<ControlKey, boolean>>
}

export interface InputBaritoneLike {
  getPlayerContext(): IPlayerContext
  settings(): Settings
  getPathingBehavior(): { isPathing(): boolean, cancelForBreakGuard?(): void }
  getBreakGuard?(): BreakGuard | null
  logDebug?(message: string): void
}

const CONTROL_BY_INPUT: ReadonlyMap<Input, ControlKey> = new Map<Input, ControlKey>([
  [Input.MOVE_FORWARD, 'forward'],
  [Input.MOVE_BACK, 'back'],
  [Input.MOVE_LEFT, 'left'],
  [Input.MOVE_RIGHT, 'right'],
  [Input.JUMP, 'jump'],
  [Input.SNEAK, 'sneak'],
  [Input.SPRINT, 'sprint']
])

const IN_CONTROL_INPUTS: readonly Input[] = [
  Input.MOVE_FORWARD,
  Input.MOVE_BACK,
  Input.MOVE_LEFT,
  Input.MOVE_RIGHT,
  Input.SNEAK,
  Input.JUMP
]

/**
 * An interface with the game's control system allowing the ability to
 * force down certain controls, having the same effect as if we were actually
 * physically forcing down the assigned key.
 *
 * @author Brady
 * @since 7/31/2018
 */
export class InputOverrideHandler extends AbstractGameEventListener implements IInputOverrideHandler {
  readonly baritone: InputBaritoneLike
  readonly ctx: IPlayerContext
  private explicitBot: InputBotLike | null

  /**
   * Maps inputs to whether or not we are forcing their state down.
   */
  private readonly inputForceStateMap = new Map<Input, boolean>()

  /**
   * The mineflayer controlState keys this handler has set. Only these keys are ever cleared, so
   * keys held by another plugin or the user are left untouched.
   */
  private readonly ownedControls = new Set<ControlKey>()

  private readonly blockBreakHelper: BlockBreakHelper
  private readonly blockPlaceHelper: BlockPlaceHelper

  /**
   * When true, onTick(TickEvent IN) only applies forced control states and records the click
   * inputs; the actual block break/place ticks are deferred to tickBlockActions(), which
   * tickDriver runs in process.nextTick after mineflayer's updatePosition has sent this tick's
   * rotation packet. This prevents block_dig/block_place/use_item from preceding look/position.
   */
  private deferredBlockActions = false

  constructor (baritone: InputBaritoneLike, bot?: InputBotLike) {
    super()
    this.baritone = baritone
    this.explicitBot = bot ?? null
    this.ctx = baritone.getPlayerContext()
    this.blockBreakHelper = new BlockBreakHelper(this.ctx, baritone.settings(), {
      getGuard: () => this.baritone.getBreakGuard?.() ?? getRegisteredBreakGuard(),
      onGuardDenied: pos => this.handleGuardDenied(pos)
    })
    this.blockPlaceHelper = new BlockPlaceHelper(this.ctx, baritone.settings())
  }

  private handleGuardDenied (pos: BlockPos): void {
    this.baritone.logDebug?.('Break guard denied breaking ' + pos.toString() + '; stopping and replanning')
    this.setInputForceState(Input.CLICK_LEFT, false)
    this.baritone.getPathingBehavior().cancelForBreakGuard?.()
  }

  /** Late-bind the mineflayer bot (tickDriver calls this during wiring). */
  setBot (bot: InputBotLike): void {
    this.explicitBot = bot
  }

  /** Split block action ticking out of onTick into tickBlockActions() (used by tickDriver). */
  setDeferredBlockActions (enabled: boolean): void {
    this.deferredBlockActions = enabled
  }

  private resolveBot (): InputBotLike {
    if (this.explicitBot !== null) {
      return this.explicitBot
    }
    const baritoneWithBot = this.baritone as unknown as { bot?: InputBotLike; getBot?: () => InputBotLike }
    if (baritoneWithBot.bot !== undefined) {
      return baritoneWithBot.bot
    }
    if (typeof baritoneWithBot.getBot === 'function') {
      return baritoneWithBot.getBot()
    }
    const ctxBot = (this.baritone.getPlayerContext() as unknown as { bot?: InputBotLike }).bot
    if (ctxBot !== undefined) {
      return ctxBot
    }
    throw new Error('InputOverrideHandler requires a bot with setControlState')
  }

  private getControlState (bot: InputBotLike, control: ControlKey): boolean {
    if (bot.getControlState !== undefined) {
      return bot.getControlState(control)
    }
    return bot.controlState?.[control] ?? false
  }

  /**
   * Writes a control key only if Baritone owns it (or is claiming it from the off state).
   * Keys already held by someone else are never stolen or released.
   */
  setControlState (control: ControlKey, state: boolean): void {
    const bot = this.resolveBot()
    const current = this.getControlState(bot, control)
    if (state) {
      if (this.ownedControls.has(control)) {
        if (!current) {
          bot.setControlState(control, true)
        }
        return
      }
      if (current) {
        // Another plugin/user is already holding this key down; do not claim it.
        return
      }
      bot.setControlState(control, true)
      this.ownedControls.add(control)
    } else if (this.ownedControls.has(control)) {
      bot.setControlState(control, false)
      this.ownedControls.delete(control)
    }
  }

  /** Releases controlState keys owned by this handler (shutdown / non-control ticks). */
  releaseOwnedControls (): void {
    for (const control of [...this.ownedControls]) {
      this.setControlState(control, false)
    }
  }

  private applyForcedControls (): void {
    for (const [input, control] of CONTROL_BY_INPUT) {
      this.setControlState(control, this.isInputForcedDown(input))
    }
  }

  /**
   * Returns whether or not we are forcing down the specified {@link Input}.
   *
   * @param input The input
   * @return Whether or not it is being forced down
   */
  isInputForcedDown (input: Input | null): boolean {
    return input === null ? false : (this.inputForceStateMap.get(input) ?? false)
  }

  /**
   * Sets whether or not the specified {@link Input} is being forced down.
   *
   * @param input  The {@link Input}
   * @param forced Whether or not the state is being forced
   */
  setInputForceState (input: Input, forced: boolean): void {
    this.inputForceStateMap.set(input, forced)
  }

  /**
   * Clears the override state for all keys
   */
  clearAllKeys (): void {
    this.inputForceStateMap.clear()
  }

  onTick (event: TickEvent): void {
    if (event.getType() === TickType.OUT) {
      return
    }
    if (this.isInputForcedDown(Input.CLICK_LEFT)) {
      this.setInputForceState(Input.CLICK_RIGHT, false)
    }
    if (!this.deferredBlockActions) {
      this.tickBlockActions()
    }

    if (this.inControl()) {
      this.applyForcedControls()
    } else {
      this.releaseOwnedControls()
    }
    // only set it if it was previously incorrect
    // gotta do it this way, or else it constantly thinks you're beginning a double tap W sprint lol
  }

  /**
   * Tick the block break/place helpers (including objectMouseOver raycasting) for the forced
   * click inputs. Called by tickDriver in the POST phase after the rotation packet is out.
   */
  tickBlockActions (): void {
    this.blockBreakHelper.tick(this.isInputForcedDown(Input.CLICK_LEFT))
    this.blockPlaceHelper.tick(this.isInputForcedDown(Input.CLICK_RIGHT))
  }

  inControl (): boolean {
    for (const input of IN_CONTROL_INPUTS) {
      if (this.isInputForcedDown(input)) {
        return true
      }
    }
    // Every Baritone instance in baritone-mf owns its own bot, so unlike upstream there is no
    // "not the primary baritone" case: only pathing or a forced movement key takes control.
    return this.baritone.getPathingBehavior().isPathing()
  }

  getBlockBreakHelper (): BlockBreakHelper {
    return this.blockBreakHelper
  }

  getBlockPlaceHelper (): BlockPlaceHelper {
    return this.blockPlaceHelper
  }
}
