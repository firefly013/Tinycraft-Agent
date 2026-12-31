import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import { Settings } from '../../../src/api/Settings'
import { BetterBlockPos } from '../../../src/api/utils/BetterBlockPos'
import { Direction } from '../../../src/api/utils/Direction'
import { MovementStatus } from '../../../src/api/pathing/movement/MovementStatus'
import { BlockState } from '../../../src/utils/BlockState'
import { Input } from '../../../src/api/utils/input/Input'
import { BlockHitResult } from '../../../src/api/utils/HitResult'
import { BlockPos } from '../../../src/api/utils/BlockPos'
import {
  COST_INF,
  CENTER_AFTER_FALL_COST,
  FALL_N_BLOCKS_COST,
  JUMP_ONE_BLOCK_COST,
  LADDER_DOWN_ONE_COST,
  LADDER_UP_ONE_COST,
  SPRINT_MULTIPLIER,
  SPRINT_ONE_BLOCK_COST,
  WALK_OFF_BLOCK_COST,
  WALK_ONE_BLOCK_COST
} from '../../../src/api/pathing/movement/ActionCosts'
import { CalculationContext } from '../../../src/pathing/movement/CalculationContext'
import { MutableMoveResult } from '../../../src/utils/pathing/MutableMoveResult'
import { MovementTraverse } from '../../../src/pathing/movement/movements/MovementTraverse'
import { MovementAscend } from '../../../src/pathing/movement/movements/MovementAscend'
import { MovementDescend } from '../../../src/pathing/movement/movements/MovementDescend'
import { MovementDiagonal } from '../../../src/pathing/movement/movements/MovementDiagonal'
import { MovementDownward } from '../../../src/pathing/movement/movements/MovementDownward'
import { MovementFall } from '../../../src/pathing/movement/movements/MovementFall'
import { MovementParkour } from '../../../src/pathing/movement/movements/MovementParkour'
import { MovementPillar } from '../../../src/pathing/movement/movements/MovementPillar'
import { MovementState } from '../../../src/pathing/movement/MovementState'
import { getInventoryBehavior } from '../../../src/pathing/movement/InventoryHelper'
import { EMPTY_ITEM, TestContext, TestPlayer, TestWorld, fakeWorldData, makeTestBaritone, item } from './helpers'

const STONE_MINING = 150 + 2 // 1 / (50 / 7500) + blockBreakAdditionalPenalty

interface Env {
  world: TestWorld
  player: TestPlayer
  settings: Settings
  ctx: TestContext
  context: CalculationContext
  baritone: ReturnType<typeof makeTestBaritone>
}

function env (opts: { settings?: Settings; player?: TestPlayer; world?: TestWorld } = {}): Env {
  const world = opts.world ?? new TestWorld()
  const player = opts.player ?? new TestPlayer({ pos: { x: 0.5, y: 0, z: 0.5 } })
  const settings = opts.settings ?? new Settings()
  const ctx = new TestContext({ world, player, settings, worldData: fakeWorldData() })
  const baritone = makeTestBaritone(ctx)
  const context = new CalculationContext(baritone)
  return { world, player, settings, ctx, context, baritone }
}

