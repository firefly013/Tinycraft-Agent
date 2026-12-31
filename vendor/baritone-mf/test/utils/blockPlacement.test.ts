import { Vec3 } from 'vec3'
import { describe, expect, it } from 'vitest'
import { BlockPlaceContext, blockForBlockItem, canSurvive, getStateForPlacement } from '../../src/utils/BlockPlacement'
import { BlockState } from '../../src/utils/BlockState'
import { registry } from '../../src/utils/BlockRegistry'
import { BlockHitResult } from '../../src/api/utils/HitResult'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { Direction } from '../../src/api/utils/Direction'
import { item, TestPlayer, TestWorld } from '../pathing/movement/helpers'

const TARGET = new BetterBlockPos(0, 64, 0)

interface PlaceOptions {
  yaw?: number
  pitch?: number
  crouching?: boolean
  /** Offset from the vertical centre of a horizontal clicked face (in blocks). */
  clickYOffset?: number
  /** Skip making the clicked block solid (for air-click replacement tests). */
  airClick?: boolean
  /** Block state at the clicked block position; defaults to stone (or air when airClick). */
  clickedState?: string | BlockState
}

/**
 * Builds a BlockPlaceContext placing the item at TARGET through `face`. Unless `airClick`,
 * the clicked block on the opposite side is solid stone so replaceClicked is false (matching
 * a real in-world placement).
 */
function place (
  nameOrItem: string,
  world: TestWorld,
  face: Direction,
  opts: PlaceOptions = {}
): { state: BlockState | null, context: BlockPlaceContext } {
  const hitBlockPos = TARGET.relative(face.getOpposite())
  if (opts.airClick === true) {
    world.set(hitBlockPos.x, hitBlockPos.y, hitBlockPos.z, 'air')
  } else if (opts.clickedState !== undefined) {
    world.set(hitBlockPos.x, hitBlockPos.y, hitBlockPos.z, opts.clickedState)
  } else {
    world.set(hitBlockPos.x, hitBlockPos.y, hitBlockPos.z, 'stone')
  }
  const clickLocation = new Vec3(
    hitBlockPos.x + 0.5 + face.getStepX() * 0.5,
    hitBlockPos.y + 0.5 + face.getStepY() * 0.5 + (opts.clickYOffset ?? 0),
    hitBlockPos.z + 0.5 + face.getStepZ() * 0.5
  )
  const player = new TestPlayer({
    pos: { x: 0.5, y: 65, z: 0.5 },
    yaw: opts.yaw ?? 0,
    pitch: opts.pitch ?? 0,
    crouching: opts.crouching ?? false
  })
  const hit = new BlockHitResult(clickLocation, face, hitBlockPos, false)
  const context = new BlockPlaceContext(world, player, 'main_hand', item(nameOrItem), hit)
  const block = blockForBlockItem(nameOrItem)
  if (block === null) throw new Error(`${nameOrItem} is not a BlockItem`)
  return { state: getStateForPlacement(block, context), context }
}

function solidFloorWorld (): TestWorld {
  const world = new TestWorld()
  world.set(0, 63, 0, 'stone')
  return world
}

describe('BlockPlacement trapdoors (TrapDoorBlock#getStateForPlacement)', () => {
  it('handles solid vertical clicked faces without throwing', () => {
    // Clicking the top of a solid block places above it (replaceClicked=false, face UP).
    const upWorld = new TestWorld()
    const up = place('oak_trapdoor', upWorld, Direction.UP)
    expect(up.context.replacingClickedOnBlock()).toBe(false)
    expect(up.state?.getValue('facing')).toBe('north')
    expect(up.state?.getValue('half')).toBe('bottom')
    expect(up.state?.getValue('open')).toBe(false)
    expect(up.state?.getValue('powered')).toBe(false)

    // Clicking the underside of a solid block places below it (replaceClicked=false, face DOWN).
    const downWorld = new TestWorld()
    const down = place('oak_trapdoor', downWorld, Direction.DOWN)
    expect(down.context.replacingClickedOnBlock()).toBe(false)
    expect(down.state?.getValue('facing')).toBe('north')
    expect(down.state?.getValue('half')).toBe('top')
  })

  it('uses the clicked horizontal face for facing and click height for half', () => {
    const lowWorld = new TestWorld()
    const low = place('oak_trapdoor', lowWorld, Direction.NORTH, { clickYOffset: -0.2 })
    expect(low.context.replacingClickedOnBlock()).toBe(false)
    expect(low.state?.getValue('facing')).toBe('north')
    expect(low.state?.getValue('half')).toBe('bottom')

    const highWorld = new TestWorld()
    const high = place('oak_trapdoor', highWorld, Direction.NORTH, { clickYOffset: 0.3 })
    expect(high.context.replacingClickedOnBlock()).toBe(false)
    expect(high.state?.getValue('facing')).toBe('north')
    expect(high.state?.getValue('half')).toBe('top')

    const eastWorld = new TestWorld()
    const east = place('oak_trapdoor', eastWorld, Direction.EAST, { clickYOffset: 0.3 })
    expect(east.state?.getValue('facing')).toBe('east')
    expect(east.state?.getValue('half')).toBe('top')
  })

  it('uses the horizontal opposite when replacing the clicked block', () => {
    const world = new TestWorld()
    const { state, context } = place('oak_trapdoor', world, Direction.UP, { airClick: true })
    expect(context.replacingClickedOnBlock()).toBe(true)
    expect(state?.getValue('facing')).toBe('north')
    expect(state?.getValue('half')).toBe('bottom')
  })
})

