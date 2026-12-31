// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/IPlayerController.java

import type { BlockPos } from './BlockPos'
import type { Direction } from './Direction'
import type { BlockHitResult } from './HitResult'
import type { PlayerLike } from './PlayerLike'
import type { WorldLike } from './WorldLike'

export type GameMode = 'survival' | 'creative' | 'adventure' | 'spectator'

/** Mirrors Minecraft's ClickType enum's serialized names. */
export type ClickType =
  | 'PICKUP'
  | 'QUICK_MOVE'
  | 'SWAP'
  | 'CLONE'
  | 'THROW'
  | 'QUICK_CRAFT'
  | 'PICKUP_ALL'

/** Mirrors Minecraft's InteractionResult. */
export type InteractionResult = 'SUCCESS' | 'CONSUME' | 'PASS' | 'FAIL'

export type InteractionHand = 'main_hand' | 'off_hand'

export interface IPlayerController {
  syncHeldItem(): void
  hasBrokenBlock(): boolean
  onPlayerDamageBlock(pos: BlockPos, side: Direction): boolean
  resetBlockRemoving(): void
  windowClick(windowId: number, slotId: number, mouseButton: number, clickType: ClickType, player: PlayerLike): void
  getGameType(): GameMode
  processRightClickBlock(player: PlayerLike, world: WorldLike, hand: InteractionHand, result: BlockHitResult): InteractionResult
  processRightClick(player: PlayerLike, world: WorldLike, hand: InteractionHand): InteractionResult
  clickBlock(loc: BlockPos, face: Direction): boolean
  setHittingBlock(hittingBlock: boolean): void
  setDestroyDelay(delay: number): void
  getBlockReachDistance(): number
}
