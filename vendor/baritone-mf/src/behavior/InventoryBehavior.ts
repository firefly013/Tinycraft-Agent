// Ported from Baritone (LGPL-3.0): src/main/java/baritone/behavior/InventoryBehavior.java

import { Vec3 } from 'vec3'
import { Behavior } from './Behavior'
import { TickType, type TickEvent } from '../api/event/events/TickEvent'
import { Blocks } from '../utils/Blocks'
import { BlockState } from '../utils/BlockState'
import { BlockPos } from '../api/utils/BlockPos'
import { BlockStateInterface } from '../utils/BlockStateInterface'
import { ToolSet } from '../utils/ToolSet'
import { Direction } from '../api/utils/Direction'
import { BlockHitResult } from '../api/utils/HitResult'
import { BlockPlaceContext, blockForBlockItem, getStateForPlacement } from '../utils/BlockPlacement'
import type { IBaritone } from '../api/IBaritone'
import type { ItemLike } from '../api/utils/PlayerLike'
import type { BlockDef } from '../utils/BlockState'

function normalize (name: string): string {
  return name.startsWith('minecraft:') ? name.slice(10) : name
}

function isPickaxeItem (item: ItemLike): boolean {
  return normalize(item.name).endsWith('_pickaxe')
}

interface InventoryPauserHook {
  stationaryForInventoryMove(): boolean
}

interface BuilderHook {
  placeAt(x: number, y: number, z: number, existing: BlockState): BlockState | null
}

export class InventoryBehavior extends Behavior {
  ticksSinceLastInventoryMove = 0
  lastTickRequestedMove: [number, number] | null = null

  constructor (baritone: IBaritone) {
    super(baritone)
  }

  override onTick (event: TickEvent): void {
    if (!this.baritone.settings().allowInventory.value) {
      return
    }
    if (event.getType() === TickType.OUT) {
      return
    }
    if (this.ctx.player().containerMenu.containerId !== this.ctx.player().inventoryMenu.containerId) {
      // we have a crafting table or a chest or something open
      return
    }
    this.ticksSinceLastInventoryMove++
    if (this.baritone.getPathingBehavior().isPathing()) {
      const throwaway = this.firstValidThrowaway()
      if (throwaway >= 9) { // aka there are none on the hotbar, but there are some in main inventory
        this.requestSwapWithHotBar(throwaway, 8)
      }
      const pick = this.bestToolAgainst(Blocks.STONE!, isPickaxeItem)
      if (pick >= 9) {
        this.requestSwapWithHotBar(pick, 0)
      }
    }
    if (this.lastTickRequestedMove !== null) {
      this.baritone.logDebug('Remembering to move ' + this.lastTickRequestedMove[0] + ' ' + this.lastTickRequestedMove[1] + ' from a previous tick')
      this.requestSwapWithHotBar(this.lastTickRequestedMove[0], this.lastTickRequestedMove[1])
    }
  }

  attemptToPutOnHotbar (inMainInvy: number, disallowedHotbar: (i: number) => boolean): boolean {
    const destination = this.getTempHotbarSlot(disallowedHotbar)
    if (destination !== null) {
      if (!this.requestSwapWithHotBar(inMainInvy, destination)) {
        return false
      }
    }
    return true
  }

  getTempHotbarSlot (disallowedHotbar: (i: number) => boolean): number | null {
    // we're using 0 and 8 for pickaxe and throwaway
    const candidates: number[] = []
    const items = this.ctx.player().getInventory().items
    for (let i = 1; i < 8; i++) {
      if (items[i]!.isEmpty() && !disallowedHotbar(i)) {
        candidates.push(i)
      }
    }
    if (candidates.length === 0) {
      for (let i = 1; i < 8; i++) {
        if (!disallowedHotbar(i)) {
          candidates.push(i)
        }
      }
    }
    if (candidates.length === 0) {
      return null
    }
    return candidates[Math.floor(Math.random() * candidates.length)]!
  }

  private requestSwapWithHotBar (inInventory: number, inHotbar: number): boolean {
    this.lastTickRequestedMove = [inInventory, inHotbar]
    const settings = this.baritone.settings()
    if (this.ticksSinceLastInventoryMove < settings.ticksBetweenInventoryMoves.value) {
      this.baritone.logDebug('Inventory move requested but delaying ' + this.ticksSinceLastInventoryMove + ' ' + settings.ticksBetweenInventoryMoves.value)
      return false
    }
    if (settings.inventoryMoveOnlyIfStationary.value && !this.stationaryForInventoryMove()) {
      this.baritone.logDebug('Inventory move requested but delaying until stationary')
      return false
    }
    this.ctx.playerController().windowClick(
      this.ctx.player().inventoryMenu.containerId,
      inInventory < 9 ? inInventory + 36 : inInventory,
      inHotbar,
      'SWAP',
      this.ctx.player()
    )
    this.ticksSinceLastInventoryMove = 0
    this.lastTickRequestedMove = null
    return true
  }

