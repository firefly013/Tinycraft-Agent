import { describe, expect, it } from 'vitest'
import { Settings } from '../../../src/api/Settings'
import { BlockState } from '../../../src/utils/BlockState'
import { BlockStateInterface } from '../../../src/utils/BlockStateInterface'
import { Ternary } from '../../../src/pathing/precompute/Ternary'
import { PrecomputedData } from '../../../src/pathing/precompute/PrecomputedData'
import { MovementHelper } from '../../../src/pathing/movement/MovementHelper'
import { Direction } from '../../../src/api/utils/Direction'
import { CalculationContext } from '../../../src/pathing/movement/CalculationContext'
import { TestContext, TestPlayer, TestWorld, fakeWorldData, makeTestBaritone, item } from './helpers'

const b = (name: string, props?: Record<string, string | number | boolean>) => BlockState.fromName(name, props)

function setup (opts: { settings?: Settings; world?: TestWorld; player?: TestPlayer } = {}) {
  const world = opts.world ?? new TestWorld()
  const player = opts.player ?? new TestPlayer()
  const settings = opts.settings ?? new Settings()
  const ctx = new TestContext({ world, player, settings, worldData: fakeWorldData() })
  const baritone = makeTestBaritone(ctx)
  return { world, player, settings, ctx, baritone, context: new CalculationContext(baritone) }
}

describe('MovementHelper block state predicates', () => {
  it('classifies air, solid, slabs, water and lava states', () => {
    expect(MovementHelper.isBlockNormalCube(b('stone'))).toBe(true)
    expect(MovementHelper.isBlockNormalCube(b('air'))).toBe(false)
    expect(MovementHelper.isBlockNormalCube(b('oak_slab', { type: 'top' }))).toBe(false)
    expect(MovementHelper.fullyPassableBlockState(b('air'))).toBe(Ternary.YES)
    expect(MovementHelper.fullyPassableBlockState(b('stone'))).toBe(Ternary.NO)
    expect(MovementHelper.fullyPassableBlockState(b('water'))).toBe(Ternary.NO)
    expect(MovementHelper.canWalkThroughBlockState(b('air'), new Settings())).toBe(Ternary.YES)
    expect(MovementHelper.canWalkThroughBlockState(b('stone'), new Settings())).toBe(Ternary.NO)
    expect(MovementHelper.canWalkThroughBlockState(b('water'), new Settings())).toBe(Ternary.MAYBE)
    expect(MovementHelper.canWalkThroughBlockState(b('water', { level: 1 }), new Settings())).toBe(Ternary.NO)
    expect(MovementHelper.canWalkOnBlockState(b('stone'), new Settings())).toBe(Ternary.YES)
    expect(MovementHelper.canWalkOnBlockState(b('water'), new Settings())).toBe(Ternary.MAYBE)
    expect(MovementHelper.isBottomSlab(b('oak_slab', { type: 'bottom' }))).toBe(true)
    expect(MovementHelper.isBottomSlab(b('oak_slab', { type: 'top' }))).toBe(false)
    expect(MovementHelper.isClimbable(b('ladder').getBlock())).toBe(true)
    expect(MovementHelper.isClimbable(b('stone').getBlock())).toBe(false)
    expect(MovementHelper.avoidWalkingInto(b('cactus'), new Settings())).toBe(true)
    expect(MovementHelper.avoidWalkingInto(b('stone'), new Settings())).toBe(false)
  })

  it('handles waterlogged solid tops through PrecomputedData/CalculationContext', () => {
    const { world, context } = setup()
    const topSlab = b('quartz_slab', { type: 'top', waterlogged: true })
    world.set(0, -1, 0, topSlab)
    expect(MovementHelper.canWalkOn(context, 0, -1, 0)).toBe(true)
    expect(MovementHelper.canWalkThrough(context, 0, -1, 0)).toBe(false)
    expect(MovementHelper.isWater(context.get(0, -1, 0))).toBe(true)
    expect(MovementHelper.isWaterloggedSolidTop(context.get(0, -1, 0))).toBe(true)
  })

  it('door passability follows open state and hinge', () => {
    const closed = b('oak_door', { facing: 'east', hinge: 'left', open: false })
    const opened = b('oak_door', { facing: 'east', hinge: 'left', open: true })
    // facing east, left hinge -> open facing south (east.getClockWise())
    expect(MovementHelper.isDoorPassable(closed, Direction.EAST)).toBe(false)
    expect(MovementHelper.isDoorPassable(closed, Direction.SOUTH)).toBe(true)
    expect(MovementHelper.isDoorPassable(opened, Direction.EAST)).toBe(true)
    expect(MovementHelper.isDoorPassable(opened, Direction.SOUTH)).toBe(false)
  })

  it('uses settings snapshots in PrecomputedData and respects per-bot settings', () => {
    const settings = new Settings()
    settings.allowWalkOnBottomSlab.value = false
    const bsi = new BlockStateInterface(new TestWorld(), null)
    const pcd = PrecomputedData.forCurrentSettings(settings)
    const bottom = b('oak_slab', { type: 'bottom' })
    expect(MovementHelper.canWalkOnBlockState(b('oak_slab', { type: 'bottom' }), new Settings())).toBe(Ternary.YES) // default settings
    expect(pcd.canWalkOn(bsi, 0, 0, 0, bottom)).toBe(false)
    // different Settings instance keeps default table
    expect(PrecomputedData.forCurrentSettings(new Settings()).canWalkOn(bsi, 0, 0, 0, bottom)).toBe(true)
  })

  it('isFlowing sees flowing source and adjacent flowing fluid', () => {
    const world = new TestWorld()
    world.set(0, 0, 0, b('water'))
    world.set(1, 0, 0, b('water', { level: 1 }))
    const bsi = new BlockStateInterface(world, null)
    expect(MovementHelper.isFlowing(0, 0, 0, b('water'), bsi)).toBe(true)
    expect(MovementHelper.isFlowing(0, 0, 0, b('water', { level: 1 }), bsi)).toBe(true)
    const world2 = new TestWorld()
    world2.set(0, 0, 0, b('water'))
    const bsi2 = new BlockStateInterface(world2, null)
    expect(MovementHelper.isFlowing(0, 0, 0, b('water'), bsi2)).toBe(false)
    expect(MovementHelper.possiblyFlowing(b('water', { level: 8 }))).toBe(false)
    expect(MovementHelper.possiblyFlowing(b('water', { level: 1 }))).toBe(true)
  })

  it('canWalkOnPosition requires water above or below according to assumeWalkOnWater', () => {
    const world = new TestWorld()
    world.set(0, 0, 0, b('water'))
    world.set(0, 1, 0, b('water'))
    world.set(1, 0, 0, b('water'))
    const bsi = new BlockStateInterface(world, null)
    const water = b('water')
    expect(MovementHelper.canWalkOnPosition(bsi, 0, 0, 0, water, new Settings())).toBe(true) // water above, jesus off
    expect(MovementHelper.canWalkOnPosition(bsi, 1, 0, 0, water, new Settings())).toBe(false) // no water above
    const settings = new Settings()
    settings.assumeWalkOnWater.value = true
    expect(MovementHelper.canWalkOnPosition(bsi, 0, 0, 0, water, settings)).toBe(false)
    expect(MovementHelper.canWalkOnPosition(bsi, 1, 0, 0, water, settings)).toBe(true)
  })

  it('canWalkThroughPosition allows still water with air above and rejects flowing or covered water', () => {
    const world = new TestWorld()
    world.set(0, 0, 0, b('water'))
    world.set(1, 0, 0, b('water'))
    world.set(1, 1, 0, b('water'))
    const bsi = new BlockStateInterface(world, null)
    expect(MovementHelper.canWalkThroughPosition(bsi, 0, 0, 0, b('water'), new Settings())).toBe(true)
    expect(MovementHelper.canWalkThroughPosition(bsi, 1, 0, 0, b('water'), new Settings())).toBe(false)
  })
})