describe('BlockPlacement fence and pane connections', () => {
  it('connects all wooden fences to each other but not to nether_brick_fence', () => {
    const world = solidFloorWorld()
    world.set(1, 64, 0, 'birch_fence')
    expect(place('oak_fence', world, Direction.UP).state?.getValue('east')).toBe(true)

    const nether = solidFloorWorld()
    nether.set(1, 64, 0, 'nether_brick_fence')
    expect(place('oak_fence', nether, Direction.UP).state?.getValue('east')).toBe(false)

    const sameNether = solidFloorWorld()
    sameNether.set(1, 64, 0, 'nether_brick_fence')
    expect(place('nether_brick_fence', sameNether, Direction.UP).state?.getValue('east')).toBe(true)
  })

  it('fence gate connection checks the gate facing axis', () => {
    const connecting = solidFloorWorld()
    connecting.set(1, 64, 0, BlockState.fromName('oak_fence_gate', { facing: 'north' }))
    expect(place('oak_fence', connecting, Direction.UP).state?.getValue('east')).toBe(true)

    const perpendicular = solidFloorWorld()
    perpendicular.set(1, 64, 0, BlockState.fromName('oak_fence_gate', { facing: 'east' }))
    expect(place('oak_fence', perpendicular, Direction.UP).state?.getValue('east')).toBe(false)
  })

  it('excludes Block#isExceptionForConnection blocks from sturdy fence connections', () => {
    for (const [block, prop] of [
      ['pumpkin', 'east'],
      ['jack_o_lantern', 'east'],
      ['melon', 'east'],
      ['carved_pumpkin', 'east'],
      ['white_shulker_box', 'east'],
      ['oak_leaves', 'east']
    ] as const) {
      const world = solidFloorWorld()
      world.set(1, 64, 0, block)
      expect(place('oak_fence', world, Direction.UP).state?.getValue(prop), block).toBe(false)
    }
    const stone = solidFloorWorld()
    stone.set(1, 64, 0, 'stone')
    expect(place('oak_fence', stone, Direction.UP).state?.getValue('east')).toBe(true)
  })

  it('connects all glass panes and iron bars to each other and to walls/sturdy faces', () => {
    const mixed = solidFloorWorld()
    mixed.set(1, 64, 0, 'red_stained_glass_pane')
    expect(place('glass_pane', mixed, Direction.UP).state?.getValue('east')).toBe(true)

    const bars = solidFloorWorld()
    bars.set(1, 64, 0, 'iron_bars')
    expect(place('glass_pane', bars, Direction.UP).state?.getValue('east')).toBe(true)

    const pane = solidFloorWorld()
    pane.set(1, 64, 0, 'blue_stained_glass_pane')
    expect(place('iron_bars', pane, Direction.UP).state?.getValue('east')).toBe(true)

    const wall = solidFloorWorld()
    wall.set(1, 64, 0, 'cobblestone_wall')
    expect(place('glass_pane', wall, Direction.UP).state?.getValue('east')).toBe(true)

    const stone = solidFloorWorld()
    stone.set(1, 64, 0, 'stone')
    expect(place('glass_pane', stone, Direction.UP).state?.getValue('east')).toBe(true)

    const pumpkin = solidFloorWorld()
    pumpkin.set(1, 64, 0, 'pumpkin')
    expect(place('glass_pane', pumpkin, Direction.UP).state?.getValue('east')).toBe(false)

    const leaves = solidFloorWorld()
    leaves.set(1, 64, 0, 'oak_leaves')
    expect(place('glass_pane', leaves, Direction.UP).state?.getValue('east')).toBe(false)

    const box = solidFloorWorld()
    box.set(1, 64, 0, 'shulker_box')
    expect(place('glass_pane', box, Direction.UP).state?.getValue('east')).toBe(false)
  })
})

describe('BlockPlacement waterlogging', () => {
  it('marks waterlogged blocks in flowing water (fluid type WATER, level 1)', () => {
    const slabWorld = solidFloorWorld()
    slabWorld.set(0, 64, 0, BlockState.fromName('water', { level: 1 }))
    const slab = place('oak_slab', slabWorld, Direction.UP)
    expect(slab.state?.getValue('waterlogged')).toBe(true)

    const fenceWorld = solidFloorWorld()
    fenceWorld.set(0, 64, 0, BlockState.fromName('water', { level: 3 }))
    const fence = place('oak_fence', fenceWorld, Direction.UP)
    expect(fence.state?.getValue('waterlogged')).toBe(true)
  })
})

describe('BlockPlacement rails', () => {
  it('sets shape from horizontal facing and waterlogged from fluid type WATER', () => {
    const ns = place('rail', solidFloorWorld(), Direction.UP, { yaw: 0 })
    expect(ns.state?.getValue('shape')).toBe('north_south')
    expect(ns.state?.getValue('waterlogged')).toBe(false)

    const north = place('rail', solidFloorWorld(), Direction.UP, { yaw: 180 })
    expect(north.state?.getValue('shape')).toBe('north_south')

    const ew = place('rail', solidFloorWorld(), Direction.UP, { yaw: 90 })
    expect(ew.state?.getValue('shape')).toBe('east_west')

    const ewOpposite = place('rail', solidFloorWorld(), Direction.UP, { yaw: 270 })
    expect(ewOpposite.state?.getValue('shape')).toBe('east_west')

    const wetWorld = solidFloorWorld()
    wetWorld.set(0, 64, 0, BlockState.fromName('water', { level: 2 }))
    const wet = place('rail', wetWorld, Direction.UP, { yaw: 90 })
    expect(wet.state?.getValue('shape')).toBe('east_west')
    expect(wet.state?.getValue('waterlogged')).toBe(true)
  })
})

describe('BlockPlacement tripwire', () => {
  it('predicts hook/string connections and default attached/disarmed/powered flags', () => {
    const world = solidFloorWorld()
    world.set(0, 64, -1, BlockState.fromName('tripwire_hook', { facing: 'south' }))
    world.set(1, 64, 0, BlockState.fromName('tripwire_hook', { facing: 'west' }))
    world.set(0, 64, 1, BlockState.fromName('tripwire'))
    world.set(-1, 64, 0, BlockState.fromName('tripwire_hook', { facing: 'north' }))
    const { state } = place('tripwire', world, Direction.UP)
    expect(state?.getValue('north')).toBe(true)
    expect(state?.getValue('east')).toBe(true)
    expect(state?.getValue('south')).toBe(true)
    expect(state?.getValue('west')).toBe(false)
    expect(state?.getValue('attached')).toBe(false)
    expect(state?.getValue('disarmed')).toBe(false)
    expect(state?.getValue('powered')).toBe(false)
  })
})

