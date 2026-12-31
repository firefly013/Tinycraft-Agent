// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/BlockBreakHelper.java

import { HitResultType, type BlockHitResult } from '../api/utils/HitResult'
import type { IPlayerContext } from '../api/utils/IPlayerContext'
import type { BlockPos } from '../api/utils/BlockPos'
import { Settings } from '../api/Settings'
import {
  getRegisteredBreakGuard,
  type BreakGuard,
  type BreakGuardWorld
} from '../pathing/BreakGuard'

let fallbackSettings: Settings | null = null

function resolveSettings (ctx: IPlayerContext, settings?: Settings): Settings {
  if (settings !== undefined) {
    return settings
  }
  const fromContext = ctx.settings?.()
  if (fromContext !== undefined) {
    return fromContext
  }
  if (fallbackSettings === null) {
    fallbackSettings = new Settings()
  }
  return fallbackSettings
}

export interface BlockBreakHelperHooks {
  /** Guard provider; defaults to the process/thread registered guard. */
  getGuard?(): BreakGuard | null
  /** Called after a denied dig attempt has stopped the current break. */
  onGuardDenied?(pos: BlockPos): void
}

/**
 * @author Brady
 * @since 8/25/2018
 */
export class BlockBreakHelper {
  // base ticks between block breaks caused by tick logic
  private static readonly BASE_BREAK_DELAY = 1

  private readonly ctx: IPlayerContext
  private readonly settings?: Settings
  private readonly hooks: BlockBreakHelperHooks
  private wasHitting = false
  private breakDelayTimer = 0

  constructor (ctx: IPlayerContext, settings?: Settings, hooks: BlockBreakHelperHooks = {}) {
    this.ctx = ctx
    this.settings = settings
    this.hooks = hooks
  }

  private resolveGuard (): BreakGuard | null {
    if (this.hooks.getGuard !== undefined) {
      return this.hooks.getGuard()
    }
    return getRegisteredBreakGuard()
  }

  private guardWorld (): BreakGuardWorld {
    const world = this.ctx.world()
    return {
      get revision (): number {
        const revision = world.revision
        return typeof revision === 'number' ? revision : 0
      },
      getBlockState: (x, y, z) => world.getState(x, y, z),
      isLoaded: (x, z) => world.isLoaded(x, z)
    }
  }

  /**
   * Re-evaluates the guard against the live world immediately before a dig action. A guard error
   * fails closed (the block is treated as protected).
   */
  private canDigAt (pos: BlockPos): boolean {
    const guard = this.resolveGuard()
    if (guard === null) {
      return true
    }
    try {
      const state = this.ctx.world().getState(pos.x, pos.y, pos.z)
      if (state === null) {
        return false
      }
      return guard(pos, {
        name: state.getBlock().name,
        stateId: state.stateId,
        state
      }, this.guardWorld()) !== false
    } catch (error) {
      console.error('Break guard threw during dig; treating block at ' + pos.toString() + ' as protected: ' + String(error))
      return false
    }
  }

  private denyBreak (pos: BlockPos): void {
    this.wasHitting = false
    if (this.ctx.player() !== null) {
      const controller = this.ctx.playerController()
      controller.setHittingBlock(false)
      controller.resetBlockRemoving()
    }
    this.hooks.onGuardDenied?.(pos)
  }

  stopBreakingBlock (): void {
    // The player controller will never be null, but the player can be
    if (this.ctx.player() !== null && this.wasHitting) {
      this.ctx.playerController().setHittingBlock(false)
      this.ctx.playerController().resetBlockRemoving()
      this.wasHitting = false
    }
  }

  tick (isLeftClick: boolean): void {
    if (this.breakDelayTimer > 0) {
      this.breakDelayTimer--
      return
    }
    const trace = this.ctx.objectMouseOver()
    const isBlockTrace = trace !== null && trace.getType() === HitResultType.BLOCK

    if (isLeftClick && isBlockTrace) {
      const controller = this.ctx.playerController()
      const blockTrace = trace as BlockHitResult
      const targetPos = blockTrace.getBlockPos()
      if (!this.canDigAt(targetPos)) {
        this.denyBreak(targetPos)
        return
      }
      controller.setHittingBlock(this.wasHitting)
      if (controller.hasBrokenBlock()) {
        controller.syncHeldItem()
        controller.clickBlock(targetPos, blockTrace.getDirection())
        this.ctx.player().swing()
      } else {
        if (controller.onPlayerDamageBlock(targetPos, blockTrace.getDirection())) {
          this.ctx.player().swing()
        }
        if (controller.hasBrokenBlock()) { // block broken this tick
          // break delay timer only applies for multi-tick block breaks like vanilla
          this.breakDelayTimer = resolveSettings(this.ctx, this.settings).blockBreakSpeed.value - BlockBreakHelper.BASE_BREAK_DELAY
          // must reset controller's destroy delay to prevent the client from delaying itself unnecessarily
          controller.setDestroyDelay(0)
        }
      }
      // if true, we're breaking a block. if false, we broke the block this tick
      this.wasHitting = !controller.hasBrokenBlock()
      // this value will be reset by the MC client handling mouse keys
      // since we're not spoofing the click keybind to the client, the client will stop the break if isDestroyingBlock is true
      // we store and restore this value on the next tick to determine if we're breaking a block
      controller.setHittingBlock(false)
    } else {
      this.wasHitting = false
    }
  }
}
