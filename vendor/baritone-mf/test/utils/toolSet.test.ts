import { describe, expect, it } from 'vitest'
import registryFactory from 'prismarine-registry'
import { ToolSet, type ToolSetPlayer } from '../../src/utils/ToolSet'
import { Settings } from '../../src/api/Settings'
import { BlockState } from '../../src/utils/BlockState'
import { MobEffects } from '../../src/api/utils/MobEffects'
import type { InventoryLike, ItemLike } from '../../src/api/utils/PlayerLike'

interface RegistryItem { id: number; maxDurability?: number }
const registry = registryFactory('1.21.4') as unknown as { itemsByName: Record<string, RegistryItem> }

interface TestItem extends ItemLike {
  durabilityUsed?: number
  maxDurability?: number
}

function makeItem (
  name: string,
  opts: { enchantments?: { name: string; level: number }[]; durabilityUsed?: number; maxDurability?: number } = {}
): TestItem {
  const info = registry.itemsByName[name]
  if (!info) throw new Error(`Unknown item ${name}`)
  return {
    type: info.id,
    name,
    count: 1,
    enchantments: opts.enchantments ?? [],
    durabilityUsed: opts.durabilityUsed ?? 0,
    maxDurability: opts.maxDurability ?? info.maxDurability ?? 0,
    isEmpty: () => false
  }
}

const EMPTY: ItemLike = {
  type: 0,
  name: 'air',
  count: 0,
  enchantments: [],
  isEmpty: () => true
}

function makePlayer (
  slots: Array<ItemLike | null>,
  opts: { effects?: Record<string, number>; selected?: number } = {}
): ToolSetPlayer & { inventory: InventoryLike; effects: Map<string, number> } {
  const inventory: InventoryLike = {
    items: slots.map(slot => slot ?? EMPTY),
    selected: opts.selected ?? 0,
    offhand: [],
    getItem (slot: number): ItemLike {
      return slots[slot] ?? EMPTY
    }
  }
  const effects = new Map<string, number>(Object.entries(opts.effects ?? {}))
  return {
    inventory,
    effects,
    getInventory: () => inventory,
    hasEffect: (name: string) => effects.has(name),
    getEffect: (name: string) => {
      const amplifier = effects.get(name)
      return amplifier === undefined ? null : { getAmplifier: () => amplifier }
    }
  }
}

const stone = BlockState.fromName('stone')
const stoneDef = stone.getBlock()
const glassDef = BlockState.fromName('glass').getBlock()
const leavesDef = BlockState.fromName('oak_leaves').getBlock()
const ironOre = BlockState.fromName('iron_ore')
const obsidian = BlockState.fromName('obsidian')
const dirt = BlockState.fromName('dirt')
const leaves = BlockState.fromName('oak_leaves')
const cobweb = BlockState.fromName('cobweb')
const bedrock = BlockState.fromName('bedrock')
const chest = BlockState.fromName('chest')
const chestDef = chest.getBlock()

function diamond (opts?: { enchantments?: { name: string; level: number }[] }): ItemLike {
  return makeItem('diamond_pickaxe', opts)
}
function stonePick (opts?: { enchantments?: { name: string; level: number }[] }): ItemLike {
  return makeItem('stone_pickaxe', opts)
}
function woodenPick (opts?: { enchantments?: { name: string; level: number }[] }): ItemLike {
  return makeItem('wooden_pickaxe', opts)
}

