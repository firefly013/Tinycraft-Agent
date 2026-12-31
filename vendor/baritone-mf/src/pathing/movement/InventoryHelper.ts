// Ported from Baritone (LGPL-3.0): net.minecraft.world.entity.player.Inventory#isHotbarSlot
// and #findSlotMatchingItem.
//
// Throwaway selection lives on InventoryBehavior (throwaway / selectThrowawayForLocation /
// hasGenericThrowaway). Movement code reaches it through getInventoryBehavior(), the headless
// equivalent of upstream ((Baritone) baritone).getInventoryBehavior().

import type { IBaritone } from '../../api/IBaritone'
import type { PlayerLike } from '../../api/utils/PlayerLike'
import type { InventoryBehavior } from '../../behavior/InventoryBehavior'

function normalize (name: string): string {
  return name.startsWith('minecraft:') ? name.slice(10) : name
}

export function isHotbarSlot (slot: number): boolean {
  return slot >= 0 && slot < 9
}

export function findSlotMatchingItem (player: PlayerLike, itemName: string): number {
  const target = normalize(itemName)
  const items = player.getInventory().items
  for (let i = 0; i < items.length; i++) {
    const stack = items[i]!
    if (!stack.isEmpty() && normalize(stack.name) === target) {
      return i
    }
  }
  return -1
}

/**
 * Upstream movement code casts IBaritone to Baritone to reach InventoryBehavior. IBaritone
 * keeps the getter optional for minimal test doubles, so fail loudly when absent.
 */
export function getInventoryBehavior (baritone: IBaritone): InventoryBehavior {
  const behavior = baritone.getInventoryBehavior?.()
  if (behavior === undefined) {
    throw new Error('Baritone.getInventoryBehavior() is not available')
  }
  return behavior
}