describe('MovementTraverse', () => {
  it('costs flat sprinting traverse as WALK_ONE_BLOCK_COST * SPRINT_MULTIPLIER', () => {
    const { world, context } = env()
    world.set(0, -1, 0, 'stone')
    world.set(1, -1, 0, 'stone')
    expect(MovementTraverse.cost(context, 0, 0, 0, 1, 0)).toBeCloseTo(WALK_ONE_BLOCK_COST * SPRINT_MULTIPLIER, 10)
  })

  it('does not sprint when allowSprint is off', () => {
    const settings = new Settings()
    settings.allowSprint.value = false
    const { world, context } = env({ settings })
    world.fill(0, -1, 0, 2, -1, 2, 'stone')
    expect(MovementTraverse.cost(context, 0, 0, 0, 1, 0)).toBeCloseTo(WALK_ONE_BLOCK_COST, 10)
  })

  it('adds mining duration for blocks in the way and returns COST_INF when breaking is disabled', () => {
    const settings = new Settings()
    const { world, context } = env({ settings })
    world.fill(0, -1, 0, 2, -1, 2, 'stone')
    world.set(1, 0, 0, 'stone')
    expect(MovementTraverse.cost(context, 0, 0, 0, 1, 0)).toBeCloseTo(WALK_ONE_BLOCK_COST + STONE_MINING, 8)
    const noBreak = new Settings()
    noBreak.allowBreak.value = false
    const e2 = env({ settings: noBreak })
    e2.world.fill(0, -1, 0, 2, -1, 2, 'stone')
    e2.world.set(1, 0, 0, 'stone')
    expect(MovementTraverse.cost(e2.context, 0, 0, 0, 1, 0)).toBe(COST_INF)
  })

  it('returns COST_INF for a bridge with no throwaway and includes place cost when a side place exists', () => {
    const settings = new Settings()
    const { world, context } = env({ settings, player: new TestPlayer({ items: [] }) })
    world.set(0, -1, 0, 'stone')
    // no block under dest, and a side block adjacent to dest.below at (1,-1,0)
    expect(MovementTraverse.cost(context, 0, 0, 0, 1, 0)).toBe(COST_INF)

    // put a dirt in hotbar and a side block at (2,-1,0) to place against
    const e2 = env({ settings: new Settings(), player: new TestPlayer({ items: [item('dirt')] }) })
    e2.world.set(0, -1, 0, 'stone')
    e2.world.set(2, -1, 0, 'stone')
    const cost = MovementTraverse.cost(e2.context, 0, 0, 0, 1, 0)
    expect(cost).toBeCloseTo(WALK_ONE_BLOCK_COST + e2.settings.blockPlacementPenalty.value, 10)
  })

  it('updateState returns SUCCESS when feet are at dest', () => {
    const player = new TestPlayer({ pos: { x: 1.5, y: 0, z: 0.5 } })
    const { world, baritone } = env({ player })
    world.set(0, -1, 0, 'stone')
    world.set(1, -1, 0, 'stone')
    const movement = new MovementTraverse(baritone, new BetterBlockPos(0, 0, 0), new BetterBlockPos(1, 0, 0))
    expect(movement.update()).toBe(MovementStatus.SUCCESS)
    expect(movement.getDest().equals(new BetterBlockPos(1, 0, 0))).toBe(true)
    expect(movement.getDirection().equals(new BetterBlockPos(1, 0, 0))).toBe(true)
    movement.reset()
    expect(movement.safeToCancel()).toBe(true)
  })
})

describe('MovementAscend', () => {
  it('costs a one-block step up as jump/one-block cost + jumpPenalty', () => {
    const player = new TestPlayer({ pos: { x: 0.5, y: 0, z: 0.5 } })
    const { world, context } = env({ player })
    world.set(0, -1, 0, 'stone')
    world.set(1, 0, 0, 'stone') // step block
    const expected = Math.max(JUMP_ONE_BLOCK_COST, WALK_ONE_BLOCK_COST) + 2
    expect(MovementAscend.cost(context, 0, 0, 0, 1, 0)).toBeCloseTo(expected, 10)
  })

  it('rejects a falling block above the path when it would fall on us', () => {
    const { world, context } = env()
    world.set(0, -1, 0, 'stone')
    world.set(1, 0, 0, 'stone')
    world.set(0, 3, 0, 'sand')
    expect(MovementAscend.cost(context, 0, 0, 0, 1, 0)).toBe(COST_INF)
  })

  it('returns COST_INF when ascending from a bottom slab onto a full block', () => {
    const { world, context } = env()
    world.set(0, -1, 0, 'stone')
    world.set(1, 0, 0, 'stone')
    const w2 = new TestWorld()
    w2.set(0, -1, 0, 'oak_slab', { type: 'bottom' })
    w2.set(1, 0, 0, 'stone')
    const e2 = env({ world: w2 })
    expect(MovementAscend.cost(e2.context, 0, 0, 0, 1, 0)).toBe(COST_INF)
  })

  it('returns UNREACHABLE when player falls below src', () => {
    const player = new TestPlayer({ pos: { x: 0.5, y: -1, z: 0.5 } })
    const { world, baritone } = env({ player })
    world.set(0, -2, 0, 'stone')
    world.set(1, 0, 0, 'stone')
    const movement = new MovementAscend(baritone, new BetterBlockPos(0, 0, 0), new BetterBlockPos(1, 1, 0))
    expect(movement.update()).toBe(MovementStatus.UNREACHABLE)
  })
})

