import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import { Settings } from '../../../src/api/Settings'
import { BetterBlockPos } from '../../../src/api/utils/BetterBlockPos'
import { BlockPos } from '../../../src/api/utils/BlockPos'
import { Direction } from '../../../src/api/utils/Direction'
import { Input } from '../../../src/api/utils/input/Input'
import { BlockHitResult } from '../../../src/api/utils/HitResult'
import {
  COST_INF,
  FALL_N_BLOCKS_COST,
  WALK_OFF_BLOCK_COST
} from '../../../src/api/pathing/movement/ActionCosts'
import { CalculationContext } from '../../../src/pathing/movement/CalculationContext'
import { MovementStatus } from '../../../src/api/pathing/movement/MovementStatus'
import { MutableMoveResult } from '../../../src/utils/pathing/MutableMoveResult'
import { MovementDescend } from '../../../src/pathing/movement/movements/MovementDescend'
import { MovementFall } from '../../../src/pathing/movement/movements/MovementFall'
import { MovementTraverse } from '../../../src/pathing/movement/movements/MovementTraverse'
import { TestContext, TestPlayer, TestWorld, fakeWorldData, makeTestBaritone, item } from './helpers'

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

describe('water fall height limit', () => {
  function waterFallWorld (waterY: number): TestWorld {
    const w = new TestWorld()
    w.set(0, 4, 0, 'stone') // platform under src feet y=5
    w.set(1, waterY, 0, 'water')
    w.set(1, waterY - 1, 0, 'stone') // floor under the water column
    return w
  }

  it('allows falling into still water when the drop to the water surface is at most maxFallHeightNoWater', () => {
    // source feet y=5, water block at y=1 -> water surface at y=2 -> 3-block drop
    const e = env({ world: waterFallWorld(1) })
    const res = new MutableMoveResult()
    MovementDescend.cost(e.context, 0, 5, 0, 1, 0, res)
    expect(res.x).toBe(1)
    expect(res.y).toBe(1)
    expect(res.z).toBe(0)
    expect(res.cost).toBeCloseTo(WALK_OFF_BLOCK_COST + FALL_N_BLOCKS_COST[4]!, 10)

    const fall = new MovementFall(e.baritone, new BetterBlockPos(0, 5, 0), new BetterBlockPos(1, 1, 0))
    expect(fall.calculateCost(e.context)).toBeCloseTo(WALK_OFF_BLOCK_COST + FALL_N_BLOCKS_COST[4]!, 10)
  })

  it('rejects falling into still water when the drop to the water surface exceeds maxFallHeightNoWater', () => {
    // source feet y=5, water block at y=0 -> water surface at y=1 -> 4-block drop
    const e = env({ world: waterFallWorld(0) })
    const res = new MutableMoveResult()
    MovementDescend.cost(e.context, 0, 5, 0, 1, 0, res)
    expect(res.cost).toBe(COST_INF)

    const fall = new MovementFall(e.baritone, new BetterBlockPos(0, 5, 0), new BetterBlockPos(1, 0, 0))
    expect(fall.calculateCost(e.context)).toBe(COST_INF)
  })

  it('honors a raised maxFallHeightNoWater for water landings using the same bound', () => {
    const settings = new Settings()
    settings.maxFallHeightNoWater.value = 4
    const e = env({ world: waterFallWorld(0), settings })
    const res = new MutableMoveResult()
    MovementDescend.cost(e.context, 0, 5, 0, 1, 0, res)
    expect(res.y).toBe(0)
    expect(res.cost).toBeCloseTo(WALK_OFF_BLOCK_COST + FALL_N_BLOCKS_COST[5]!, 10)
  })

  it('does not allow an arbitrarily deep water drop by default', () => {
    const w = new TestWorld()
    w.set(0, 20, 0, 'stone')
    w.set(1, 0, 0, 'water')
    w.set(1, -1, 0, 'stone')
    const e = env({ world: w })
    const res = new MutableMoveResult()
    MovementDescend.cost(e.context, 0, 21, 0, 1, 0, res)
    expect(res.cost).toBe(COST_INF)
  })
})