  private stationaryForInventoryMove (): boolean {
    // InventoryPauserProcess is ported in Phase 2; until then the hook is optional.
    const host = this.baritone as unknown as { getInventoryPauserProcess?: () => InventoryPauserHook }
    const pauser = typeof host.getInventoryPauserProcess === 'function' ? host.getInventoryPauserProcess() : undefined
    return pauser !== undefined ? pauser.stationaryForInventoryMove() : false
  }

  private firstValidThrowaway (): number {
    // TODO offhand idk
    const items = this.ctx.player().getInventory().items
    const acceptable = this.baritone.settings().acceptableThrowawayItems.value.map(normalize)
    for (let i = 0; i < items.length; i++) {
      if (acceptable.includes(normalize(items[i]!.name))) {
        return i
      }
    }
    return -1
  }

  private bestToolAgainst (against: BlockDef, isClass: (item: ItemLike) => boolean): number {
    const items = this.ctx.player().getInventory().items
    const settings = this.baritone.settings()
    const againstState = BlockState.fromName(against.name)
    let bestInd = -1
    let bestSpeed = -1
    for (let i = 0; i < items.length; i++) {
      const stack = items[i]!
      if (stack.isEmpty()) {
        continue
      }
      const maxDamage = stack.getMaxDamage?.() ?? 0
      if (settings.itemSaver.value && ((stack.getDamageValue?.() ?? 0) + settings.itemSaverThreshold.value) >= maxDamage && maxDamage > 1) {
        continue
      }
      if (isClass(stack)) {
        const speed = ToolSet.calculateSpeedVsBlock(stack, againstState)
        if (speed > bestSpeed) {
          bestSpeed = speed
          bestInd = i
        }
      }
    }
    return bestInd
  }

  hasGenericThrowaway (): boolean {
    for (const itemName of this.baritone.settings().acceptableThrowawayItems.value) {
      const target = normalize(itemName)
      if (this.throwaway(false, stack => normalize(stack.name) === target)) {
        return true
      }
    }
    return false
  }

  selectThrowawayForLocation (select: boolean, x: number, y: number, z: number): boolean {
    const host = this.baritone as unknown as { getBuilderProcess?: () => BuilderHook }
    const builder = typeof host.getBuilderProcess === 'function' ? host.getBuilderProcess() : undefined
    let maybe: BlockState | null = null
    if (builder !== undefined) {
      const existing = this.baritone.bsi?.get0(x, y, z) ??
        BlockStateInterface.get(this.ctx, new BlockPos(x, y, z))
      maybe = builder.placeAt(x, y, z, existing)
    }
    const player = this.ctx.player()
    const placementContext = (stack: ItemLike): BlockPlaceContext => {
      const pos = player.position()
      const hit = new BlockHitResult(
        new Vec3(pos.x, pos.y, pos.z),
        Direction.UP,
        this.ctx.playerFeet(),
        false
      )
      return new BlockPlaceContext(this.ctx.world(), player, 'main_hand', stack, hit)
    }
    if (maybe !== null && this.throwaway(select, stack => {
      const block = blockForBlockItem(stack)
      if (block === null) return false
      const wouldBePlaced = getStateForPlacement(block, placementContext(stack))
      return wouldBePlaced !== null && wouldBePlaced.stateId === maybe!.stateId
    })) {
      return true // gotem
    }
    if (maybe !== null && this.throwaway(select, stack => {
      const block = blockForBlockItem(stack)
      return block !== null && block.id === maybe!.getBlock().id
    })) {
      return true
    }
    for (const itemName of this.baritone.settings().acceptableThrowawayItems.value) {
      const target = normalize(itemName)
      if (this.throwaway(select, stack => normalize(stack.name) === target)) {
        return true
      }
    }
    return false
  }

  throwaway (select: boolean, desired: (stack: ItemLike) => boolean): boolean {
    return this.throwawayWithInventory(select, desired, this.baritone.settings().allowInventory.value)
  }

  throwawayWithInventory (select: boolean, desired: (stack: ItemLike) => boolean, allowInventory: boolean): boolean {
    const p = this.ctx.player()
    const inventory = p.getInventory()
    const inv = inventory.items
    for (let i = 0; i < 9; i++) {
      const item = inv[i]!
      if (desired(item)) {
        if (select) {
          inventory.selected = i
        }
        return true
      }
    }
    const offhand = inventory.offhand[0]
    if (offhand !== undefined && desired(offhand)) {
      // main hand takes precedence over off hand
      // that means that if we have block A selected in main hand and block B in off hand, right clicking places block B
      // we've already checked above ^ and the main hand can't possible have an acceptablethrowawayitem
      // so we need to select in the main hand something that doesn't right click
      // so not a shovel, not a hoe, not a block, etc
      for (let i = 0; i < 9; i++) {
        const item = inv[i]!
        if (item.isEmpty() || isPickaxeItem(item)) {
          if (select) {
            inventory.selected = i
          }
          return true
        }
      }
    }

    if (allowInventory) {
      for (let i = 9; i < 36; i++) {
        if (desired(inv[i]!)) {
          if (select) {
            this.requestSwapWithHotBar(i, 7)
            inventory.selected = 7
          }
          return true
        }
      }
    }

    return false
  }
}