describe('MovementDescend / MovementFall', () => {
  it('costs a one-block descend with WALK_OFF_BLOCK_COST + max(FALL_N_BLOCKS_COST[1], CENTER_AFTER_FALL_COST)', () => {
    const { world, context } = env()
    world.set(0, 0, 0, 'stone') // platform under src
    world.set(1, -1, 0, 'stone') // ground under dest
    const res = new MutableMoveResult()
    MovementDescend.cost(context, 0, 1, 0, 1, 0, res)
    expect(res.x).toBe(1)
    expect(res.y).toBe(0)
    expect(res.z).toBe(0)
    expect(res.cost).toBeCloseTo(
      WALK_OFF_BLOCK_COST + Math.max(FALL_N_BLOCKS_COST[1]!, CENTER_AFTER_FALL_COST),
      10
    )
  })

  it('costs a safe 3-block fall and rejects a dangerous drop without a water bucket', () => {
    const { world, context } = env()
    world.set(0, 2, 0, 'stone') // platform under src y=3
    world.set(1, -1, 0, 'stone') // ground; drop from feet y=3 to y=0
    const fall = new MovementFall(context.getBaritone(), new BetterBlockPos(0, 3, 0), new BetterBlockPos(1, 0, 0))
    expect(fall.calculateCost(context)).toBeCloseTo(WALK_OFF_BLOCK_COST + FALL_N_BLOCKS_COST[4]!, 10)

    const w2 = new TestWorld()
    w2.set(0, 3, 0, 'stone') // platform under src y=4
    w2.set(1, -1, 0, 'stone') // drop 4 blocks -> fall block delta 5
    const e2 = env({ world: w2 })
    const fall2 = new MovementFall(e2.context.getBaritone(), new BetterBlockPos(0, 4, 0), new BetterBlockPos(1, 0, 0))
    expect(fall2.calculateCost(e2.context)).toBe(COST_INF)
  })

  it('uses a water bucket for a large fall when available', () => {
    const player = new TestPlayer({ items: [item('water_bucket')] })
    const w = new TestWorld()
    w.set(0, 3, 0, 'stone')
    w.set(1, -1, 0, 'stone')
    const e = env({ world: w, player })
    const fall = new MovementFall(e.baritone, new BetterBlockPos(0, 4, 0), new BetterBlockPos(1, 0, 0))
    const cost = fall.calculateCost(e.context)
    expect(cost).toBeCloseTo(
      WALK_OFF_BLOCK_COST + FALL_N_BLOCKS_COST[5]! + e.settings.blockPlacementPenalty.value,
      10
    )
  })

  it('falls into still water and stops at the water surface block', () => {
    const w = new TestWorld()
    w.set(0, 4, 0, 'stone') // platform under src y=5
    w.set(1, 2, 0, 'water') // water at newY=2 (fallHeight 3)
    w.set(1, 1, 0, 'stone') // canWalkOn below water
    const e = env({ world: w })
    const res = new MutableMoveResult()
    MovementDescend.cost(e.context, 0, 5, 0, 1, 0, res)
    expect(res.x).toBe(1)
    expect(res.y).toBe(2)
    expect(res.z).toBe(0)
    expect(res.cost).toBeCloseTo(WALK_OFF_BLOCK_COST + FALL_N_BLOCKS_COST[3]!, 10)
  })

  it('does not treat a waterlogged solid top as water to fall into', () => {
    const w = new TestWorld()
    w.set(0, 4, 0, 'stone')
    w.set(1, 2, 0, 'quartz_slab', { type: 'top', waterlogged: true })
    w.set(1, 1, 0, 'stone')
    const e = env({ world: w })
    const res = new MutableMoveResult()
    MovementDescend.cost(e.context, 0, 5, 0, 1, 0, res)
    expect(res.y).toBe(3) // stands on top of the top slab, not in the water
  })

  it('updateState returns SUCCESS at ground level and safeMode detects obstacles ahead', () => {
    const player = new TestPlayer({ pos: { x: 1.5, y: 0, z: 0.5 } })
    const { world, baritone, ctx } = env({ player })
    world.set(0, 1, 0, 'stone')
    world.set(1, -1, 0, 'stone')
    const movement = new MovementDescend(baritone, new BetterBlockPos(0, 1, 0), new BetterBlockPos(1, 0, 0))
    expect(movement.update()).toBe(MovementStatus.SUCCESS)
    expect(movement.safeMode()).toBe(false)
    // obstacle into block at dest - src.below + dest = (2, 0, 0)?
    world.set(2, 0, 0, 'cactus')
    expect(movement.safeMode()).toBe(true)
    movement.forceSafeMode()
    expect(movement.safeMode()).toBe(true)
    expect(ctx.player().getInventory().selected).toBe(0)
  })

  it('refuses a water bucket fall when the landing block accepts water (waterlogged)', () => {
    const player = new TestPlayer({ items: [item('water_bucket')] })
    const w = new TestWorld()
    w.set(0, 3, 0, 'stone')
    w.set(1, -1, 0, BlockState.fromName('oak_slab', { type: 'top', waterlogged: true }))
    const e = env({ world: w, player })
    const fall = new MovementFall(e.baritone, new BetterBlockPos(0, 4, 0), new BetterBlockPos(1, 0, 0))
    expect(fall.calculateCost(e.context)).toBe(COST_INF)
  })

  it('updateState selects the water bucket and right-clicks while falling toward a bucket-needed drop', () => {
    const player = new TestPlayer({
      pos: { x: 1.5, y: 2.5, z: 0.5 },
      onGround: false,
      items: [item('dirt'), item('water_bucket')]
    })
    const e = env({ player })
    e.world.set(0, 3, 0, 'stone')
    e.world.set(1, -1, 0, 'stone')
    e.ctx.objectLook = new BlockHitResult(new Vec3(1, 0, 0), Direction.UP, new BlockPos(1, -1, 0), false)
    const fall = new MovementFall(e.baritone, new BetterBlockPos(0, 4, 0), new BetterBlockPos(1, 0, 0))
    expect(fall.update()).toBe(MovementStatus.RUNNING)
    expect(player.getInventory().selected).toBe(1)
    const hooks = e.baritone as unknown as {
      _inputs: Map<Input, boolean>
      _lookTargets: { rotation: { getPitch(): number } }[]
    }
    expect(hooks._inputs.get(Input.CLICK_RIGHT)).toBe(true)
    expect(hooks._lookTargets[hooks._lookTargets.length - 1]!.rotation.getPitch()).toBeCloseTo(90, 5)
  })

  it('MovementFall safeToCancel is true only at src or when not running', () => {
    const player = new TestPlayer({ pos: { x: 0.5, y: 3, z: 0.5 } })
    const { world, baritone } = env({ player })
    world.set(0, 2, 0, 'stone')
    world.set(1, -1, 0, 'stone')
    const fall = new MovementFall(baritone, new BetterBlockPos(0, 3, 0), new BetterBlockPos(1, 0, 0))
    expect(fall.safeToCancel()).toBe(true)
  })
})