describe('BlockPlacement redstone wire', () => {
  it('predicts vanilla cross/straight connection fallbacks and power 0', () => {
    const isolated = place('redstone', solidFloorWorld(), Direction.UP).state
    expect(isolated?.getValue('north')).toBe('side')
    expect(isolated?.getValue('east')).toBe('side')
    expect(isolated?.getValue('south')).toBe('side')
    expect(isolated?.getValue('west')).toBe('side')
    expect(Number(isolated?.getValue('power'))).toBe(0)

    const northWire = solidFloorWorld()
    northWire.set(0, 64, -1, 'redstone_wire')
    const northState = place('redstone', northWire, Direction.UP).state
    expect(northState?.getValue('north')).toBe('side')
    expect(northState?.getValue('south')).toBe('side')
    expect(northState?.getValue('east')).toBe('none')
    expect(northState?.getValue('west')).toBe('none')
    expect(Number(northState?.getValue('power'))).toBe(0)

    const eastWire = solidFloorWorld()
    eastWire.set(1, 64, 0, 'redstone_wire')
    const eastState = place('redstone', eastWire, Direction.UP).state
    expect(eastState?.getValue('east')).toBe('side')
    expect(eastState?.getValue('west')).toBe('side')
    expect(eastState?.getValue('north')).toBe('none')
    expect(eastState?.getValue('south')).toBe('none')
  })

  it('connects to signal sources, repeaters along facing, and observers facing the wire', () => {
    const lever = solidFloorWorld()
    lever.set(1, 64, 0, 'lever')
    const leverState = place('redstone', lever, Direction.UP).state
    expect(leverState?.getValue('east')).toBe('side')
    expect(leverState?.getValue('west')).toBe('side')
    expect(leverState?.getValue('north')).toBe('none')
    expect(leverState?.getValue('south')).toBe('none')

    const repeaterFacing = solidFloorWorld()
    repeaterFacing.set(0, 64, -1, BlockState.fromName('repeater', { facing: 'north' }))
    const repeaterFacingState = place('redstone', repeaterFacing, Direction.UP).state
    expect(repeaterFacingState?.getValue('north')).toBe('side')
    expect(repeaterFacingState?.getValue('south')).toBe('side')

    const repeaterPerpendicular = solidFloorWorld()
    repeaterPerpendicular.set(0, 64, -1, BlockState.fromName('repeater', { facing: 'east' }))
    repeaterPerpendicular.set(1, 64, 0, 'redstone_wire')
    const perpendicularState = place('redstone', repeaterPerpendicular, Direction.UP).state
    expect(perpendicularState?.getValue('north')).toBe('none')
    expect(perpendicularState?.getValue('east')).toBe('side')
    expect(perpendicularState?.getValue('west')).toBe('side')

    const observerFacing = solidFloorWorld()
    observerFacing.set(0, 64, -1, BlockState.fromName('observer', { facing: 'north' }))
    const observerState = place('redstone', observerFacing, Direction.UP).state
    expect(observerState?.getValue('north')).toBe('side')
    expect(observerState?.getValue('south')).toBe('side')
  })

  it('predicts upward, downward, and conductor-blocked connections', () => {
    const upWorld = solidFloorWorld()
    upWorld.set(1, 64, 0, 'stone')
    upWorld.set(1, 65, 0, 'redstone_wire')
    const upState = place('redstone', upWorld, Direction.UP).state
    expect(upState?.getValue('east')).toBe('up')

    const downWorld = solidFloorWorld()
    downWorld.set(1, 64, 0, 'air')
    downWorld.set(1, 63, 0, 'redstone_wire')
    const downState = place('redstone', downWorld, Direction.UP).state
    expect(downState?.getValue('east')).toBe('side')

    const blockedUp = solidFloorWorld()
    blockedUp.set(0, 65, 0, 'stone')
    blockedUp.set(1, 64, 0, 'stone')
    blockedUp.set(1, 65, 0, 'redstone_wire')
    blockedUp.set(0, 64, 1, 'redstone_wire')
    const blockedState = place('redstone', blockedUp, Direction.UP).state
    expect(blockedState?.getValue('east')).toBe('none')
  })

  it('respects vanilla isRedstoneConductor overrides for soul_sand, mud, trial_spawner and vault', () => {
    for (const conductor of ['soul_sand', 'mud']) {
      const world = solidFloorWorld()
      // a connected north wire avoids the isolated-wire cross fallback that fills every side
      world.set(0, 64, -1, 'redstone_wire')
      world.set(1, 64, 0, conductor)
      world.set(1, 63, 0, 'redstone_wire')
      const placed = place('redstone', world, Direction.UP).state
      expect(placed?.getValue('north')).toBe('side')
      expect(placed?.getValue('east')).toBe('none')
    }
    for (const nonConductor of ['trial_spawner', 'vault']) {
      const world = solidFloorWorld()
      world.set(0, 64, -1, 'redstone_wire')
      world.set(1, 64, 0, nonConductor)
      world.set(1, 63, 0, 'redstone_wire')
      const placed = place('redstone', world, Direction.UP).state
      expect(placed?.getValue('north')).toBe('side')
      expect(placed?.getValue('east')).toBe('side')
    }
  })
})

describe('BlockPlacement BlockItem probe', () => {
  it('does not throw for any of the 955 registered BlockItems on any solid clicked face', () => {
    const registryData = registry as unknown as { itemsArray: { name: string }[] }
    const blockItems = registryData.itemsArray
      .map(entry => entry.name)
      .filter(name => blockForBlockItem(name) !== null)
    expect(blockItems).toHaveLength(955)

    const world = new TestWorld()
    const player = new TestPlayer({ pos: { x: 0.5, y: 65, z: 0.5 }, yaw: 0, pitch: 0 })
    for (const direction of Direction.values()) {
      const pos = TARGET.relative(direction)
      world.set(pos.x, pos.y, pos.z, 'stone')
    }
    for (const name of blockItems) {
      const block = blockForBlockItem(name)!
      for (const face of Direction.values()) {
        const hitBlockPos = TARGET.relative(face.getOpposite())
        const hit = new BlockHitResult(
          new Vec3(
            hitBlockPos.x + 0.5 + face.getStepX() * 0.5,
            hitBlockPos.y + 0.5 + face.getStepY() * 0.5,
            hitBlockPos.z + 0.5 + face.getStepZ() * 0.5
          ),
          face,
          hitBlockPos,
          false
        )
        const context = new BlockPlaceContext(world, player, 'main_hand', item(name), hit)
        expect(context.replacingClickedOnBlock(), `${name} ${face.name}`).toBe(false)
        const state = getStateForPlacement(block, context)
        if (state !== null) {
          expect(state.toString().startsWith('Block{minecraft:'), `${name} ${face.name}`).toBe(true)
        }
      }
    }
  })
})

