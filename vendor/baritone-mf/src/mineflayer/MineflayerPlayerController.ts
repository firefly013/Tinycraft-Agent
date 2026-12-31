// Adapter implementing IPlayerController over mineflayer / minecraft-protocol packets.
// Mirrors the subset of vanilla 1.21.4 MultiPlayerGameMode used by Baritone:
// block destroying progress (start/continue/stop/abort), right-click item use, window clicks.

import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import registryLoader from 'prismarine-registry'
import { BlockPos } from '../api/utils/BlockPos'
import { Direction } from '../api/utils/Direction'
import type { BlockHitResult } from '../api/utils/HitResult'
import type {
  ClickType,
  GameMode,
  InteractionHand,
  InteractionResult,
  IPlayerController
} from '../api/utils/IPlayerController'
import type { PlayerLike } from '../api/utils/PlayerLike'
import type { WorldLike } from '../api/utils/WorldLike'
import type { Settings } from '../api/Settings'
import type { BlockState } from '../utils/BlockState'
import { ToolSet } from '../utils/ToolSet'

const registry = registryLoader('1.21.4') as unknown as {
  effectsByName: Record<string, { id: number }>
  materials: Record<string, Record<string, number>>
}

const ACTION_START_DESTROY_BLOCK = 0
const ACTION_ABORT_DESTROY_BLOCK = 1
const ACTION_STOP_DESTROY_BLOCK = 2

// Mirrors mineflayer's inventory plugin quick-bar dig guard in clickWindow.
const MINECLAYER_QUICK_BAR_START = 36
const MINECLAYER_DIG_CLICK_TIMEOUT = 500

interface ClickWindowBot {
  currentWindow?: { id?: number } | null
  lastDigTime?: number | null
  QUICK_BAR_START?: number
  clickWindow?: (slot: number, button: number, mode: number) => Promise<unknown> | unknown
}