describe('MovementDiagonal', () => {
  it('costs a flat sprinting diagonal with sprint multiplier * sqrt(2)', () => {
    const { world, context } = env()
    world.fill(0, -1, -1, 1, -1, 0, 'stone')
    const res = new MutableMoveResult()
    MovementDiagonal.cost(context, 0, 0, 0, 1, -1, res)
    expect(res.x).toBe(1)
    expect(res.y).toBe(0)
    expect(res.z).toBe(-1)
    expect(res.cost).toBeCloseTo(WALK_ONE_BLOCK_COST * SPRINT_MULTIPLIER * Math.SQRT2, 10)
  })

  it('edges around one blocked corner with (sqrt(2)-0.001) multiplier, and rejects two blocked corners or lava', () => {
    const { world, context } = env()
    world.fill(0, -1, -1, 1, -1, 0, 'stone')
    world.set(0, 0, -1, 'stone') // pb0 blocked
    const res = new MutableMoveResult()
    MovementDiagonal.cost(context, 0, 0, 0, 1, -1, res)
    expect(res.cost).toBeCloseTo(WALK_ONE_BLOCK_COST * (Math.SQRT2 - 0.001) * Math.SQRT2, 10)

    const { world: w2, context: c2 } = env()
    w2.fill(0, -1, -1, 1, -1, 0, 'stone')
    w2.set(0, 0, -1, 'stone')
    w2.set(1, 0, 0, 'stone') // both sides blocked
    const res2 = new MutableMoveResult()
    MovementDiagonal.cost(c2, 0, 0, 0, 1, -1, res2)
    expect(res2.cost).toBe(COST_INF)

    const { world: w3, context: c3 } = env()
    w3.fill(0, -1, -1, 1, -1, 0, 'stone')
    w3.set(0, 0, -1, 'lava')
    const res3 = new MutableMoveResult()
    MovementDiagonal.cost(c3, 0, 0, 0, 1, -1, res3)
    expect(res3.cost).toBe(COST_INF)
  })

  it('rejects a diagonal when a door in a corner column blocks the hinge side', () => {
    const { world, context } = env()
    world.fill(0, -1, -1, 1, -1, 0, 'stone')
    // oak door at src facing west with right hinge has its diagonal neighbor at (1, 0, -1) (dest)
    world.set(0, 0, 0, BlockState.fromName('oak_door', { facing: 'west', hinge: 'right', open: false }))
    const res = new MutableMoveResult()
    MovementDiagonal.cost(context, 0, 0, 0, 1, -1, res)
    expect(res.cost).toBe(COST_INF)
  })

  it('requires allowDiagonalAscend / allowDiagonalDescend for those moves and costs them', () => {
    const settings = new Settings()
    const eA = env({ settings })
    eA.world.fill(0, -1, -1, 1, -1, 0, 'stone')
    eA.world.set(1, 0, -1, 'stone') // destInto blocked -> ascend
    const upward = new MutableMoveResult()
    MovementDiagonal.cost(eA.context, 0, 0, 0, 1, -1, upward)
    expect(upward.cost).toBe(COST_INF)
    const settingsAscend = new Settings()
    settingsAscend.allowDiagonalAscend.value = true
    const eA2 = env({ settings: settingsAscend })
    eA2.world.fill(0, -1, -1, 1, -1, 0, 'stone')
    eA2.world.set(1, 0, -1, 'stone')
    const upward2 = new MutableMoveResult()
    MovementDiagonal.cost(eA2.context, 0, 0, 0, 1, -1, upward2)
    expect(upward2.y).toBe(1)
    expect(upward2.cost).toBeCloseTo(WALK_ONE_BLOCK_COST * Math.SQRT2 + JUMP_ONE_BLOCK_COST + 2, 10)

    const eD = env({ settings: new Settings() })
    eD.world.set(0, -1, 0, 'stone')
    eD.world.set(1, -2, -1, 'stone') // canWalkOn below dest -> descend allowed only with setting
    const down1 = new MutableMoveResult()
    MovementDiagonal.cost(eD.context, 0, 0, 0, 1, -1, down1)
    expect(down1.cost).toBe(COST_INF)
    const s2 = new Settings()
    s2.allowDiagonalDescend.value = true
    const e2 = env({ settings: s2 })
    e2.world.set(0, -1, 0, 'stone')
    e2.world.set(1, -2, -1, 'stone')
    const down2 = new MutableMoveResult()
    MovementDiagonal.cost(e2.context, 0, 0, 0, 1, -1, down2)
    expect(down2.y).toBe(-1)
    expect(down2.cost).toBeCloseTo(
      WALK_ONE_BLOCK_COST * SPRINT_MULTIPLIER * Math.SQRT2 +
        Math.max(FALL_N_BLOCKS_COST[1]!, CENTER_AFTER_FALL_COST),
      10
    )
  })

  it('updateState returns SUCCESS at dest and UNREACHABLE outside valid positions', () => {
    const player = new TestPlayer({ pos: { x: 1.5, y: 0, z: -0.5 } })
    const { world, baritone } = env({ player })
    world.fill(0, -1, -1, 1, -1, 0, 'stone')
    const movement = new MovementDiagonal(baritone, new BetterBlockPos(0, 0, 0), Direction.NORTH, Direction.EAST, 0)
    expect(movement.update()).toBe(MovementStatus.SUCCESS)

    const p2 = new TestPlayer({ pos: { x: 5.5, y: 0, z: 5.5 } })
    const e2 = env({ player: p2 })
    e2.world.fill(0, -1, -1, 1, -1, 0, 'stone')
    const m2 = new MovementDiagonal(e2.baritone, new BetterBlockPos(0, 0, 0), Direction.NORTH, Direction.EAST, 0)
    expect(m2.update()).toBe(MovementStatus.UNREACHABLE)
  })
})