describe('BlockPlacement wall post shapes (WallBlock#getStateForPlacement)', () => {
  it('computes side shapes from neighbour connections and low/tall from the above block DOWN face', () => {
    const none = solidFloorWorld()
    const empty = place('cobblestone_wall', none, Direction.UP).state
    expect(empty?.getValue('up')).toBe(true)
    expect(empty?.getValue('north')).toBe('none')
    expect(empty?.getValue('east')).toBe('none')
    expect(empty?.getValue('south')).toBe('none')
    expect(empty?.getValue('west')).toBe('none')

    const lowWorld = solidFloorWorld()
    lowWorld.set(1, 64, 0, 'stone')
    const low = place('cobblestone_wall', lowWorld, Direction.UP).state
    expect(low?.getValue('east')).toBe('low')
    expect(low?.getValue('north')).toBe('none')

    const tallWorld = solidFloorWorld()
    tallWorld.set(1, 64, 0, 'stone')
    tallWorld.set(0, 65, 0, 'stone')
    const tall = place('cobblestone_wall', tallWorld, Direction.UP).state
    expect(tall?.getValue('east')).toBe('tall')

    // A bottom slab above covers the wall's DOWN face tests; a top slab does not.
    const slabBottomWorld = solidFloorWorld()
    slabBottomWorld.set(1, 64, 0, 'stone')
    slabBottomWorld.set(0, 65, 0, BlockState.fromName('oak_slab', { type: 'bottom', waterlogged: false }))
    expect(place('cobblestone_wall', slabBottomWorld, Direction.UP).state?.getValue('east')).toBe('tall')

    const slabTopWorld = solidFloorWorld()
    slabTopWorld.set(1, 64, 0, 'stone')
    slabTopWorld.set(0, 65, 0, BlockState.fromName('oak_slab', { type: 'top', waterlogged: false }))
    expect(place('cobblestone_wall', slabTopWorld, Direction.UP).state?.getValue('east')).toBe('low')
  })

  it('raises the post according to WallBlock#shouldRaisePost rules', () => {
    // Opposite low sides with air above: post stays low.
    const lowPair = solidFloorWorld()
    lowPair.set(0, 64, -1, 'stone')
    lowPair.set(0, 64, 1, 'stone')
    const lowState = place('cobblestone_wall', lowPair, Direction.UP).state
    expect(lowState?.getValue('north')).toBe('low')
    expect(lowState?.getValue('south')).toBe('low')
    expect(lowState?.getValue('up')).toBe(false)

    // Same pair with a glass pane post above covering POST_TEST: post becomes tall.
    const coveredPost = solidFloorWorld()
    coveredPost.set(0, 64, -1, 'stone')
    coveredPost.set(0, 64, 0 + 1, 'stone')
    coveredPost.set(0, 65, 0, 'glass_pane')
    expect(place('cobblestone_wall', coveredPost, Direction.UP).state?.getValue('up')).toBe(true)

    // Opposite TALL sides force the post low (cross-tall short-circuit).
    const crossTall = solidFloorWorld()
    crossTall.set(0, 64, -1, 'stone')
    crossTall.set(0, 64, 1, 'stone')
    crossTall.set(0, 65, 0, 'stone')
    const crossState = place('cobblestone_wall', crossTall, Direction.UP).state
    expect(crossState?.getValue('north')).toBe('tall')
    expect(crossState?.getValue('south')).toBe('tall')
    expect(crossState?.getValue('up')).toBe(false)

    // WALL_POST_OVERRIDE blocks raise the post without covering POST_TEST.
    for (const above of ['torch', 'oak_sign', 'white_banner', 'stone_pressure_plate', 'tripwire']) {
      const world = solidFloorWorld()
      world.set(0, 64, -1, 'stone')
      world.set(0, 64, 1, 'stone')
      world.set(0, 65, 0, above)
      expect(place('cobblestone_wall', world, Direction.UP).state?.getValue('up'), above).toBe(true)
    }

    const wallAbove = solidFloorWorld()
    wallAbove.set(0, 64, -1, 'stone')
    wallAbove.set(0, 64, 1, 'stone')
    wallAbove.set(0, 65, 0, BlockState.fromName('cobblestone_wall', { up: true }))
    expect(place('cobblestone_wall', wallAbove, Direction.UP).state?.getValue('up')).toBe(true)
  })
})

