// Ported from Baritone (LGPL-3.0): src/test/java/baritone/pathing/path/SprintJumpTest.java

import { describe, expect, it } from 'vitest'
import { SprintJump } from '../../../src/pathing/path/SprintJump'
import { IPath } from '../../../src/api/pathing/calc/IPath'
import { BetterBlockPos } from '../../../src/api/utils/BetterBlockPos'
import type { Goal } from '../../../src/api/pathing/goals/Goal'
import { GoalBlock } from '../../../src/api/pathing/goals/GoalBlock'
import type { IMovement } from '../../../src/api/pathing/movement/IMovement'
import { MovementTraverse } from '../../../src/pathing/movement/movements/MovementTraverse'
import { BlockStateInterface } from '../../../src/utils/BlockStateInterface'
import { TestContext, TestPlayer, TestWorld, fakeWorldData, makeTestBaritone } from '../movement/helpers'

// steady state ground sprint: v = (v + 0.13 * 0.98) * 0.546
const ACCEL = 0.13 * 0.98
const SPRINT = ACCEL * SprintJump.GROUND_FRICTION / (1 - SprintJump.GROUND_FRICTION)

function plan (...floors: number[]): number | null {
  return new SprintJump(floors, 1, ACCEL).plan(0, SPRINT)
}

describe('SprintJump', () => {
  it('fullSendOnFlatGround', () => {
    const jump = new SprintJump([0, 0, 0, 0, 0, 0], 1, ACCEL)
    expect(jump.safe(jump.jump(0, SPRINT, NaN))).toBe(true)
    expect(plan(0, 0, 0, 0, 0, 0)).toBeNaN()
    expect(plan(0, 0, 0)).toBeNull() // lands past the runway
    expect(new SprintJump([0, 0, 0, 0, 0], Math.sqrt(2), ACCEL).plan(0, SPRINT)).not.toBeNull()
  })

  it('stepsAndHills', () => {
    expect(plan(0, 0, 1, 1, 1, 1)).toBeNaN()
    expect(plan(0, 0, 1, 2, 2, 2)).toBeNull() // two steps in a row is a wall
    expect(plan(0, -2, -2, -2, -2, -2, -2)).toBeNull() // 1.25 up then 2 down is past the 3 block safe fall
  })

  it('brakesOntoTheFirstStepOfAHill', () => {
    const jump = new SprintJump([0, 0, -1, -1, -2, -2, -2, -2], 1, ACCEL)
    const target = jump.plan(0, SPRINT)
    expect(target).not.toBeNull()
    expect(Number.isNaN(target)).toBe(false)
    expect(jump.jump(0, SPRINT, target!)!.y()).toBeCloseTo(-1, 9)
  })

  it('setsUpTheNextHopToPopAStep', () => {
    // full send clips the step face and landing right in front of it leaves nothing to pop it with, so brake onto
    // cell 2 and come down still moving, from where the next hop clears the step
    const jump = new SprintJump([0, 0, 0, 0, 1, 1, 1, 1, 1, 1], 1, ACCEL)
    expect(jump.jump(0, SPRINT, NaN)).toBeNull()
    expect(jump.plan(0, SPRINT)).toBeCloseTo(2, 9)
    const landing: SprintJump.Landing = jump.jump(0, SPRINT, 2)!
    const next = new SprintJump([0, 0, 1, 1, 1, 1, 1, 1], 1, ACCEL)
    expect(next.safe(next.jump(landing.s() - 2, landing.v(), NaN))).toBe(true)
  })

  it('plans a jump along a flat straight path and rejects unsafe conditions', () => {
    const world = new TestWorld()
    world.fill(0, -1, 0, 5, -1, 0, 'stone')
    const player = new TestPlayer({
      pos: { x: 0.5, y: 0, z: 0.5 },
      delta: { x: SPRINT, y: 0, z: 0 },
      attributes: {
        'minecraft:jump_strength': 0.42,
        'minecraft:gravity': 0.08,
        'minecraft:safe_fall_distance': 3
      }
    })
    player.setSprinting(true)
    const ctx = new TestContext({ world, player, worldData: fakeWorldData() })
    const baritone = makeTestBaritone(ctx)
    const movements: IMovement[] = []
    const positions: BetterBlockPos[] = [new BetterBlockPos(0, 0, 0)]
    for (let x = 0; x < 5; x++) {
      const from = new BetterBlockPos(x, 0, 0)
      const to = new BetterBlockPos(x + 1, 0, 0)
      const movement = new MovementTraverse(baritone, from, to)
      const bsi = new BlockStateInterface(world, ctx.worldData(), { worldBorder: world.getWorldBorder() })
      movement.toBreak(bsi)
      movement.toPlace(bsi)
      movements.push(movement)
      positions.push(to)
    }
    const path = new (class extends IPath {
      movements (): IMovement[] { return movements }
      positions (): BetterBlockPos[] { return positions }
      getGoal (): Goal { return new GoalBlock(0, 0, 0) }
      getNumNodesConsidered (): number { return 1 }
    })()
    const jump = SprintJump.plan(ctx, path, 0)
    expect(jump).not.toBeNull()
    expect(jump!.floors).toEqual([0, 0, 0, 0, 0, 0])

    player.setSprinting(false)
    expect(SprintJump.plan(ctx, path, 0)).toBeNull()
  })
})