describe('ToolSet.calculateSpeedVsBlock', () => {
  it('prefers faster tool materials for stone', () => {
    const diamondSpeed = ToolSet.calculateSpeedVsBlock(diamond(), stone)
    const stoneSpeed = ToolSet.calculateSpeedVsBlock(stonePick(), stone)
    const woodenSpeed = ToolSet.calculateSpeedVsBlock(woodenPick(), stone)
    const handSpeed = ToolSet.calculateSpeedVsBlock(EMPTY, stone)

    // diamond 8, stone 4, wooden 2, hand 1; hardness 1.5; /30 when correct tool, /100 for hand
    expect(diamondSpeed).toBeCloseTo(8 / 1.5 / 30, 12)
    expect(stoneSpeed).toBeCloseTo(4 / 1.5 / 30, 12)
    expect(woodenSpeed).toBeCloseTo(2 / 1.5 / 30, 12)
    expect(handSpeed).toBeCloseTo(1 / 1.5 / 100, 12)
    expect(diamondSpeed).toBeGreaterThan(stoneSpeed)
    expect(stoneSpeed).toBeGreaterThan(woodenSpeed)
    expect(woodenSpeed).toBeGreaterThan(handSpeed)
  })

  it('matches vanilla 1.21.4 breaking times for ores, obsidian, stone and dirt', () => {
    expect(ToolSet.calculateSpeedVsBlock(stonePick(), ironOre)).toBeCloseTo(4 / 3 / 30, 12) // 1/22.5
    expect(ToolSet.calculateSpeedVsBlock(diamond(), ironOre)).toBeCloseTo(8 / 3 / 30, 12) // 1/11.25
    expect(ToolSet.calculateSpeedVsBlock(woodenPick(), ironOre)).toBeCloseTo(2 / 3 / 100, 12) // 1/150, 7.5s
    expect(ToolSet.calculateSpeedVsBlock(EMPTY, ironOre)).toBeCloseTo(1 / 3 / 100, 12) // 1/300, 15s
    expect(ToolSet.calculateSpeedVsBlock(diamond(), obsidian)).toBeCloseTo(8 / 50 / 30, 12) // 1/187.5
    expect(ToolSet.calculateSpeedVsBlock(makeItem('iron_pickaxe'), obsidian)).toBeCloseTo(6 / 50 / 100, 12) // 1/833.33
    expect(ToolSet.calculateSpeedVsBlock(stonePick(), obsidian)).toBeCloseTo(4 / 50 / 100, 12) // 1/1250
    expect(ToolSet.calculateSpeedVsBlock(makeItem('golden_pickaxe'), obsidian)).toBeCloseTo(12 / 50 / 100, 12) // 1/416.67
    expect(ToolSet.calculateSpeedVsBlock(woodenPick(), stone)).toBeCloseTo(2 / 1.5 / 30, 12) // 1/22.5
    expect(ToolSet.calculateSpeedVsBlock(makeItem('wooden_shovel'), dirt)).toBeCloseTo(2 / 0.5 / 30, 12) // 1/7.5
  })

  it('keeps tier speed with the 100 divisor when the tier is too low to harvest drops', () => {
    // wooden pickaxes can harvest stone, but cannot harvest iron ore
    const wooden = ToolSet.calculateSpeedVsBlock(woodenPick(), ironOre)
    const hand = ToolSet.calculateSpeedVsBlock(EMPTY, ironOre)
    const stoneOnOre = ToolSet.calculateSpeedVsBlock(stonePick(), ironOre)
    expect(wooden).toBeCloseTo(2 / 3 / 100, 12)
    expect(hand).toBeCloseTo(1 / 3 / 100, 12)
    expect(stoneOnOre).toBeGreaterThan(wooden)
    expect(stoneOnOre).toBeCloseTo(4 / 3 / 30, 12)
  })

  it('returns -1 for unbreakable blocks and Infinity for zero-hardness blocks', () => {
    expect(ToolSet.calculateSpeedVsBlock(diamond(), bedrock)).toBe(-1)
    expect(ToolSet.calculateSpeedVsBlock(EMPTY, bedrock)).toBe(-1)
    const grass = BlockState.fromName('short_grass')
    expect(ToolSet.calculateSpeedVsBlock(EMPTY, grass)).toBe(Infinity)
  })

  it('applies efficiency only when the tool is effective against the block', () => {
    const plain = ToolSet.calculateSpeedVsBlock(diamond(), stone)
    const efficient = ToolSet.calculateSpeedVsBlock(diamond({ enchantments: [{ name: 'efficiency', level: 5 }] }), stone)
    // (8 + 5*5 + 1) / 1.5 / 30
    expect(efficient).toBeCloseTo(34 / 1.5 / 30, 12)
    expect(efficient).toBeGreaterThan(plain)

    const woodenPlain = ToolSet.calculateSpeedVsBlock(woodenPick(), stone)
    const woodenEfficient = ToolSet.calculateSpeedVsBlock(woodenPick({ enchantments: [{ name: 'efficiency', level: 5 }] }), stone)
    expect(woodenEfficient).toBeCloseTo(28 / 1.5 / 30, 12)
    expect(woodenEfficient).toBeGreaterThan(woodenPlain)

    // a pickaxe is not effective on dirt, so efficiency does nothing
    expect(ToolSet.calculateSpeedVsBlock(diamond({ enchantments: [{ name: 'efficiency', level: 5 }] }), dirt))
      .toBe(ToolSet.calculateSpeedVsBlock(diamond(), dirt))
  })

  it('implements sword and shears destroy speeds', () => {
    const sword = makeItem('diamond_sword')
    const swordPickSpeed = ToolSet.calculateSpeedVsBlock(sword, stone)
    // sword is not effective on stone; requires a correct tool it cannot provide
    expect(swordPickSpeed).toBeCloseTo(1 / 1.5 / 100, 12)
    // sword_efficient block: leaves (material leaves;mineable/hoe), hardness 0.2
    expect(ToolSet.calculateSpeedVsBlock(sword, leaves)).toBeCloseTo(1.5 / 0.2 / 30, 12)
    // cobweb: sword speed 15 and can harvest it, hardness 4
    expect(ToolSet.calculateSpeedVsBlock(sword, cobweb)).toBeCloseTo(15 / 4 / 30, 12)
    const shears = makeItem('shears')
    expect(ToolSet.calculateSpeedVsBlock(shears, cobweb)).toBeCloseTo(15 / 4 / 30, 12)
    expect(ToolSet.calculateSpeedVsBlock(shears, leaves)).toBeCloseTo(15 / 0.2 / 30, 12)
  })

  it('treats an empty stack the same as a null item', () => {
    expect(ToolSet.calculateSpeedVsBlock(EMPTY, stone)).toBe(ToolSet.calculateSpeedVsBlock(null, stone))
  })
})