describe('CalculationContext', () => {
  it('snapshots settings fields and computes player-derived flags', () => {
    const settings = new Settings()
    settings.allowSprint.value = true
    settings.allowPlace.value = true
    settings.allowWaterBucketFall.value = true
    const world = new TestWorld()
    const player = new TestPlayer({
      items: [item('dirt'), item('water_bucket')],
      food: 20
    })
    const { context } = setup({ settings, world, player })
    expect(context.settings).toBe(settings)
    expect(context.hasThrowaway).toBe(true)
    expect(context.hasWaterBucket).toBe(true)
    expect(context.canSprint).toBe(true)
    expect(context.allowBreak).toBe(true)
    expect(context.placeBlockCost).toBe(settings.blockPlacementPenalty.value)
    expect(context.allowBreakAnyway).toEqual([])
    expect(context.minY).toBe(world.minY)
    expect(context.maxY).toBe(world.getMaxY())
    expect(context.get(0, -10, 0).isAir()).toBe(true)
    expect(context.getBlock(0, -10, 0).name).toBe('air')
  })

  it('hasThrowaway requires allowPlace and a hotbar throwaway item', () => {
    const settings = new Settings()
    const player = new TestPlayer({ items: [item('dirt')] })
    expect(setup({ settings, player }).context.hasThrowaway).toBe(true)
    settings.allowPlace.value = false
    expect(setup({ settings, player }).context.hasThrowaway).toBe(false)
    // slot 9 is in main inventory, not hotbar (allowInventory defaults false)
    const mainInv = new TestPlayer({ items: [] })
    const invItems = (mainInv.getInventory() as unknown as { items: import('../../../src/api/utils/PlayerLike').ItemLike[] }).items
    for (let i = 0; i < 9; i++) invItems[i] = item('air')
    invItems[9] = item('dirt')
    const s2 = new Settings()
    expect(setup({ settings: s2, player: mainInv }).context.hasThrowaway).toBe(false)
  })

  it('hasThrowaway delegates to InventoryBehavior so allowInventory finds main-inventory throwaways', () => {
    const player = new TestPlayer({ items: [] })
    const invItems = (player.getInventory() as unknown as { items: import('../../../src/api/utils/PlayerLike').ItemLike[] }).items
    invItems[9] = item('dirt')

    const settings = new Settings()
    const ctx = new TestContext({ world: new TestWorld(), player, settings, worldData: fakeWorldData() })
    expect(new CalculationContext(makeTestBaritone(ctx)).hasThrowaway).toBe(false)

    settings.allowInventory.value = true
    expect(new CalculationContext(makeTestBaritone(ctx)).hasThrowaway).toBe(true)
  })

  it('hasWaterBucket requires a hotbar water bucket and non-ultraWarm dimension', () => {
    const player = new TestPlayer({ items: [item('water_bucket')] })
    expect(setup({ player }).context.hasWaterBucket).toBe(true)
    const netherWorld = new TestWorld({ ultraWarm: true })
    const netherCtx = new TestContext({
      world: netherWorld,
      player,
      worldData: fakeWorldData({ dimension: { name: 'nether', logicalHeight: 128, minY: 0 } })
    })
    expect(new CalculationContext(makeTestBaritone(netherCtx)).hasWaterBucket).toBe(false)
  })

  it('canSprint requires food > 6 and allowSprint', () => {
    const settings = new Settings()
    expect(setup({ settings, player: new TestPlayer({ food: 6 }) }).context.canSprint).toBe(false)
    expect(setup({ settings, player: new TestPlayer({ food: 7 }) }).context.canSprint).toBe(true)
    settings.allowSprint.value = false
    expect(setup({ settings, player: new TestPlayer({ food: 20 }) }).context.canSprint).toBe(false)
  })

  it('costOfPlacingAt allows placement according to throwaway, border and fluids', () => {
    const settings = new Settings()
    const player = new TestPlayer({ items: [item('dirt')] })
    const { context } = setup({ settings, player })
    expect(context.costOfPlacingAt(0, 0, 0, b('air'))).toBe(20)
    expect(context.costOfPlacingAt(0, 0, 0, b('water'))).toBe(20)
    settings.allowPlaceInFluidsSource.value = false
    expect(context.costOfPlacingAt(0, 0, 0, b('water'))).toBe(1000000)
    settings.allowPlaceInFluidsFlow.value = false
    expect(context.costOfPlacingAt(0, 0, 0, b('water', { level: 1 }))).toBe(1000000)
    expect(context.costOfPlacingAt(0, 0, 0, b('stone'))).toBe(20)
  })

  it('breakCostMultiplierAt respects allowBreak, allowBreakAnyway and protection', () => {
    const settings = new Settings()
    settings.allowBreak.value = false
    settings.allowBreakAnyway.value = ['bedrock']
    const { context } = setup({ settings })
    expect(context.breakCostMultiplierAt(0, 0, 0, b('stone'))).toBe(1000000)
    expect(context.breakCostMultiplierAt(0, 0, 0, b('bedrock'))).toBe(1)
  })

  it('claimSearchCaches/releaseSearchCaches memoize mining durations per context', () => {
    const world = new TestWorld()
    world.fill(0, -1, 0, 3, -1, 3, 'stone')
    world.set(1, 0, 0, 'stone')
    const { context } = setup({ world })
    const state = context.get(1, 0, 0)
    const before = MovementHelper.getMiningDurationTicks(context, 1, 0, 0, state, false)
    expect(before).toBeCloseTo(152, 10)
    context.claimSearchCaches()
    expect(context.miningKeys).not.toBeNull()
    const during = MovementHelper.getMiningDurationTicks(context, 1, 0, 0, state, false)
    expect(during).toBe(before)
    context.releaseSearchCaches()
    expect(context.miningKeys).toBeNull()
    expect(MovementHelper.getMiningDurationTicks(context, 1, 0, 0, state, false)).toBe(before)
  })

  it('reads frost walker and depth strider from feet equipment', () => {
    const player = new TestPlayer({
      equipment: {
        feet: item('diamond_boots', 1, [
          { name: 'frost_walker', level: 2 },
          { name: 'depth_strider', level: 2 }
        ])
      }
    })
    const { context } = setup({ player })
    expect(context.frostWalker).toBe(2)
    // depth strider 2 => 2/3 multiplier between water and walk speed
    const expected = (20 / 2.2) * (1 - 2 / 3) + (20 / 4.317) * (2 / 3)
    expect(context.waterWalkSpeed).toBeCloseTo(expected, 10)
  })

  it('allowSwimming caps water walk speed at swim speed when sprinting', () => {
    const settings = new Settings()
    settings.allowSwimming.value = true
    const { context } = setup({
      settings,
      player: new TestPlayer({
        food: 20,
        equipment: { feet: item('diamond_boots', 1, [{ name: 'depth_strider', level: 3 }]) }
      })
    })
    expect(context.canSprint).toBe(true)
    expect(context.waterWalkSpeed).toBeLessThanOrEqual(20 / 2.86)
  })
})
