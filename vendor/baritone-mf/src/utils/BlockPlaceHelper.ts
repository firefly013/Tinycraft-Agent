// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/BlockPlaceHelper.java

import { HitResultType, type BlockHitResult } from '../api/utils/HitResult'
import type { IPlayerContext } from '../api/utils/IPlayerContext'
import type { InteractionHand } from '../api/utils/IPlayerController'
import type { ItemLike, PlayerLike } from '../api/utils/PlayerLike'
import { Settings } from '../api/Settings'

// InteractionHand.values() order in Minecraft
const HANDS: readonly InteractionHand[] = ['main_hand', 'off_hand']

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

function getItemInHand (player: PlayerLike, hand: InteractionHand): ItemLike | null {
  if (hand === 'main_hand') {
    return player.getItemInHand()
  }
  const inventory = player.getInventory()
  if (inventory !== undefined && inventory !== null && Array.isArray(inventory.offhand)) {
    return inventory.offhand[0] ?? null
  }
  return null
}

export class BlockPlaceHelper {
  // base ticks between places caused by tick logic
  private static readonly BASE_PLACE_DELAY = 1

  private readonly ctx: IPlayerContext
  private readonly settings?: Settings
  private rightClickTimer = 0

  constructor (playerContext: IPlayerContext, settings?: Settings) {
    this.ctx = playerContext
    this.settings = settings
  }

  tick (rightClickRequested: boolean): void {
    if (this.rightClickTimer > 0) {
      this.rightClickTimer--
      return
    }
    const mouseOver = this.ctx.objectMouseOver()
    if (!rightClickRequested || this.ctx.player().isHandsBusy() || mouseOver === null || mouseOver.getType() !== HitResultType.BLOCK) {
      return
    }
    this.rightClickTimer = resolveSettings(this.ctx, this.settings).rightClickSpeed.value - BlockPlaceHelper.BASE_PLACE_DELAY
    for (const hand of HANDS) {
      if (this.ctx.playerController().processRightClickBlock(this.ctx.player(), this.ctx.world(), hand, mouseOver as BlockHitResult) === 'SUCCESS') {
        this.ctx.player().swing()
        return
      }
      const item = getItemInHand(this.ctx.player(), hand)
      if (item !== null && !item.isEmpty() && this.ctx.playerController().processRightClick(this.ctx.player(), this.ctx.world(), hand) === 'SUCCESS') {
        return
      }
    }
  }
}
