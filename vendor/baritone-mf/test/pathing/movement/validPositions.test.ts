import { describe, expect, it } from 'vitest'
import { Settings } from '../../../src/api/Settings'
import { MovementStatus } from '../../../src/api/pathing/movement/MovementStatus'
import { BetterBlockPos } from '../../../src/api/utils/BetterBlockPos'
import { Direction } from '../../../src/api/utils/Direction'
import { CalculationContext } from '../../../src/pathing/movement/CalculationContext'
import type { Movement } from '../../../src/pathing/movement/Movement'
import { MovementDownward } from '../../../src/pathing/movement/movements/MovementDownward'
import { MovementPillar } from '../../../src/pathing/movement/movements/MovementPillar'
import { MovementTraverse } from '../../../src/pathing/movement/movements/MovementTraverse'
import { MovementAscend } from '../../../src/pathing/movement/movements/MovementAscend'
import { MovementDescend } from '../../../src/pathing/movement/movements/MovementDescend'
import { MovementDiagonal } from '../../../src/pathing/movement/movements/MovementDiagonal'
import { MovementFall } from '../../../src/pathing/movement/movements/MovementFall'
import { MovementParkour } from '../../../src/pathing/movement/movements/MovementParkour'
import { TestContext, TestPlayer, TestWorld, fakeWorldData, makeTestBaritone, item } from './helpers'

function env (opts: { settings?: Settings; player?: TestPlayer; world?: TestWorld } = {}) {
  const world = opts.world ?? new TestWorld()
  const player = opts.player ?? new TestPlayer()
  const settings = opts.settings ?? new Settings()
  const ctx = new TestContext({ world, player, settings, worldData: fakeWorldData() })
  const baritone = makeTestBaritone(ctx)
  const context = new CalculationContext(baritone)
  return { world, player, settings, ctx, baritone, context }
}

function expectFreshMembership (movement: Movement, expected: BetterBlockPos[]): void {
  const valid = movement.getValidPositions()
  for (const pos of expected) {
    expect(
      valid.has(new BetterBlockPos(pos.x, pos.y, pos.z)),
      `${movement.constructor.name} should contain (${pos.x},${pos.y},${pos.z})`
    ).toBe(true)
  }
  expect(valid.has(new BetterBlockPos(100, 100, 100))).toBe(false)
}

describe('Movement.getValidPositions value-equality membership', () => {
  it('matches fresh BetterBlockPos instances for all 8 movement types', () => {
    const { baritone, context } = env()
    const src = new BetterBlockPos(0, 0, 0)

    const downward = new MovementDownward(baritone, src, new BetterBlockPos(0, -1, 0))
    expectFreshMembership(downward, [new BetterBlockPos(0, 0, 0), new BetterBlockPos(0, -1, 0)])

    const pillar = new MovementPillar(baritone, src, new BetterBlockPos(0, 1, 0))
    expectFreshMembership(pillar, [new BetterBlockPos(0, 0, 0), new BetterBlockPos(0, 1, 0)])

    const traverse = new MovementTraverse(baritone, src, new BetterBlockPos(1, 0, 0))
    expectFreshMembership(traverse, [new BetterBlockPos(0, 0, 0), new BetterBlockPos(1, 0, 0)])

    const ascend = new MovementAscend(baritone, src, new BetterBlockPos(1, 1, 0))
    expectFreshMembership(ascend, [
      new BetterBlockPos(0, 0, 0), new BetterBlockPos(0, 1, 0),
      new BetterBlockPos(1, 1, 0), new BetterBlockPos(-1, 0, 0), new BetterBlockPos(-1, 1, 0)
    ])

    const descend = new MovementDescend(baritone, new BetterBlockPos(0, 1, 0), new BetterBlockPos(1, 0, 0))
    expectFreshMembership(descend, [
      new BetterBlockPos(0, 1, 0), new BetterBlockPos(1, 1, 0), new BetterBlockPos(1, 0, 0)
    ])

    const diagonal = new MovementDiagonal(baritone, src, Direction.NORTH, Direction.EAST, 0)
    expectFreshMembership(diagonal, [
      new BetterBlockPos(0, 0, 0), new BetterBlockPos(1, 0, -1),
      new BetterBlockPos(0, 0, -1), new BetterBlockPos(1, 0, 0)
    ])

    const fall = new MovementFall(baritone, new BetterBlockPos(0, 3, 0), new BetterBlockPos(1, 0, 0))
    expectFreshMembership(fall, [
      new BetterBlockPos(0, 3, 0), new BetterBlockPos(1, 3, 0), new BetterBlockPos(1, 2, 0),
      new BetterBlockPos(1, 1, 0), new BetterBlockPos(1, 0, 0)
    ])

    const parkourSettings = new Settings()
    parkourSettings.allowParkour.value = true
    const parkourEnv = env({ settings: parkourSettings })
    parkourEnv.world.set(0, -1, 0, 'stone')
    parkourEnv.world.set(3, -1, 0, 'stone')
    const parkour = MovementParkour.cost(parkourEnv.context, src, Direction.EAST)
    const expectedParkour: BetterBlockPos[] = []
    for (let i = 0; i <= 3; i++) {
      expectedParkour.push(new BetterBlockPos(i, 0, 0), new BetterBlockPos(i, 1, 0))
    }
    expectFreshMembership(parkour, expectedParkour)
    void context
  })

  it('MovementDownward.updateState at src is RUNNING, not UNREACHABLE', () => {
    const player = new TestPlayer({ pos: { x: 0.5, y: 0, z: 0.5 } })
    const e = env({ player })
    e.world.set(0, -2, 0, 'stone')
    e.world.set(0, -1, 0, 'air')
    e.world.set(0, 0, 0, 'air')
    const movement = new MovementDownward(e.baritone, new BetterBlockPos(0, 0, 0), new BetterBlockPos(0, -1, 0))
    const status = movement.update()
    expect(status).not.toBe(MovementStatus.UNREACHABLE)
    expect(status).toBe(MovementStatus.RUNNING)
  })

  it('MovementPillar.updateState at src is RUNNING and at dest with src placed is SUCCESS', () => {
    const player = new TestPlayer({ pos: { x: 0.5, y: 0, z: 0.5 }, items: [item('dirt')] })
    const e = env({ player })
    e.world.set(0, -1, 0, 'stone')
    const movement = new MovementPillar(e.baritone, new BetterBlockPos(0, 0, 0), new BetterBlockPos(0, 1, 0))
    expect(movement.update()).toBe(MovementStatus.RUNNING)
    expect(movement.getValidPositions().has(new BetterBlockPos(0, 1, 0))).toBe(true)

    const placedPlayer = new TestPlayer({ pos: { x: 0.5, y: 1, z: 0.5 }, items: [item('dirt')] })
    const e2 = env({ player: placedPlayer })
    e2.world.set(0, 0, 0, 'stone')
    const placed = new MovementPillar(e2.baritone, new BetterBlockPos(0, 0, 0), new BetterBlockPos(0, 1, 0))
    expect(placed.update()).toBe(MovementStatus.SUCCESS)
  })
})
