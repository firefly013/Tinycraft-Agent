import { describe, expect, it } from 'vitest'
import registryLoader from 'prismarine-registry'
import { InventoryBehavior } from '../../src/behavior/InventoryBehavior'
import { TickEvent, TickType } from '../../src/api/event/events/TickEvent'
import { EventState } from '../../src/api/event/events/type/EventState'
import { Settings } from '../../src/api/Settings'
import { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import type { IBaritone } from '../../src/api/IBaritone'
import type { ItemLike, PlayerLike } from '../../src/api/utils/PlayerLike'
import type { IPlayerController } from '../../src/api/utils/IPlayerController'
import type { IWorldData } from '../../src/api/cache/IWorldData'
import type { WorldLike } from '../../src/api/utils/WorldLike'
import type { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import type { EntityLike } from '../../src/api/utils/EntityLike'
import type { HitResult } from '../../src/api/utils/HitResult'

const registry = registryLoader('1.21.4')

function item (name: string, count = 1, extra: Partial<ItemLike> = {}): ItemLike {
  const entry = (registry.itemsByName as Record<string, { id: number } | undefined>)[name]
  return {
    type: entry?.id ?? 0,
    name,
    count,
    enchantments: [],
    isEmpty: () => false,
    getDamageValue: () => 0,
    getMaxDamage: () => extra.getMaxDamage ? extra.getMaxDamage() : 0,
    ...extra
  }
}

function emptyItem (): ItemLike {
  return { type: 0, name: 'air', count: 0, enchantments: [], isEmpty: () => true, getDamageValue: () => 0, getMaxDamage: () => 0 }
}

function setup (opts: { pathing?: boolean; stationary?: () => boolean } = {}) {
  const settings = new Settings()
  settings.allowInventory.value = true
  settings.acceptableThrowawayItems.value = ['dirt']
  const items: ItemLike[] = new Array(36).fill(null).map(() => emptyItem())
  const offhand: ItemLike[] = [emptyItem()]
  let selected = 0
  const clicks: { windowId: number; slotId: number; mouseButton: number; clickType: string }[] = []
  const player = {
    getInventory: () => ({
      get items () { return items },
      get selected () { return selected },
      set selected (v: number) { selected = v },
      get offhand () { return offhand },
      getItem: (s: number) => items[s] ?? emptyItem()
    }),
    inventoryMenu: { containerId: 0 },
    containerMenu: { containerId: 0 }
  } as unknown as PlayerLike
  const controller = {
    windowClick: (windowId: number, slotId: number, mouseButton: number, clickType: string) => {
      clicks.push({ windowId, slotId, mouseButton, clickType })
    }
  } as unknown as IPlayerController
  const world = {} as unknown as WorldLike
  const worldData = {} as unknown as IWorldData
  class Ctx extends IPlayerContext {
    player (): PlayerLike { return player }
    playerController (): IPlayerController { return controller }
    world (): WorldLike { return world }
    worldData (): IWorldData { return worldData }
    objectMouseOver (): HitResult | null { return null }
    viewerPos (): BetterBlockPos { return { x: 0, y: 64, z: 0 } as unknown as BetterBlockPos }
    entities (): Iterable<EntityLike> { return [] }
  }
  const ctx = new Ctx()
  const logs: string[] = []
  const baritone = {
    settings: () => settings,
    getPlayerContext: () => ctx,
    getPathingBehavior: () => ({ isPathing: () => opts.pathing ?? false }),
    getInventoryPauserProcess: () => ({ stationaryForInventoryMove: () => opts.stationary?.() ?? true }),
    logDirect: (m: string) => logs.push(m),
    logNotification: (m: string) => logs.push(m),
    logDebug: (m: string) => logs.push(m)
  } as unknown as IBaritone
  const behavior = new InventoryBehavior(baritone)
  return { behavior, settings, items, offhand, clicks, getSelected: () => selected, baritone, ctx }
}

const tickIn = () => new TickEvent(EventState.PRE, TickType.IN, 0)
const tickOut = () => new TickEvent(EventState.POST, TickType.OUT, 0)

describe('InventoryBehavior', () => {
  it('does nothing when allowInventory is off', () => {
    const { behavior, settings, items, clicks } = setup({ pathing: true })
    settings.allowInventory.value = false
    items[10] = item('dirt')
    behavior.onTick(tickIn())
    expect(clicks).toEqual([])
  })

  it('moves throwaway and pickaxe to hotbar while pathing, respecting ticksBetweenInventoryMoves', () => {
    const { behavior, items, clicks } = setup({ pathing: true })
    items[10] = item('dirt')
    items[12] = item('diamond_pickaxe')
    behavior.onTick(tickIn())
    // first tick: throwaway swap happens (slot 10, hotbar 8); pickaxe is deferred by tick pacing
    expect(clicks).toEqual([{ windowId: 0, slotId: 10, mouseButton: 8, clickType: 'SWAP' }])
    // simulate the swap taking effect in the inventory
    items[8] = items[10]!
    items[10] = emptyItem()
    behavior.onTick(tickIn())
    expect(clicks).toEqual([
      { windowId: 0, slotId: 10, mouseButton: 8, clickType: 'SWAP' },
      { windowId: 0, slotId: 12, mouseButton: 0, clickType: 'SWAP' }
    ])
  })

  it('ignores OUT tick events', () => {
    const { behavior, items, clicks } = setup({ pathing: true })
    items[10] = item('dirt')
    behavior.onTick(tickOut())
    expect(clicks).toEqual([])
  })

  it('selects a hotbar throwaway item', () => {
    const { behavior, items, getSelected } = setup()
    items[3] = item('dirt')
    expect(behavior.throwaway(true, s => s.name === 'dirt')).toBe(true)
    expect(getSelected()).toBe(3)
  })

  it('handles the offhand throwaway case by selecting an empty or pickaxe slot', () => {
    const { behavior, items, offhand, getSelected } = setup()
    items[0] = item('stone')
    items[1] = item('stone')
    items[2] = item('diamond_pickaxe')
    offhand[0] = item('dirt')
    expect(behavior.throwaway(true, s => s.name === 'dirt')).toBe(true)
    expect(getSelected()).toBe(2)
  })

  it('moves a main-inventory throwaway into hotbar slot 7 when allowInventory is on', () => {
    const { behavior, items, clicks, getSelected } = setup()
    items[20] = item('dirt')
    behavior.ticksSinceLastInventoryMove = 5
    expect(behavior.throwaway(true, s => s.name === 'dirt')).toBe(true)
    expect(clicks).toEqual([{ windowId: 0, slotId: 20, mouseButton: 7, clickType: 'SWAP' }])
    expect(getSelected()).toBe(7)
  })

  it('prefers a hotbar throwaway over a main-inventory copy', () => {
    const { behavior, items, clicks, getSelected } = setup()
    items[4] = item('dirt')
    items[20] = item('dirt')
    behavior.ticksSinceLastInventoryMove = 5
    expect(behavior.throwaway(true, s => s.name === 'dirt')).toBe(true)
    expect(getSelected()).toBe(4)
    expect(clicks).toEqual([])
  })

  it('does not request a swap when select is false', () => {
    const { behavior, items, clicks, getSelected } = setup()
    items[20] = item('dirt')
    behavior.ticksSinceLastInventoryMove = 5
    expect(behavior.throwaway(false, s => s.name === 'dirt')).toBe(true)
    expect(clicks).toEqual([])
    expect(getSelected()).toBe(0)
  })

  it('keeps the offhand rules: selects an empty hotbar slot instead of swapping in main inventory', () => {
    const { behavior, items, offhand, clicks, getSelected } = setup()
    items[20] = item('dirt')
    offhand[0] = item('dirt')
    behavior.ticksSinceLastInventoryMove = 5
    expect(behavior.throwaway(true, s => s.name === 'dirt')).toBe(true)
    expect(getSelected()).toBe(0)
    expect(clicks).toEqual([])
  })

  it('returns false for an offhand match when no hotbar slot is empty or a pickaxe and allowInventory is off', () => {
    const { behavior, settings, items, offhand, clicks } = setup()
    settings.allowInventory.value = false
    for (let i = 0; i < 9; i++) items[i] = item('stone')
    offhand[0] = item('dirt')
    expect(behavior.throwaway(true, s => s.name === 'dirt')).toBe(false)
    expect(clicks).toEqual([])
  })

  it('defers a swap until ticksBetweenInventoryMoves and replays it on the next tick', () => {
    const { behavior, items, clicks, getSelected } = setup()
    items[20] = item('dirt')
    // ticksSinceLastInventoryMove starts at 0, default ticksBetweenInventoryMoves is 1.
    expect(behavior.throwaway(true, s => s.name === 'dirt')).toBe(true)
    expect(clicks).toEqual([])
    expect(getSelected()).toBe(7)
    expect(behavior.lastTickRequestedMove).toEqual([20, 7])

    behavior.onTick(tickIn())
    expect(clicks).toEqual([{ windowId: 0, slotId: 20, mouseButton: 7, clickType: 'SWAP' }])
    expect(behavior.lastTickRequestedMove).toBeNull()
  })

  it('honors inventoryMoveOnlyIfStationary and retries once stationary', () => {
    let stationary = false
    const { behavior, settings, items, clicks } = setup({ stationary: () => stationary })
    settings.inventoryMoveOnlyIfStationary.value = true
    behavior.ticksSinceLastInventoryMove = 5
    items[20] = item('dirt')
    expect(behavior.throwaway(true, s => s.name === 'dirt')).toBe(true)
    expect(clicks).toEqual([])
    expect(behavior.lastTickRequestedMove).toEqual([20, 7])

    stationary = true
    behavior.onTick(tickIn())
    expect(clicks).toEqual([{ windowId: 0, slotId: 20, mouseButton: 7, clickType: 'SWAP' }])
  })

  it('hasGenericThrowaway detects acceptable items anywhere in the inventory', () => {
    const { behavior, items } = setup()
    expect(behavior.hasGenericThrowaway()).toBe(false)
    items[30] = item('dirt')
    expect(behavior.hasGenericThrowaway()).toBe(true)
  })

  it('picks an empty hotbar slot for a temporary item, falling back to any allowed slot', () => {
    const { behavior, items } = setup()
    items[2] = item('stone')
    // 1,3,4,5,6,7 are empty -> candidates are exactly those
    const slot = behavior.getTempHotbarSlot(i => i === 3)
    expect([1, 4, 5, 6, 7]).toContain(slot)
    // fill all of 1..7 -> fallback to any non-disallowed slot
    for (let i = 1; i < 8; i++) items[i] = item('stone')
    expect(behavior.getTempHotbarSlot(i => i === 3)).toBeGreaterThanOrEqual(1)
    expect(behavior.getTempHotbarSlot(() => true)).toBeNull()
  })
})
