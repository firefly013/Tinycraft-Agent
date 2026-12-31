import { describe, expect, it } from 'vitest'
import { buildCalculationContextSnapshot } from '../../src/worker/contextSnapshot'
import { applySettingsSnapshot } from '../../src/worker/settingsSnapshot'
import { Settings } from '../../src/api/Settings'
import type { ItemLike } from '../../src/api/utils/PlayerLike'
import {
  EMPTY_ITEM,
  TestContext,
  TestPlayer,
  TestWorld,
  fakeWorldData,
  item,
  makeTestBaritone
} from '../pathing/movement/helpers'

describe('buildCalculationContextSnapshot', () => {
  it('captures settings, inventory, equipment, food, effects and world bounds', () => {
    const settings = new Settings()
    settings.allowParkour.value = true
    settings.costHeuristic.value = 4.2

    const player = new TestPlayer({
      food: 14,
      selected: 2,
      items: [
        item('diamond_pickaxe', 1, [{ name: 'efficiency', level: 5 }]),
        item('dirt', 10),
        item('water_bucket', 1)
      ],
      offhand: [item('shield', 1)],
      equipment: {
        head: item('iron_helmet', 1),
        chest: EMPTY_ITEM,
        feet: item('diamond_boots', 1, [{ name: 'frost_walker', level: 2 }])
      },
      effects: { Haste: 1, JumpBoost: 0 }
    })
    const world = new TestWorld()
    const ctx = new TestContext({
      world,
      player,
      settings,
      worldData: fakeWorldData({ dimension: { name: 'overworld', logicalHeight: 384, minY: -64 } })
    })
    const baritone = makeTestBaritone(ctx)

    const snapshot = buildCalculationContextSnapshot(baritone, { minX: -100, maxX: 100, minZ: -50, maxZ: 50 })

    expect(snapshot.minY).toBe(-64)
    expect(snapshot.maxY).toBe(319)
    expect(snapshot.dimensionName).toBe('overworld')
    expect(snapshot.worldBorder).toEqual({ minX: -100, maxX: 100, minZ: -50, maxZ: 50 })

    expect(snapshot.player.foodLevel).toBe(14)
    expect(snapshot.player.creative).toBe(false)
    expect(snapshot.player.attributes).toEqual({})
    expect(snapshot.player.effects).toEqual([
      { name: 'Haste', amplifier: 1 },
      { name: 'JumpBoost', amplifier: 0 }
    ])

    expect(snapshot.player.inventory.items).toHaveLength(36)
    expect(snapshot.player.inventory.items[0]).toEqual({
      type: 0,
      name: 'diamond_pickaxe',
      count: 1,
      enchantments: [{ name: 'efficiency', level: 5 }]
    })
    expect(snapshot.player.inventory.items[1]!.name).toBe('dirt')
    expect(snapshot.player.inventory.items[1]!.count).toBe(10)
    expect(snapshot.player.inventory.selected).toBe(2)
    expect(snapshot.player.inventory.offhand.map(i => i.name)).toEqual(['shield'])

    expect(snapshot.player.equipment?.head?.name).toBe('iron_helmet')
    expect(snapshot.player.equipment?.feet).toEqual({
      type: 0,
      name: 'diamond_boots',
      count: 1,
      enchantments: [{ name: 'frost_walker', level: 2 }]
    })
    expect(snapshot.player.equipment?.mainhand?.name).toBe('water_bucket')
    expect(snapshot.player.equipment?.offhand?.name).toBe('shield')
    expect(snapshot.player.equipment?.chest).toBeUndefined()

    // Settings round-trip through the snapshot into a fresh worker-side Settings instance.
    const copy = new Settings()
    applySettingsSnapshot(copy, snapshot.settings)
    expect(copy.allowParkour.value).toBe(true)
    expect(copy.costHeuristic.value).toBeCloseTo(4.2)
  })

  it('captures item durability from getDamageValue/getMaxDamage', () => {
    const wornPickaxe: ItemLike = {
      ...item('diamond_pickaxe', 1),
      getDamageValue: () => 1555,
      getMaxDamage: () => 1561
    }
    const wornBoots: ItemLike = {
      ...item('diamond_boots', 1),
      getDamageValue: () => 3,
      getMaxDamage: () => 429
    }
    const player = new TestPlayer({
      items: [wornPickaxe],
      equipment: { feet: wornBoots }
    })
    const ctx = new TestContext({
      player,
      worldData: fakeWorldData({ dimension: { name: 'overworld', logicalHeight: 384, minY: -64 } })
    })
    const snapshot = buildCalculationContextSnapshot(makeTestBaritone(ctx), { minX: -1, maxX: 1, minZ: -1, maxZ: 1 })

    expect(snapshot.player.inventory.items[0]).toMatchObject({
      name: 'diamond_pickaxe',
      damage: 1555,
      maxDamage: 1561
    })
    expect(snapshot.player.equipment?.feet).toMatchObject({
      name: 'diamond_boots',
      damage: 3,
      maxDamage: 429
    })
    // Items without durability accessors omit the durability fields.
    expect('damage' in snapshot.player.inventory.items[1]!).toBe(false)
    expect('maxDamage' in snapshot.player.inventory.items[1]!).toBe(false)
  })
})