describe('BlockPlacement pointed dripstone (PointedDripstoneBlock#getStateForPlacement)', () => {
  it('determines tip direction, thickness chain, secondary-use flag and flowing waterlogging', () => {
    const floor = place('pointed_dripstone', solidFloorWorld(), Direction.UP).state
    expect(floor?.getValue('vertical_direction')).toBe('up')
    expect(floor?.getValue('thickness')).toBe('tip')
    expect(floor?.getValue('waterlogged')).toBe(false)

    const ceilingWorld = solidFloorWorld()
    ceilingWorld.set(0, 65, 0, 'stone')
    const ceiling = place('pointed_dripstone', ceilingWorld, Direction.UP, { pitch: -45 }).state
    expect(ceiling?.getValue('vertical_direction')).toBe('down')
    expect(ceiling?.getValue('thickness')).toBe('tip')

    const unsupported = place('pointed_dripstone', new TestWorld(), Direction.EAST)
    expect(unsupported.state).toBeNull()

    const tipMergeWorld = solidFloorWorld()
    tipMergeWorld.set(0, 65, 0, BlockState.fromName('pointed_dripstone', {
      vertical_direction: 'down', thickness: 'tip', waterlogged: false
    }))
    const merge = place('pointed_dripstone', tipMergeWorld, Direction.UP).state
    expect(merge?.getValue('vertical_direction')).toBe('up')
    expect(merge?.getValue('thickness')).toBe('tip_merge')

    const mergeSecondary = place('pointed_dripstone', tipMergeWorld, Direction.UP, { crouching: true }).state
    expect(mergeSecondary?.getValue('thickness')).toBe('tip')

    const frustumWorld = solidFloorWorld()
    frustumWorld.set(0, 65, 0, BlockState.fromName('pointed_dripstone', {
      vertical_direction: 'up', thickness: 'tip', waterlogged: false
    }))
    expect(place('pointed_dripstone', frustumWorld, Direction.UP).state?.getValue('thickness')).toBe('frustum')

    const baseWorld = solidFloorWorld()
    baseWorld.set(0, 65, 0, BlockState.fromName('pointed_dripstone', {
      vertical_direction: 'up', thickness: 'frustum', waterlogged: false
    }))
    expect(place('pointed_dripstone', baseWorld, Direction.UP).state?.getValue('thickness')).toBe('base')

    const middleWorld = solidFloorWorld()
    middleWorld.set(0, 65, 0, BlockState.fromName('pointed_dripstone', {
      vertical_direction: 'up', thickness: 'frustum', waterlogged: false
    }))
    const middle = place('pointed_dripstone', middleWorld, Direction.UP, {
      clickedState: BlockState.fromName('pointed_dripstone', {
        vertical_direction: 'up', thickness: 'base', waterlogged: false
      })
    }).state
    expect(middle?.getValue('thickness')).toBe('middle')

    const wetWorld = solidFloorWorld()
    wetWorld.set(0, 64, 0, BlockState.fromName('water', { level: 2 }))
    const wet = place('pointed_dripstone', wetWorld, Direction.UP).state
    expect(wet?.getValue('vertical_direction')).toBe('up')
    expect(wet?.getValue('waterlogged')).toBe(true)
  })

  it('canSurvive checks the support in the tip direction or a same-direction dripstone', () => {
    const support = BlockState.fromName('pointed_dripstone', { vertical_direction: 'up', thickness: 'tip', waterlogged: false })
    const world = new TestWorld()
    expect(canSurvive(support, world, TARGET)).toBe(false)
    world.set(0, 63, 0, 'stone')
    expect(canSurvive(support, world, TARGET)).toBe(true)
    world.set(0, 63, 0, BlockState.fromName('pointed_dripstone', { vertical_direction: 'up', thickness: 'tip', waterlogged: false }))
    expect(canSurvive(support, world, TARGET)).toBe(true)
    world.set(0, 63, 0, BlockState.fromName('pointed_dripstone', { vertical_direction: 'down', thickness: 'tip', waterlogged: false }))
    expect(canSurvive(support, world, TARGET)).toBe(false)
    world.set(0, 63, 0, 'stone')
    world.set(0, 65, 0, 'stone')
  })
})

describe('BlockPlacement creaking heart, huge mushroom, lectern and chest', () => {
  it('sets creaking heart axis from the clicked face and active from pale oak logs', () => {
    const world = solidFloorWorld()
    const logY = BlockState.fromName('pale_oak_log', { axis: 'y' })
    world.set(0, 63, 0, logY)
    world.set(0, 65, 0, logY)
    const placed = place('creaking_heart', world, Direction.UP, { clickedState: logY }).state
    expect(placed?.getValue('axis')).toBe('y')
    expect(placed?.getValue('active')).toBe(true)
    expect(placed?.getValue('natural')).toBe(false)

    const missing = solidFloorWorld()
    missing.set(0, 63, 0, logY)
    expect(place('creaking_heart', missing, Direction.UP, { clickedState: logY }).state?.getValue('active')).toBe(false)

    const xWorld = solidFloorWorld()
    const logX = BlockState.fromName('pale_oak_log', { axis: 'x' })
    xWorld.set(-1, 64, 0, logX)
    xWorld.set(1, 64, 0, logX)
    const placedX = place('creaking_heart', xWorld, Direction.EAST, { clickedState: logX }).state
    expect(placedX?.getValue('axis')).toBe('x')
    expect(placedX?.getValue('active')).toBe(true)

    const wrongAxis = solidFloorWorld()
    wrongAxis.set(-1, 64, 0, logX)
    wrongAxis.set(1, 64, 0, BlockState.fromName('pale_oak_log', { axis: 'z' }))
    expect(place('creaking_heart', wrongAxis, Direction.EAST, { clickedState: logX }).state?.getValue('active')).toBe(false)
  })

  it('derives huge mushroom face states from same-block neighbours', () => {
    const world = new TestWorld()
    const brown = BlockState.fromName('brown_mushroom_block')
    world.set(0, 63, 0, brown)
    world.set(0, 64, -1, brown)
    world.set(1, 64, 0, brown)
    world.set(0, 65, 0, brown)
    world.set(0, 64, 1, BlockState.fromName('red_mushroom_block'))
    const state = place('brown_mushroom_block', world, Direction.UP, { clickedState: brown }).state
    expect(state?.getValue('down')).toBe(false)
    expect(state?.getValue('north')).toBe(false)
    expect(state?.getValue('east')).toBe(false)
    expect(state?.getValue('up')).toBe(false)
    expect(state?.getValue('south')).toBe(true)
    expect(state?.getValue('west')).toBe(true)

    const stemWorld = new TestWorld()
    const stem = BlockState.fromName('mushroom_stem')
    stemWorld.set(0, 63, 0, stem)
    const stemState = place('mushroom_stem', stemWorld, Direction.UP, { clickedState: stem }).state
    expect(stemState?.getValue('down')).toBe(false)
    expect(stemState?.getValue('up')).toBe(true)
  })

  it('predicts lectern facing and client-side has_book=false', () => {
    const north = place('lectern', solidFloorWorld(), Direction.UP, { yaw: 0 }).state
    expect(north?.getValue('facing')).toBe('north')
    expect(north?.getValue('has_book')).toBe(false)
    expect(north?.getValue('powered')).toBe(false)

    const east = place('lectern', solidFloorWorld(), Direction.UP, { yaw: 90 }).state
    expect(east?.getValue('facing')).toBe('east')
  })

  it('handles double chest pairing for automatic and secondary-use placement', () => {
    const singleNorth = BlockState.fromName('chest', { facing: 'north', type: 'single', waterlogged: false })
    const base = place('chest', solidFloorWorld(), Direction.UP, { yaw: 0 }).state
    expect(base?.getValue('facing')).toBe('north')
    expect(base?.getValue('type')).toBe('single')

    const eastNeighbor = solidFloorWorld()
    eastNeighbor.set(1, 64, 0, singleNorth)
    expect(place('chest', eastNeighbor, Direction.UP, { yaw: 0 }).state?.getValue('type')).toBe('left')

    const westNeighbor = solidFloorWorld()
    westNeighbor.set(-1, 64, 0, singleNorth)
    expect(place('chest', westNeighbor, Direction.UP, { yaw: 0 }).state?.getValue('type')).toBe('right')

    const nonSingle = solidFloorWorld()
    nonSingle.set(1, 64, 0, BlockState.fromName('chest', { facing: 'north', type: 'left', waterlogged: false }))
    expect(place('chest', nonSingle, Direction.UP, { yaw: 0 }).state?.getValue('type')).toBe('single')

    const trappedNeighbor = solidFloorWorld()
    trappedNeighbor.set(1, 64, 0, BlockState.fromName('trapped_chest', { facing: 'north', type: 'single', waterlogged: false }))
    expect(place('chest', trappedNeighbor, Direction.UP, { yaw: 0 }).state?.getValue('type')).toBe('single')

    const secondaryRight = place('chest', solidFloorWorld(), Direction.EAST, {
      yaw: 0,
      crouching: true,
      clickedState: singleNorth
    }).state
    expect(secondaryRight?.getValue('facing')).toBe('north')
    expect(secondaryRight?.getValue('type')).toBe('right')

    const secondaryLeft = place('chest', solidFloorWorld(), Direction.WEST, {
      yaw: 0,
      crouching: true,
      clickedState: singleNorth
    }).state
    expect(secondaryLeft?.getValue('facing')).toBe('north')
    expect(secondaryLeft?.getValue('type')).toBe('left')

    const wetWorld = solidFloorWorld()
    wetWorld.set(0, 64, 0, BlockState.fromName('water', { level: 1 }))
    expect(place('chest', wetWorld, Direction.UP, { yaw: 0 }).state?.getValue('waterlogged')).toBe(true)
  })
})