function sleep (ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/** Vanilla Direction.get3DDataValue order: DOWN, UP, NORTH, SOUTH, WEST, EAST */
const DIRECTION_3D_ORDER: readonly Direction[] = [
  Direction.DOWN,
  Direction.UP,
  Direction.NORTH,
  Direction.SOUTH,
  Direction.WEST,
  Direction.EAST
]

function direction3DData (direction: Direction): number {
  const index = DIRECTION_3D_ORDER.indexOf(direction)
  return index === -1 ? 0 : index
}

const CLICK_TYPE_MODE: Record<ClickType, number> = {
  PICKUP: 0,
  QUICK_MOVE: 1,
  SWAP: 2,
  CLONE: 3,
  THROW: 4,
  QUICK_CRAFT: 5,
  PICKUP_ALL: 6
}

export interface ControllerHost {
  world(): WorldLike
  player(): PlayerLike
  settings(): Settings
}

export class MineflayerPlayerController implements IPlayerController {
  private readonly bot: Bot
  private readonly host: ControllerHost
  private isDestroying = false
  private destroyBlockPos: BlockPos | null = null
  private destroyProgress = 0
  private destroyTicks = 0
  private destroyDelay = 0
  private lastSentHeldSlot = -1
  private fallbackSequence = 0

  constructor (bot: Bot, host: ControllerHost) {
    this.bot = bot
    this.host = host
  }

  private nextSequence (): number {
    const fn = (this.bot as unknown as { _nextSequence?: () => number })._nextSequence
    if (typeof fn === 'function') {
      return fn.call(this.bot)
    }
    return (this.fallbackSequence = (this.fallbackSequence + 1) & 0x7fffffff)
  }

  private write (name: string, data: Record<string, unknown>): void {
    const client = (this.bot as unknown as { _client: { write(name: string, data: unknown): void } })._client
    client.write(name, data)
  }

  private sendBlockDig (status: number, pos: BlockPos, face: Direction | null): void {
    this.write('block_dig', {
      status,
      location: new Vec3(pos.x, pos.y, pos.z),
      face: face === null ? 0 : direction3DData(face),
      sequence: this.nextSequence()
    })
  }

  private sameDestroyTarget (pos: BlockPos): boolean {
    return this.isDestroying && this.destroyBlockPos !== null && this.destroyBlockPos.equals(pos)
  }

  syncHeldItem (): void {
    const selected = this.host.player().getInventory().selected
    if (selected !== this.lastSentHeldSlot) {
      this.lastSentHeldSlot = selected
      this.write('held_item_slot', { slotId: selected })
    }
  }

  hasBrokenBlock (): boolean {
    // Upstream IPlayerController#hasBrokenBlock maps to !gameMode.isHittingBlock
    return !this.isDestroying
  }

  setHittingBlock (hittingBlock: boolean): void {
    // Upstream accessor maps to MultiPlayerGameMode#isDestroying
    this.isDestroying = hittingBlock
  }

  private startDestroyBlock (pos: BlockPos, face: Direction): boolean {
    if (this.sameDestroyTarget(pos)) {
      return true
    }
    this.isDestroying = false
    const state = this.host.world().getBlockState(pos)
    if (state.isAir()) {
      return false
    }
    this.sendBlockDig(ACTION_START_DESTROY_BLOCK, pos, face)
    this.destroyProgress = 0
    this.destroyTicks = 0
    this.isDestroying = true
    this.destroyBlockPos = pos
    return true
  }

  private stopDestroyBlock (): void {
    if (this.isDestroying) {
      this.sendBlockDig(ACTION_ABORT_DESTROY_BLOCK, this.destroyBlockPos ?? BlockPos.ZERO, Direction.DOWN)
      this.isDestroying = false
      this.destroyProgress = 0
      this.destroyTicks = 0
      this.destroyDelay = 0
    }
  }

  /**
   * Vanilla BlockState#getDestroyProgress per tick: toolSpeed / hardness / (canHarvest ? 30 : 100),
   * with Efficiency, Haste/Conduit Power, Mining Fatigue, water and airborne penalties.
   */
  /**
   * Vanilla Player#getDestroyProgress per tick: ToolSet.calculateSpeedVsBlock gives
   * toolSpeed/hardness/(canHarvest?30:100) (including Efficiency), scaled here by the status
   * effects and the underwater/airborne penalties from Player#getDestroyProgress.
   */
  private destroyDelta (state: BlockState): number {
    const player = this.host.player()
    if (player.isCreative()) {
      return 1
    }
    const item = player.getItemInHand()
    let delta = ToolSet.calculateSpeedVsBlock(item.isEmpty() ? null : item, state)
    if (delta < 0) {
      return 0
    }
    const enchantments = item.enchantments ?? []
    const getEnchant = (name: string): number => {
      for (const ench of enchantments) {
        if (ench.name.includes(name)) return ench.level
      }
      return 0
    }
    const effects = (this.bot.entity as unknown as { effects?: Record<number, { amplifier?: number }> }).effects ?? {}
    const getEffect = (name: string): number => {
      const descriptor = registry.effectsByName[name]
      if (descriptor === undefined) return 0
      const info = effects[descriptor.id]
      return info === undefined ? 0 : (info.amplifier ?? 0) + 1
    }
    const haste = Math.max(getEffect('Haste'), getEffect('ConduitPower'))
    if (haste > 0) {
      delta *= 1 + 0.2 * haste
    }
    const fatigue = getEffect('MiningFatigue')
    if (fatigue > 0) {
      delta *= Math.pow(0.3, Math.min(fatigue, 4))
    }
    if (player.isInWater() && getEnchant('aqua_affinity') === 0) {
      delta /= 5
    }
    if (!player.onGround()) {
      delta /= 5
    }
    return delta
  }

  onPlayerDamageBlock (pos: BlockPos, side: Direction): boolean {
    // continueDestroyBlock
    this.syncHeldItem()
    if (this.destroyDelay > 0) {
      --this.destroyDelay
      return true
    }
    if (this.sameDestroyTarget(pos)) {
      const state = this.host.world().getBlockState(pos)
      if (state.isAir()) {
        this.isDestroying = false
        return false
      }
      this.destroyProgress += this.destroyDelta(state)
      this.destroyTicks++
      if (this.destroyProgress >= 1) {
        this.isDestroying = false
        this.sendBlockDig(ACTION_STOP_DESTROY_BLOCK, pos, side)
        this.destroyProgress = 0
        this.destroyTicks = 0
        this.destroyDelay = 5
      }
      return true
    }
    return this.startDestroyBlock(pos, side)
  }

  resetBlockRemoving (): void {
    this.stopDestroyBlock()
  }

  /** Upstream IPlayerControllerMP#setDestroyDelay accessor. */
  setDestroyDelay (delay: number): void {
    this.destroyDelay = delay
  }

  clickBlock (loc: BlockPos, face: Direction): boolean {
    return this.startDestroyBlock(loc, face)
  }

  windowClick (windowId: number, slotId: number, mouseButton: number, clickType: ClickType, _player: PlayerLike): void {
    const mode = CLICK_TYPE_MODE[clickType]
    const bot = this.bot as unknown as ClickWindowBot
    const clickWindow = bot.clickWindow
    if (typeof clickWindow !== 'function') {
      throw new Error('mineflayer clickWindow is not available')
    }
    if (windowId !== 0 && windowId !== this.host.player().containerMenu.containerId) {
      throw new Error(`windowClick: unsupported windowId ${windowId}`)
    }
    if (windowId === 0 && bot.currentWindow !== null && bot.currentWindow !== undefined) {
      // mineflayer's clickWindow picks `bot.currentWindow || bot.inventory` internally and has
      // no windowId argument. The upstream click names window 0 explicitly (player inventory),
      // so hide the open container only for the synchronous window selection inside clickWindow,
      // and restore it immediately after; wait out mineflayer's quick-bar dig delay first so the
      // selection is synchronous and currentWindow is never left null across an await.
      const run = async (): Promise<void> => {
        while (
          slotId >= (bot.QUICK_BAR_START ?? MINECLAYER_QUICK_BAR_START) &&
          bot.lastDigTime !== null &&
          bot.lastDigTime !== undefined &&
          Date.now() - bot.lastDigTime < MINECLAYER_DIG_CLICK_TIMEOUT
        ) {
          await sleep(MINECLAYER_DIG_CLICK_TIMEOUT - (Date.now() - bot.lastDigTime))
        }
        const openWindow = bot.currentWindow
        if (openWindow === null || openWindow === undefined) {
          await clickWindow.call(bot, slotId, mouseButton, mode)
          return
        }
        bot.currentWindow = null
        let result: Promise<unknown>
        try {
          result = Promise.resolve(clickWindow.call(bot, slotId, mouseButton, mode))
        } finally {
          if (bot.currentWindow === null) {
            bot.currentWindow = openWindow
          }
        }
        await result
      }
      run().catch((err: unknown) => {
        console.error('baritone-mf: windowClick failed', err)
      })
      return
    }
    // mineflayer's clickWindow does client-side window prediction and writes window_click
    Promise.resolve(clickWindow.call(bot, slotId, mouseButton, mode)).catch((err: unknown) => {
      console.error('baritone-mf: windowClick failed', err)
    })
  }

  getGameType (): GameMode {
    const mode = (this.bot as unknown as { game?: { gameMode?: string } }).game?.gameMode
    if (mode === 'creative' || mode === 'adventure' || mode === 'spectator') return mode
    return 'survival'
  }

  processRightClickBlock (player: PlayerLike, _world: WorldLike, hand: InteractionHand, result: BlockHitResult): InteractionResult {
    this.syncHeldItem()
    const blockPos = result.getBlockPos()
    const location = result.getLocation()
    this.write('block_place', {
      hand: hand === 'off_hand' ? 1 : 0,
      location: new Vec3(blockPos.x, blockPos.y, blockPos.z),
      direction: direction3DData(result.getDirection()),
      cursorX: location.x - blockPos.x,
      cursorY: location.y - blockPos.y,
      cursorZ: location.z - blockPos.z,
      insideBlock: result.isInside(),
      worldBorderHit: false,
      sequence: this.nextSequence()
    })
    // Vanilla MultiPlayerGameMode#useItemOn returns ItemStack#useOn's result: blocks place via
    // BlockItem#useOn (SUCCESS), while use-only items such as buckets return PASS and the caller
    // (BlockPlaceHelper, mirroring Minecraft#startUseItem) then sends processRightClick/use_item.
    // Mineflayer has no client-side item predicate to predict useOn here, so report PASS (not
    // consumed) and let the follow-up use_item run; BlockItem#use is a no-op, and items that
    // only act through use_item (water bucket, empty bucket, pearls, etc.) now work.
    const inventory = player.getInventory?.()
    const held = hand === 'main_hand'
      ? player.getItemInHand?.() ?? null
      : inventory?.offhand?.[0] ?? null
    const heldEmpty = held === null || held.isEmpty()
    if (heldEmpty) {
      // Vanilla clients predict useWithoutItem locally and stop the hand loop on SUCCESS; with
      // no client-side block prediction here, an empty hand that continues to the off hand would
      // send a second block_place and toggle doors/buttons/trapdoors twice. Stop the loop unless
      // the other hand holds an item that may act on use (e.g. an off-hand water bucket).
      const otherHandItem = hand === 'main_hand'
        ? inventory?.offhand?.[0] ?? null
        : player.getItemInHand?.() ?? null
      if (otherHandItem === null || otherHandItem.isEmpty()) {
        return 'SUCCESS'
      }
    }
    return 'PASS'
  }

  processRightClick (player: PlayerLike, _world: WorldLike, hand: InteractionHand): InteractionResult {
    this.write('use_item', {
      hand: hand === 'off_hand' ? 1 : 0,
      sequence: this.nextSequence(),
      rotation: { x: player.getYRot(), y: player.getXRot() }
    })
    return 'SUCCESS'
  }

  getBlockReachDistance (): number {
    if (this.getGameType() === 'creative') {
      return 5.0
    }
    return this.host.settings().blockReachDistance.value
  }
}