describe('MovementDownward', () => {
  it('costs falling one block, adds mining duration and handles ladders', () => {
    const { world, context } = env()
    world.fill(0, -2, 0, 1, -2, 1, 'stone')
    expect(MovementDownward.cost(context, 0, 0, 0)).toBeCloseTo(FALL_N_BLOCKS_COST[1]!, 10)
    world.set(0, -1, 0, 'stone')
    expect(MovementDownward.cost(context, 0, 0, 0)).toBeCloseTo(FALL_N_BLOCKS_COST[1]! + STONE_MINING, 8)
    world.set(0, -1, 0, 'ladder')
    expect(MovementDownward.cost(context, 0, 0, 0)).toBeCloseTo(LADDER_DOWN_ONE_COST, 10)
  })

  it('returns COST_INF when downward is disabled or there is no floor', () => {
    const settings = new Settings()
    settings.allowDownward.value = false
    const { world, context } = env({ settings })
    world.fill(0, -2, 0, 1, -2, 1, 'stone')
    expect(MovementDownward.cost(context, 0, 0, 0)).toBe(COST_INF)
    const { world: w2, context: c2 } = env()
    expect(MovementDownward.cost(c2, 0, 0, 0)).toBe(COST_INF)
  })

  it('updateState returns SUCCESS at dest', () => {
    const player = new TestPlayer({ pos: { x: 0.5, y: 0, z: 0.5 } })
    const { world, baritone } = env({ player })
    world.set(0, 0, 0, 'air')
    world.set(0, -2, 0, 'stone')
    const movement = new MovementDownward(baritone, new BetterBlockPos(0, 1, 0), new BetterBlockPos(0, 0, 0))
    expect(movement.update()).toBe(MovementStatus.SUCCESS)
  })
})