describe('BlockPlacement hanging signs', () => {
  it('computes ceiling hanging sign attachment and rotation including chaining under hanging signs', () => {
    const stoneAbove = solidFloorWorld()
    stoneAbove.set(0, 65, 0, 'stone')
    const hanging = place('oak_hanging_sign', stoneAbove, Direction.UP, { yaw: 45 }).state
    expect(hanging?.getValue('attached')).toBe(false)
    expect(Number(hanging?.getValue('rotation'))).toBe(12)

    const airAbove = place('oak_hanging_sign', solidFloorWorld(), Direction.UP, { yaw: 45 }).state
    expect(airAbove?.getValue('attached')).toBe(true)
    expect(Number(airAbove?.getValue('rotation'))).toBe(10)

    const wallHangingAbove = solidFloorWorld()
    wallHangingAbove.set(0, 65, 0, BlockState.fromName('oak_wall_hanging_sign', { facing: 'north', waterlogged: false }))
    const chainedWall = place('oak_hanging_sign', wallHangingAbove, Direction.UP, { yaw: 0 }).state
    expect(chainedWall?.getValue('attached')).toBe(false)
    expect(Number(chainedWall?.getValue('rotation'))).toBe(8)

    const mismatchedAxis = place('oak_hanging_sign', wallHangingAbove, Direction.UP, { yaw: 90 }).state
    expect(mismatchedAxis?.getValue('attached')).toBe(true)

    const ceilingAbove = solidFloorWorld()
    ceilingAbove.set(0, 65, 0, BlockState.fromName('oak_hanging_sign', { rotation: 0, attached: false, waterlogged: false }))
    const chainedCeiling = place('oak_hanging_sign', ceilingAbove, Direction.UP, { yaw: 0 }).state
    expect(chainedCeiling?.getValue('attached')).toBe(false)

    const ceilingWrongAxis = solidFloorWorld()
    ceilingWrongAxis.set(0, 65, 0, BlockState.fromName('oak_hanging_sign', { rotation: 4, attached: false, waterlogged: false }))
    expect(place('oak_hanging_sign', ceilingWrongAxis, Direction.UP, { yaw: 0 }).state?.getValue('attached')).toBe(true)
  })

  it('checks wall hanging sign flanking support (sturdy face or matching-axis wall hanging sign)', () => {
    const supported = solidFloorWorld()
    supported.set(1, 64, 0, 'stone')
    const state = place('oak_wall_hanging_sign', supported, Direction.UP, { yaw: 0 }).state
    expect(state?.getValue('facing')).toBe('north')
    expect(state?.getValue('waterlogged')).toBe(false)

    const unsupported = place('oak_wall_hanging_sign', solidFloorWorld(), Direction.UP, { yaw: 0 }).state
    expect(unsupported).toBeNull()

    const signSupport = solidFloorWorld()
    signSupport.set(-1, 64, 0, BlockState.fromName('oak_wall_hanging_sign', { facing: 'north', waterlogged: false }))
    expect(place('oak_wall_hanging_sign', signSupport, Direction.UP, { yaw: 0 }).state?.getValue('facing')).toBe('north')

    const wrongAxisSign = solidFloorWorld()
    wrongAxisSign.set(-1, 64, 0, BlockState.fromName('oak_wall_hanging_sign', { facing: 'east', waterlogged: false }))
    expect(place('oak_wall_hanging_sign', wrongAxisSign, Direction.UP, { yaw: 0 }).state).toBeNull()

    const wallSign = BlockState.fromName('oak_wall_hanging_sign', { facing: 'north', waterlogged: false })
    const world = solidFloorWorld()
    world.set(1, 64, 0, 'stone')
    expect(canSurvive(wallSign, world, TARGET)).toBe(true)
    // WallHangingSignBlock does not override canSurvive (BlockBehaviour default true); only its
    // getStateForPlacement checks flanking support (tested above).
    expect(canSurvive(wallSign, solidFloorWorld(), TARGET)).toBe(true)
  })
})