describe('ToolSet', () => {
  it('getStrVsBlock picks the fastest tool in the hotbar and caches per block', () => {
    const player = makePlayer([woodenPick(), null, diamond(), stonePick()])
    const toolSet = new ToolSet(player, new Settings())
    const first = toolSet.getStrVsBlock(stone)
    expect(first).toBeCloseTo(8 / 1.5 / 30, 12)
    // cache: result is a map lookup, still identical
    expect(toolSet.getStrVsBlock(stone)).toBe(first)
    expect(toolSet.getStrVsBlock(BlockState.fromName('stone'))).toBe(first)
  })

  it('uses hand speed when the hotbar is empty', () => {
    const player = makePlayer([null, null])
    const toolSet = new ToolSet(player, new Settings())
    expect(toolSet.getStrVsBlock(stone)).toBeCloseTo(1 / 1.5 / 100, 12)
    expect(toolSet.getBestSlot(stoneDef, false)).toBe(0)
  })

  it('returns the best slot by speed and honours getBestSlot overload flags', () => {
    const player = makePlayer([woodenPick(), diamond(), stonePick()])
    const toolSet = new ToolSet(player, new Settings())
    expect(toolSet.getBestSlot(stoneDef, false)).toBe(1)
    expect(toolSet.getBestSlot(stoneDef, false, false)).toBe(1)
    expect(toolSet.getBestSlot(stoneDef, true, true)).toBe(1)

    const settings = new Settings()
    settings.autoTool.value = false
    player.inventory.selected = 2
    const noAuto = new ToolSet(player, settings)
    expect(noAuto.getBestSlot(stoneDef, false, true)).toBe(2)
    expect(noAuto.getBestSlot(stoneDef, false, false)).toBe(1)
    expect(noAuto.getStrVsBlock(stone)).toBeCloseTo(4 / 1.5 / 30, 12)
  })

  it('prefers lower material cost when speeds tie', () => {
    // Swords have the same 1.5 destroy speed on sword_efficient blocks regardless of tier;
    // material cost breaks the tie in favour of wooden over stone/diamond.
    const player = makePlayer([makeItem('stone_sword'), makeItem('wooden_sword')])
    const toolSet = new ToolSet(player, new Settings())
    expect(ToolSet.calculateSpeedVsBlock(makeItem('stone_sword'), leaves))
      .toBe(ToolSet.calculateSpeedVsBlock(makeItem('wooden_sword'), leaves))
    expect(toolSet.getBestSlot(leavesDef, false)).toBe(1)

    const reversed = makePlayer([makeItem('wooden_sword'), makeItem('stone_sword')])
    expect(new ToolSet(reversed, new Settings()).getBestSlot(leavesDef, false)).toBe(0)

    const diamondFirst = makePlayer([makeItem('diamond_sword'), makeItem('wooden_sword')])
    expect(new ToolSet(diamondFirst, new Settings()).getBestSlot(leavesDef, false)).toBe(1)
  })

  it('prefers an empty slot (material cost -1) when tools give no speed benefit', () => {
    // glass has material "default": all tools have speed 1, same as the empty hand,
    // and getMaterialCost returns -1 for non-tool items (saves tool durability).
    const player = makePlayer([stonePick(), woodenPick()])
    const toolSet = new ToolSet(player, new Settings())
    expect(toolSet.getBestSlot(glassDef, false)).toBe(2)
  })

  it('still prefers a faster tool over a cheaper material', () => {
    const player = makePlayer([woodenPick(), diamond()])
    expect(new ToolSet(player, new Settings()).getBestSlot(stoneDef, false)).toBe(1)
  })

  it('reports material cost in upstream priority order', () => {
    const toolSet = new ToolSet(makePlayer([]), new Settings())
    expect(toolSet.getMaterialCost(woodenPick())).toBe(0)
    expect(toolSet.getMaterialCost(stonePick())).toBe(1)
    expect(toolSet.getMaterialCost(makeItem('iron_pickaxe'))).toBe(2)
    expect(toolSet.getMaterialCost(makeItem('golden_pickaxe'))).toBe(3)
    expect(toolSet.getMaterialCost(diamond())).toBe(4)
    expect(toolSet.getMaterialCost(makeItem('netherite_pickaxe'))).toBe(5)
    expect(toolSet.getMaterialCost(EMPTY)).toBe(-1)
    expect(toolSet.getMaterialCost(makeItem('dirt'))).toBe(-1)
  })

  it('hasSilkTouch detects enchantment level > 0', () => {
    const toolSet = new ToolSet(makePlayer([]), new Settings())
    expect(toolSet.hasSilkTouch(makeItem('diamond_pickaxe', { enchantments: [{ name: 'silk_touch', level: 1 }] }))).toBe(true)
    expect(toolSet.hasSilkTouch(makeItem('diamond_pickaxe', { enchantments: [{ name: 'minecraft:silk_touch', level: 1 }] }))).toBe(true)
    expect(toolSet.hasSilkTouch(makeItem('diamond_pickaxe', { enchantments: [{ name: 'silk_touch', level: 0 }] }))).toBe(false)
    expect(toolSet.hasSilkTouch(diamond({ enchantments: [{ name: 'efficiency', level: 5 }] }))).toBe(false)
    expect(toolSet.hasSilkTouch(EMPTY)).toBe(false)
  })

  it('prefers silk touch only on speed ties and only when requested', () => {
    const silkDiamond = diamond({ enchantments: [{ name: 'silk_touch', level: 1 }] })
    const normalDiamond = diamond()
    const both = new ToolSet(makePlayer([normalDiamond, silkDiamond]), new Settings())
    expect(both.getBestSlot(stoneDef, false)).toBe(0)
    expect(both.getBestSlot(stoneDef, true)).toBe(1)

    const silkFirst = new ToolSet(makePlayer([silkDiamond, normalDiamond]), new Settings())
    expect(silkFirst.getBestSlot(stoneDef, true)).toBe(0)

    // preferring silk touch must not sacrifice speed
    const slowSilk = makeItem('wooden_pickaxe', { enchantments: [{ name: 'silk_touch', level: 1 }] })
    const mixed = new ToolSet(makePlayer([normalDiamond, slowSilk]), new Settings())
    expect(mixed.getBestSlot(stoneDef, true)).toBe(0)
  })

  it('skips swords when useSwordToMine is disabled', () => {
    const sword = makeItem('wooden_sword')
    // fill every slot so an empty slot cannot win the tie on glass
    const player = makePlayer([
      sword,
      stonePick(),
      diamond(),
      diamond(),
      diamond(),
      diamond(),
      diamond(),
      diamond(),
      diamond()
    ])
    const enabled = new ToolSet(player, new Settings())
    // on glass all tools tie at speed 1, so the cheaper wooden sword would win if allowed
    expect(enabled.getBestSlot(glassDef, false)).toBe(0)

    const settings = new Settings()
    settings.useSwordToMine.value = false
    const disabled = new ToolSet(player, settings)
    expect(disabled.getBestSlot(glassDef, false)).toBe(1)
  })

  it('skips nearly broken tools when itemSaver is enabled', () => {
    const settings = new Settings()
    settings.itemSaver.value = true
    settings.itemSaverThreshold.value = 10
    const almostBroken = makeItem('diamond_pickaxe', { durabilityUsed: 1551, maxDurability: 1561 })
    const healthy = stonePick()
    const player = makePlayer([almostBroken, healthy])

    const saved = new ToolSet(player, settings)
    expect(saved.getBestSlot(stoneDef, false, true)).toBe(1)

    const defaultSettings = new Settings()
    const notSaved = new ToolSet(player, defaultSettings)
    expect(notSaved.getBestSlot(stoneDef, false, true)).toBe(0)
  })

  it('applies potionAmplifier matching upstream haste and mining fatigue multipliers', () => {
    const base = 8 / 1.5 / 30
    const haste1 = new ToolSet(makePlayer([diamond()], { effects: { [MobEffects.DIG_SPEED]: 0 } }), new Settings())
    expect(haste1.potionAmplifier()).toBeCloseTo(1.2, 12)
    expect(haste1.getStrVsBlock(stone)).toBeCloseTo(base * 1.2, 12)

    const haste2 = new ToolSet(makePlayer([diamond()], { effects: { [MobEffects.DIG_SPEED]: 1 } }), new Settings())
    expect(haste2.potionAmplifier()).toBeCloseTo(1.4, 12)
    expect(haste2.getStrVsBlock(stone)).toBeCloseTo(base * 1.4, 12)

    const fatigueExpected = [0.3, 0.09, 0.0027, 0.00081]
    for (let amplifier = 0; amplifier < fatigueExpected.length; amplifier++) {
      const toolSet = new ToolSet(
        makePlayer([diamond()], { effects: { [MobEffects.DIG_SLOWDOWN]: amplifier } }),
        new Settings()
      )
      expect(toolSet.potionAmplifier()).toBeCloseTo(fatigueExpected[amplifier]!, 12)
      expect(toolSet.getStrVsBlock(stone)).toBeCloseTo(base * fatigueExpected[amplifier]!, 12)
    }

    const both = new ToolSet(
      makePlayer([diamond()], { effects: { [MobEffects.DIG_SPEED]: 0, [MobEffects.DIG_SLOWDOWN]: 0 } }),
      new Settings()
    )
    expect(both.potionAmplifier()).toBeCloseTo(1.2 * 0.3, 12)
  })

  it('ignores potion effects when considerPotionEffects is disabled', () => {
    const settings = new Settings()
    settings.considerPotionEffects.value = false
    const toolSet = new ToolSet(makePlayer([diamond()], { effects: { [MobEffects.DIG_SPEED]: 1 } }), settings)
    expect(toolSet.getStrVsBlock(stone)).toBeCloseTo(8 / 1.5 / 30, 12)
  })

  it('applies the avoidance multiplier to blocksToAvoidBreaking', () => {
    const settings = new Settings()
    const toolSet = new ToolSet(makePlayer([diamond()]), settings)
    const baseSpeed = ToolSet.calculateSpeedVsBlock(diamond(), chest)
    expect(toolSet.avoidanceMultiplier(chestDef)).toBe(settings.avoidBreakingMultiplier.value)
    expect(toolSet.getBestDestructionTime(chestDef)).toBeCloseTo(baseSpeed * settings.avoidBreakingMultiplier.value, 12)
    expect(toolSet.getStrVsBlock(chest)).toBeCloseTo(baseSpeed * settings.avoidBreakingMultiplier.value, 12)

    settings.blocksToAvoidBreaking.value = []
    const unpenalized = new ToolSet(makePlayer([diamond()]), settings)
    expect(unpenalized.avoidanceMultiplier(chestDef)).toBe(1)
    expect(unpenalized.getStrVsBlock(chest)).toBeCloseTo(baseSpeed, 12)
  })

  it('getStrVsBlock multiplies the best destruction speed by the potion amplifier', () => {
    const player = makePlayer([diamond(), stonePick()], { effects: { [MobEffects.DIG_SPEED]: 0 } })
    const toolSet = new ToolSet(player, new Settings())
    expect(toolSet.getStrVsBlock(stone)).toBeCloseTo(toolSet.getBestDestructionTime(stoneDef) * 1.2, 12)
  })

  it('returns a negative speed (via -1 destruction time) for unbreakable blocks', () => {
    const toolSet = new ToolSet(makePlayer([diamond()]), new Settings())
    expect(toolSet.getStrVsBlock(bedrock)).toBe(-1)
    expect(toolSet.getBestDestructionTime(bedrock.getBlock())).toBe(-1)
  })
})