describe('MovementParkour', () => {
  function parkourEnv (opts: { canSprint?: boolean; allowParkourPlace?: boolean } = {}) {
    const settings = new Settings()
    settings.allowParkour.value = true
    settings.allowParkourPlace.value = opts.allowParkourPlace ?? false
    const e = env({
      settings,
      player: new TestPlayer({ food: opts.canSprint === false ? 0 : 20 })
    })
    e.world.set(0, -1, 0, 'stone')
    return e
  }

  it('costs 1, 2 and 3 block gaps (dist 2, 3, 4)', () => {
    let e = parkourEnv()
    e.world.set(2, -1, 0, 'stone')
    const r2 = new MutableMoveResult()
    MovementParkour.cost(e.context, 0, 0, 0, Direction.EAST, r2)
    expect([r2.x, r2.y, r2.z]).toEqual([2, 0, 0])
    expect(r2.cost).toBeCloseTo(WALK_ONE_BLOCK_COST * 2 + 2, 10)

    e = parkourEnv()
    e.world.set(3, -1, 0, 'stone')
    const r3 = new MutableMoveResult()
    MovementParkour.cost(e.context, 0, 0, 0, Direction.EAST, r3)
    expect([r3.x, r3.y, r3.z]).toEqual([3, 0, 0])
    expect(r3.cost).toBeCloseTo(WALK_ONE_BLOCK_COST * 3 + 2, 10)

    e = parkourEnv()
    e.world.set(4, -1, 0, 'stone')
    const r4 = new MutableMoveResult()
    MovementParkour.cost(e.context, 0, 0, 0, Direction.EAST, r4)
    expect([r4.x, r4.y, r4.z]).toEqual([4, 0, 0])
    expect(r4.cost).toBeCloseTo(SPRINT_ONE_BLOCK_COST * 4 + 2, 10)
  })

  it('maxJump is 3 without sprinting and 2 on soul sand, and allowParkour=false returns COST_INF', () => {
    let e = parkourEnv({ canSprint: false })
    e.world.set(4, -1, 0, 'stone')
    const noSprint = new MutableMoveResult()
    MovementParkour.cost(e.context, 0, 0, 0, Direction.EAST, noSprint)
    expect(noSprint.cost).toBe(COST_INF)
    e.world.set(3, -1, 0, 'stone')
    const noSprint3 = new MutableMoveResult()
    MovementParkour.cost(e.context, 0, 0, 0, Direction.EAST, noSprint3)
    expect(noSprint3.cost).toBeCloseTo(WALK_ONE_BLOCK_COST * 3 + 2, 10)

    const e2 = parkourEnv()
    e2.world.set(0, -1, 0, 'soul_sand')
    e2.world.set(3, -1, 0, 'stone')
    const soul = new MutableMoveResult()
    MovementParkour.cost(e2.context, 0, 0, 0, Direction.EAST, soul)
    expect(soul.cost).toBe(COST_INF)

    const settings = new Settings()
    settings.allowParkour.value = false
    const e3 = env({ settings })
    e3.world.set(2, -1, 0, 'stone')
    const off = new MutableMoveResult()
    MovementParkour.cost(e3.context, 0, 0, 0, Direction.EAST, off)
    expect(off.cost).toBe(COST_INF)
  })

  it('rejects parkour when the overshoot block is unsafe or the adjacent block is walkable', () => {
    let e = parkourEnv()
    e.world.set(2, -1, 0, 'stone')
    e.world.set(3, 0, 0, 'cactus') // overshoot into cactus
    const r = new MutableMoveResult()
    MovementParkour.cost(e.context, 0, 0, 0, Direction.EAST, r)
    expect(r.cost).toBe(COST_INF)

    e = parkourEnv()
    e.world.set(1, -1, 0, 'stone') // adjacent is walkable -> traverse
    e.world.set(2, -1, 0, 'stone')
    const r2 = new MutableMoveResult()
    MovementParkour.cost(e.context, 0, 0, 0, Direction.EAST, r2)
    expect(r2.cost).toBe(COST_INF)
  })

  it('apply0 returns MovementParkour for the landing described by the result', () => {
    const e = parkourEnv()
    e.world.set(3, -1, 0, 'stone')
    const movement = MovementParkour.cost(e.context, new BetterBlockPos(0, 0, 0), Direction.EAST)
    expect(movement).toBeInstanceOf(MovementParkour)
    expect(movement.getDest().equals(new BetterBlockPos(3, 0, 0))).toBe(true)
    expect(movement.calculateCost(e.context)).toBeCloseTo(WALK_ONE_BLOCK_COST * 3 + 2, 10)
    expect(movement.safeToCancel()).toBe(true)
  })

  it('prices a parkour place jump when allowParkourPlace and a throwaway block are available', () => {
    const settings = new Settings()
    settings.allowParkour.value = true
    settings.allowParkourPlace.value = true
    const e = env({ settings, player: new TestPlayer({ items: [item('dirt')] }) })
    e.world.set(0, -1, 0, 'stone')
    e.world.set(4, -2, 0, 'stone') // face beneath the planned landing block (4, -1, 0)
    const res = new MutableMoveResult()
    MovementParkour.cost(e.context, 0, 0, 0, Direction.EAST, res)
    expect([res.x, res.y, res.z]).toEqual([4, 0, 0])
    expect(res.cost).toBeCloseTo(
      SPRINT_ONE_BLOCK_COST * 4 + settings.blockPlacementPenalty.value + 2,
      10
    )
    const movement = MovementParkour.cost(e.context, new BetterBlockPos(0, 0, 0), Direction.EAST)
    expect(movement.getDest().equals(new BetterBlockPos(4, 0, 0))).toBe(true)
    expect(movement.calculateCost(e.context)).toBeCloseTo(res.cost, 10)

    const noPlaceSettings = new Settings()
    noPlaceSettings.allowParkour.value = true
    const eNoPlace = env({ settings: noPlaceSettings, player: new TestPlayer({ items: [item('dirt')] }) })
    eNoPlace.world.set(0, -1, 0, 'stone')
    eNoPlace.world.set(4, -2, 0, 'stone')
    const resNo = new MutableMoveResult()
    MovementParkour.cost(eNoPlace.context, 0, 0, 0, Direction.EAST, resNo)
    expect(resNo.cost).toBe(COST_INF)
  })

  it('updateState marks UNREACHABLE when the player has fallen below src', () => {
    const player = new TestPlayer({ pos: { x: 0.5, y: -1, z: 0.5 } })
    const e = env({ player })
    e.settings.allowParkour.value = true
    e.world.set(3, -1, 0, 'stone')
    const movement = MovementParkour.cost(e.context, new BetterBlockPos(0, 0, 0), Direction.EAST)
    expect(movement.update()).toBe(MovementStatus.UNREACHABLE)
  })
})