describe('BlockPlacement canBeReplaced context overrides', () => {
  it('slab doubling only when holding the same slab and clicking the matching half', () => {
    const bottom = BlockState.fromName('oak_slab', { type: 'bottom', waterlogged: false })
    const topWorld = solidFloorWorld()
    const up = place('oak_slab', topWorld, Direction.UP, { clickedState: bottom })
    expect(up.context.replacingClickedOnBlock()).toBe(true)
    expect(up.state?.getValue('type')).toBe('double')

    const side = place('oak_slab', solidFloorWorld(), Direction.NORTH, { clickedState: bottom })
    expect(side.context.replacingClickedOnBlock()).toBe(false)

    const highSide = place('oak_slab', solidFloorWorld(), Direction.NORTH, {
      clickedState: bottom,
      clickYOffset: 0.3
    })
    expect(highSide.context.replacingClickedOnBlock()).toBe(true)
    expect(highSide.state?.getValue('type')).toBe('double')

    const doubleSlab = BlockState.fromName('oak_slab', { type: 'double', waterlogged: false })
    expect(place('oak_slab', solidFloorWorld(), Direction.UP, { clickedState: doubleSlab })
      .context.replacingClickedOnBlock()).toBe(false)
    expect(place('stone', solidFloorWorld(), Direction.UP, { clickedState: bottom })
      .context.replacingClickedOnBlock()).toBe(false)
  })

  it('snow layers, pink petals, candles, sea pickles, turtle eggs and scaffolding', () => {
    const snow1 = BlockState.fromName('snow', { layers: 1 })
    const snowPlace = place('snow', solidFloorWorld(), Direction.UP, { clickedState: snow1 })
    expect(snowPlace.context.replacingClickedOnBlock()).toBe(true)
    expect(Number(snowPlace.state?.getValue('layers'))).toBe(2)
    expect(place('snow', solidFloorWorld(), Direction.NORTH, { clickedState: snow1 })
      .context.replacingClickedOnBlock()).toBe(false)
    expect(place('dirt', solidFloorWorld(), Direction.UP, { clickedState: snow1 })
      .context.replacingClickedOnBlock()).toBe(true)
    expect(place('dirt', solidFloorWorld(), Direction.UP, {
      clickedState: BlockState.fromName('snow', { layers: 2 })
    }).context.replacingClickedOnBlock()).toBe(false)

    const petals = BlockState.fromName('pink_petals', { facing: 'north', flower_amount: 1 })
    const petalsPlace = place('pink_petals', solidFloorWorld(), Direction.UP, { clickedState: petals })
    expect(petalsPlace.context.replacingClickedOnBlock()).toBe(true)
    expect(Number(petalsPlace.state?.getValue('flower_amount'))).toBe(2)
    expect(petalsPlace.state?.getValue('facing')).toBe('north')
    expect(place('pink_petals', solidFloorWorld(), Direction.UP, { clickedState: petals, crouching: true })
      .context.replacingClickedOnBlock()).toBe(false)

    const candle = BlockState.fromName('candle', { candles: 1, lit: false, waterlogged: false })
    const candlePlace = place('candle', solidFloorWorld(), Direction.UP, { clickedState: candle })
    expect(candlePlace.context.replacingClickedOnBlock()).toBe(true)
    expect(Number(candlePlace.state?.getValue('candles'))).toBe(2)
    expect(place('stone', solidFloorWorld(), Direction.UP, { clickedState: candle })
      .context.replacingClickedOnBlock()).toBe(false)

    const pickle = BlockState.fromName('sea_pickle', { pickles: 3, waterlogged: true })
    const picklePlace = place('sea_pickle', solidFloorWorld(), Direction.UP, { clickedState: pickle })
    expect(picklePlace.context.replacingClickedOnBlock()).toBe(true)
    expect(Number(picklePlace.state?.getValue('pickles'))).toBe(4)
    expect(place('sea_pickle', solidFloorWorld(), Direction.UP, { clickedState: pickle, crouching: true })
      .context.replacingClickedOnBlock()).toBe(false)

    const egg = BlockState.fromName('turtle_egg', { eggs: 1, hatch: '0' })
    const eggPlace = place('turtle_egg', solidFloorWorld(), Direction.UP, { clickedState: egg })
    expect(eggPlace.context.replacingClickedOnBlock()).toBe(true)
    expect(Number(eggPlace.state?.getValue('eggs'))).toBe(2)

    const scaffolding = BlockState.fromName('scaffolding', { distance: '7', bottom: true, waterlogged: false })
    const scaffoldPlace = place('scaffolding', solidFloorWorld(), Direction.UP, { clickedState: scaffolding })
    expect(scaffoldPlace.context.replacingClickedOnBlock()).toBe(true)
    expect(place('stone', solidFloorWorld(), Direction.UP, { clickedState: scaffolding })
      .context.replacingClickedOnBlock()).toBe(false)
  })

  it('multiface, vine, pitcher crop and growing plant body overrides', () => {
    const emptyLichen = BlockState.fromName('glow_lichen')
    const lichenWorld = solidFloorWorld()
    lichenWorld.set(0, 63, 1, 'stone')
    const lichenPlace = place('glow_lichen', lichenWorld, Direction.UP, { clickedState: emptyLichen })
    expect(lichenPlace.context.replacingClickedOnBlock()).toBe(true)
    expect(lichenPlace.state?.getValue('south')).toBe(true)

    const fullLichen = BlockState.fromName('glow_lichen', {
      down: true, up: true, north: true, south: true, east: true, west: true, waterlogged: false
    })
    expect(place('glow_lichen', solidFloorWorld(), Direction.UP, { clickedState: fullLichen })
      .context.replacingClickedOnBlock()).toBe(false)
    expect(place('stone', solidFloorWorld(), Direction.UP, { clickedState: fullLichen })
      .context.replacingClickedOnBlock()).toBe(true)

    const partialVine = BlockState.fromName('vine', {
      up: true, north: true, south: true, west: true, east: false
    })
    expect(place('vine', solidFloorWorld(), Direction.UP, { clickedState: partialVine })
      .context.replacingClickedOnBlock()).toBe(true)
    const fullVine = BlockState.fromName('vine', {
      up: true, north: true, south: true, west: true, east: true
    })
    expect(place('vine', solidFloorWorld(), Direction.UP, { clickedState: fullVine })
      .context.replacingClickedOnBlock()).toBe(false)
    expect(place('stone', solidFloorWorld(), Direction.UP, { clickedState: fullVine })
      .context.replacingClickedOnBlock()).toBe(false)

    const pitcher = BlockState.fromName('pitcher_crop', { half: 'lower', age: '0' })
    expect(place('pitcher_pod', solidFloorWorld(), Direction.UP, { clickedState: pitcher })
      .context.replacingClickedOnBlock()).toBe(false)

    const vineBody = BlockState.fromName('cave_vines_plant', { berries: false })
    expect(place('glow_berries', solidFloorWorld(), Direction.UP, { clickedState: vineBody })
      .context.replacingClickedOnBlock()).toBe(false)
  })
})