describe('allowWaterBucketFall setting', () => {
  it('disables water bucket fall cost when allowWaterBucketFall is false', () => {
    const player = new TestPlayer({ items: [item('dirt'), item('water_bucket')] })
    const w = new TestWorld()
    w.set(0, 3, 0, 'stone')
    w.set(1, -1, 0, 'stone')
    const settings = new Settings()
    settings.allowWaterBucketFall.value = false
    const e = env({ world: w, player, settings })
    const fall = new MovementFall(e.baritone, new BetterBlockPos(0, 4, 0), new BetterBlockPos(1, 0, 0))
    expect(fall.calculateCost(e.context)).toBe(COST_INF)
  })

  it('never selects a water bucket or right-clicks to place water when allowWaterBucketFall is false', () => {
    const player = new TestPlayer({
      pos: { x: 1.5, y: 2.5, z: 0.5 },
      onGround: false,
      items: [item('dirt'), item('water_bucket')]
    })
    const settings = new Settings()
    settings.allowWaterBucketFall.value = false
    const e = env({ player, settings })
    e.world.set(0, 3, 0, 'stone')
    e.world.set(1, -1, 0, 'stone')
    e.ctx.objectLook = new BlockHitResult(new Vec3(1, 0, 0), Direction.UP, new BlockPos(1, -1, 0), false)
    const fall = new MovementFall(e.baritone, new BetterBlockPos(0, 4, 0), new BetterBlockPos(1, 0, 0))
    expect(fall.update()).toBe(MovementStatus.UNREACHABLE)
    expect(player.getInventory().selected).toBe(0)
    const hooks = e.baritone as unknown as { _inputs: Map<Input, boolean> }
    expect(hooks._inputs.get(Input.CLICK_RIGHT)).not.toBe(true)
  })
})

describe('waterPathCost setting', () => {
  it('defaults to 0 and keeps upstream water movement costs', () => {
    const settings = new Settings()
    expect(settings.waterPathCost.value).toBe(0)
    expect(settings.waterPathCost.getType()).toBe('Double')

    const e = env({ settings })
    e.world.set(0, -1, 0, 'stone')
    e.world.set(1, -1, 0, 'stone')
    e.world.set(1, 0, 0, 'water')
    e.world.set(1, 1, 0, 'air')
    const defaultCost = MovementTraverse.cost(e.context, 0, 0, 0, 1, 0)

    const penalizedSettings = new Settings()
    penalizedSettings.waterPathCost.value = 1000
    const e2 = env({ settings: penalizedSettings })
    e2.world.set(0, -1, 0, 'stone')
    e2.world.set(1, -1, 0, 'stone')
    e2.world.set(1, 0, 0, 'water')
    e2.world.set(1, 1, 0, 'air')
    const penalizedCost = MovementTraverse.cost(e2.context, 0, 0, 0, 1, 0)
    expect(penalizedCost).toBeCloseTo(defaultCost + 1000, 8)
  })

  it('adds the penalty for leaving water as well as entering or staying in it', () => {
    const settings = new Settings()
    settings.waterPathCost.value = 500
    const e = env({ settings })
    e.world.set(0, -1, 0, 'stone')
    e.world.set(0, 0, 0, 'water')
    e.world.set(0, 1, 0, 'air')
    e.world.set(1, -1, 0, 'stone')
    // source is water, destination is dry: leaving water still pays the penalty
    const cost = MovementTraverse.cost(e.context, 0, 0, 0, 1, 0)
    const base = env()
    base.world.set(0, -1, 0, 'stone')
    base.world.set(1, -1, 0, 'stone')
    const dryCost = MovementTraverse.cost(base.context, 0, 0, 0, 1, 0)
    expect(cost).toBeCloseTo(dryCost + 500, 8)
  })

  it('represents waterPathCost in CalculationContext and settings snapshots', () => {
    const settings = new Settings()
    settings.waterPathCost.value = 12345
    const e = env({ settings })
    expect(e.context.waterPathCost).toBe(12345)
  })
})