describe('MovementPillar', () => {
  it('costs a pillar jump with placement cost and jump penalty', () => {
    const player = new TestPlayer({ items: [item('dirt')] })
    const { world, context, settings } = env({ player })
    world.set(0, -1, 0, 'stone')
    const expected = JUMP_ONE_BLOCK_COST + settings.blockPlacementPenalty.value + 2
    expect(MovementPillar.cost(context, 0, 0, 0)).toBeCloseTo(expected, 10)
  })

  it('returns COST_INF without throwaway, from bottom slabs, or with a fence gate above', () => {
    const e0 = env({ player: new TestPlayer({ items: [] }) })
    e0.world.set(0, -1, 0, 'stone')
    expect(MovementPillar.cost(e0.context, 0, 0, 0)).toBe(COST_INF)

    const e1 = env()
    e1.world.set(0, -1, 0, 'oak_slab', { type: 'bottom' })
    expect(MovementPillar.cost(e1.context, 0, 0, 0)).toBe(COST_INF)

    const e2 = env({ player: new TestPlayer({ items: [item('dirt')] }) })
    e2.world.set(0, -1, 0, 'stone')
    e2.world.set(0, 2, 0, 'oak_fence_gate')
    expect(MovementPillar.cost(e2.context, 0, 0, 0)).toBe(COST_INF)
  })

  it('costs ladder pillar without placement and water column pillar at ladder cost', () => {
    const { world, context } = env()
    world.set(0, -1, 0, 'stone')
    world.set(0, 0, 0, 'ladder')
    expect(MovementPillar.cost(context, 0, 0, 0)).toBeCloseTo(LADDER_UP_ONE_COST, 10)

    const e2 = env()
    e2.world.set(0, -1, 0, 'stone')
    e2.world.set(0, 0, 0, 'water')
    e2.world.set(0, 1, 0, 'water')
    e2.world.set(0, 2, 0, 'water')
    expect(MovementPillar.cost(e2.context, 0, 0, 0)).toBeCloseTo(LADDER_UP_ONE_COST, 10)
  })

  it('adds mining duration when the block above the head must be broken', () => {
    const player = new TestPlayer({ items: [item('dirt')] })
    const { world, context, settings } = env({ player })
    world.set(0, -1, 0, 'stone')
    world.set(0, 2, 0, 'stone')
    const expected = JUMP_ONE_BLOCK_COST + settings.blockPlacementPenalty.value + 2 + STONE_MINING
    expect(MovementPillar.cost(context, 0, 0, 0)).toBeCloseTo(expected, 8)
  })

  it('selectThrowawayForLocation swaps a main-inventory block into hotbar slot 7 when allowInventory is on', () => {
    const settings = new Settings()
    settings.allowInventory.value = true
    const items = Array.from({ length: 36 }, () => EMPTY_ITEM)
    items[20] = item('dirt')
    const player = new TestPlayer({ pos: { x: 0.5, y: 0, z: 0.5 }, items })
    const world = new TestWorld()
    world.set(0, -1, 0, 'stone')
    const e = env({ settings, player, world })
    getInventoryBehavior(e.baritone).ticksSinceLastInventoryMove = 1

    const movement = new MovementPillar(e.baritone, new BetterBlockPos(0, 0, 0), new BetterBlockPos(0, 1, 0))
    const state = new MovementState().setStatus(MovementStatus.RUNNING)
    expect(movement.updateState(state).getStatus()).toBe(MovementStatus.RUNNING)
    expect(player.getInventory().selected).toBe(7)
    expect(e.ctx._controller.windowClickCalls).toEqual([
      { windowId: 0, slotId: 20, mouseButton: 7, clickType: 'SWAP' }
    ])
  })

  it('returns UNREACHABLE when the only throwaway is in main inventory and allowInventory is off', () => {
    const items = Array.from({ length: 36 }, () => EMPTY_ITEM)
    items[20] = item('dirt')
    const player = new TestPlayer({ pos: { x: 0.5, y: 0, z: 0.5 }, items })
    const world = new TestWorld()
    world.set(0, -1, 0, 'stone')
    const e = env({ player, world })

    const movement = new MovementPillar(e.baritone, new BetterBlockPos(0, 0, 0), new BetterBlockPos(0, 1, 0))
    const state = new MovementState().setStatus(MovementStatus.RUNNING)
    expect(movement.updateState(state).getStatus()).toBe(MovementStatus.UNREACHABLE)
    expect(e.ctx._controller.windowClickCalls).toEqual([])
  })
})