describe('BlockPlacement multiface and vine survival rules', () => {
  it('places resin_clump as a MultifaceBlock and allows same-item partial clump replacement', () => {
    const world = new TestWorld()
    world.set(0, 64, 1, 'stone')
    const placed = place('resin_clump', world, Direction.UP, { clickedState: 'lantern' })
    expect(placed.state?.getValue('south')).toBe(true)
    expect(placed.state?.getValue('north')).toBe(false)
    expect(placed.state?.getValue('waterlogged')).toBe(false)

    // Existing partial resin_clump + resin_clump item replaces the clump and adds a face.
    const partial = BlockState.fromName('resin_clump', {
      east: true, waterlogged: false
    })
    const partialWorld = new TestWorld()
    partialWorld.set(0, 63, 1, 'stone')
    const added = place('resin_clump', partialWorld, Direction.UP, { clickedState: partial })
    expect(added.context.replacingClickedOnBlock()).toBe(true)
    expect(added.state?.getValue('east')).toBe(true)
    expect(added.state?.getValue('south')).toBe(true)
    expect(added.state?.getValue('north')).toBe(false)

    // A full resin_clump cannot be replaced by another resin_clump item, but any other item
    // can replace a multiface block (vanilla MultifaceBlock#canBeReplaced).
    const full = BlockState.fromName('resin_clump', {
      down: true, up: true, north: true, south: true, east: true, west: true, waterlogged: false
    })
    expect(place('resin_clump', solidFloorWorld(), Direction.UP, { clickedState: full })
      .context.replacingClickedOnBlock()).toBe(false)
    expect(place('stone', solidFloorWorld(), Direction.UP, { clickedState: full })
      .context.replacingClickedOnBlock()).toBe(true)
  })

  it('accepts glow_lichen, sculk_vein and resin_clump on leaves faces and rejects unsupported faces', () => {
    for (const name of ['glow_lichen', 'sculk_vein', 'resin_clump']) {
      const leavesWorld = new TestWorld()
      leavesWorld.set(1, 64, 0, 'oak_leaves')
      const placed = place(name, leavesWorld, Direction.UP, { clickedState: 'lantern' }).state
      expect(placed?.getValue('east'), name).toBe(true)
      const placedState = placed!
      expect(canSurvive(placedState, leavesWorld, TARGET), `${name} placement on leaves`).toBe(true)

      // Reject a face with no support at all (air neighbour).
      const unsupported = BlockState.fromName(name, { north: true, waterlogged: false })
      expect(canSurvive(unsupported, solidFloorWorld(), TARGET), `${name} unsupported`).toBe(false)
      // A supported face next to a full block is accepted.
      const stoneWorld = solidFloorWorld()
      stoneWorld.set(0, 64, -1, 'stone')
      expect(canSurvive(unsupported, stoneWorld, TARGET), `${name} stone`).toBe(true)
      // Mixed supported/unsupported faces must all be supported (vanilla MultifaceBlock#canSurvive).
      const mixedWorld = solidFloorWorld()
      mixedWorld.set(0, 64, -1, 'stone')
      const mixed = BlockState.fromName(name, { north: true, south: true, waterlogged: false })
      expect(canSurvive(mixed, mixedWorld, TARGET), `${name} mixed`).toBe(false)
    }
  })

  it('accepts horizontal vines chained under an above vine and rejects unsupported faces', () => {
    const aboveVine = BlockState.fromName('vine', { north: true })
    const world = new TestWorld()
    world.set(0, 65, 0, aboveVine)
    const lowerVine = BlockState.fromName('vine', { north: true })
    expect(canSurvive(lowerVine, world, TARGET)).toBe(true)

    const placed = place('vine', world, Direction.UP, { clickedState: 'lantern' }).state
    expect(placed?.getValue('north')).toBe(true)
    expect(canSurvive(placed!, world, TARGET)).toBe(true)

    // Unsupported horizontal face is rejected (above vine does not have north=true).
    const noChainWorld = new TestWorld()
    noChainWorld.set(0, 65, 0, BlockState.fromName('vine', { north: false }))
    expect(canSurvive(lowerVine, noChainWorld, TARGET)).toBe(false)

    // Horizontal face next to a full collision shape (leaves) is accepted.
    const leavesWorld = new TestWorld()
    leavesWorld.set(0, 64, -1, 'oak_leaves')
    expect(canSurvive(lowerVine, leavesWorld, TARGET)).toBe(true)

    // UP face is supported by a block above (stone), and rejected with air above.
    const upVine = BlockState.fromName('vine', { up: true })
    const stoneAbove = new TestWorld()
    stoneAbove.set(0, 65, 0, 'stone')
    expect(canSurvive(upVine, stoneAbove, TARGET)).toBe(true)
    expect(canSurvive(upVine, new TestWorld(), TARGET)).toBe(false)
  })
})

describe('BlockPlacement rotation segments', () => {
  it('matches vanilla RotationSegment conversions for signs, banners, hanging signs and skulls', () => {
    expect(Number(place('oak_sign', solidFloorWorld(), Direction.UP, { yaw: 0 }).state?.getValue('rotation'))).toBe(8)
    expect(Number(place('white_banner', solidFloorWorld(), Direction.UP, { yaw: 0 }).state?.getValue('rotation'))).toBe(8)
    expect(Number(place('skeleton_skull', solidFloorWorld(), Direction.UP, { yaw: 0 }).state?.getValue('rotation'))).toBe(0)
    expect(Number(place('skeleton_skull', solidFloorWorld(), Direction.UP, { yaw: 90 }).state?.getValue('rotation'))).toBe(4)
  })
})
