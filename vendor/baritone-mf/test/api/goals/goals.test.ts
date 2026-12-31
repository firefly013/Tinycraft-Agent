import { afterEach, describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import { BlockPos } from '../../../src/api/utils/BlockPos'
import { Direction } from '../../../src/api/utils/Direction'
import { Settings } from '../../../src/api/Settings'
import {
  Goal,
  GoalAxis,
  GoalBlock,
  GoalComposite,
  GoalGetToBlock,
  GoalInverted,
  GoalNear,
  GoalRunAway,
  GoalStrictDirection,
  GoalTwoBlocks,
  GoalXZ,
  GoalYLevel,
  getGoalSettings,
  setGoalSettings
} from '../../../src/api/pathing/goals'

const defaultSettings = getGoalSettings()

afterEach(() => {
  setGoalSettings(defaultSettings)
})

const SQRT_2 = Math.sqrt(2)
const JUMP_ONE_BLOCK_COST = 3.1633972480987396
const FALL_2_BLOCKS_COST = 7.788078404071102
const COST_HEURISTIC = 3.563

describe('GoalBlock', () => {
  it('checks exact position and computes the heuristic', () => {
    const goal = new GoalBlock(10, 64, -5)
    expect(goal.x).toBe(10)
    expect(goal.y).toBe(64)
    expect(goal.z).toBe(-5)
    expect(goal.isInGoal(10, 64, -5)).toBe(true)
    expect(goal.isInGoal(new BlockPos(10, 64, -5))).toBe(true)
    expect(goal.isInGoal(10, 64, -4)).toBe(false)
    expect(goal.heuristic(10, 64, -5)).toBe(0)
    expect(goal.heuristic(13, 66, -1)).toBe(
      GoalYLevel.calculate(0, 2) + GoalXZ.calculate(3, 4)
    )
    expect(goal.heuristicAtGoal?.() ?? 0).toBe(0)
    expect(goal.getGoalPos()).toEqual(new BlockPos(10, 64, -5))
    expect(goal.equals(new GoalBlock(new BlockPos(10, 64, -5)))).toBe(true)
    expect(goal.equals(new GoalBlock(10, 64, -4))).toBe(false)
    expect(goal.equals(null)).toBe(false)
    expect(goal.toString()).toBe('GoalBlock{x=10,y=64,z=-5}')
  })
})

describe('GoalTwoBlocks', () => {
  it('is satisfied at the block and the block below', () => {
    const goal = new GoalTwoBlocks(10, 64, -5)
    expect(goal.isInGoal(10, 64, -5)).toBe(true)
    expect(goal.isInGoal(10, 63, -5)).toBe(true)
    expect(goal.isInGoal(new BlockPos(10, 63, -5))).toBe(true)
    expect(goal.isInGoal(10, 65, -5)).toBe(false)
    expect(goal.isInGoal(10, 62, -5)).toBe(false)
    expect(goal.heuristic(10, 64, -5)).toBe(0)
    expect(goal.heuristic(10, 63, -5)).toBe(0)
    expect(goal.heuristic(10, 62, -5)).toBe(GoalBlock.calculate(0, -1, 0))
    expect(goal.heuristic(10, 66, -5)).toBe(GoalBlock.calculate(0, 2, 0))
    expect(goal.getGoalPos()).toEqual(new BlockPos(10, 64, -5))
    expect(goal.toString()).toBe('GoalTwoBlocks{x=10,y=64,z=-5}')
  })
})

describe('GoalXZ', () => {
  it('ignores Y and uses the pythagorean/manhattan mixture', () => {
    const goal = new GoalXZ(10, -5)
    expect(goal.getX()).toBe(10)
    expect(goal.getZ()).toBe(-5)
    expect(goal.isInGoal(10, 0, -5)).toBe(true)
    expect(goal.isInGoal(10, -999, -5)).toBe(true)
    expect(goal.isInGoal(13, 64, -1)).toBe(false)
    expect(goal.heuristic(13, 999, -1)).toBe((3 * SQRT_2 + 1) * COST_HEURISTIC)
    expect(goal.toString()).toBe('GoalXZ{x=10,z=-5}')
  })

  it('uses the active costHeuristic setting', () => {
    const settings = new Settings()
    settings.costHeuristic.value = 4
    setGoalSettings(settings)
    expect(GoalXZ.calculate(3, 4)).toBe((3 * SQRT_2 + 1) * 4)
    expect(GoalBlock.calculate(3, 0, 4)).toBe((3 * SQRT_2 + 1) * 4)
  })

  it('constructs from a position', () => {
    const goal = new GoalXZ(new BlockPos(10, 64, -5))
    expect(goal.getX()).toBe(10)
    expect(goal.getZ()).toBe(-5)
  })

  it('fromDirection matches Mth sin/cos', () => {
    expect(GoalXZ.fromDirection(new Vec3(0.5, 64, 0.5), 0, 10)).toEqual(new GoalXZ(0, 10))
    expect(GoalXZ.fromDirection(new Vec3(0.5, 64, 0.5), 90, 10)).toEqual(new GoalXZ(-10, 0))
    // Mth.sin(PI float) is a tiny positive value, so floor(0 - tiny) is -1
    expect(GoalXZ.fromDirection(new Vec3(0, 0, 0), 180, 10)).toEqual(new GoalXZ(-1, -10))
    expect(GoalXZ.fromDirection(new Vec3(0, 0, 0), 45, 10)).toEqual(new GoalXZ(-8, 7))
  })
})

describe('GoalYLevel', () => {
  it('checks the Y level and computes fall/jump costs', () => {
    const goal = new GoalYLevel(64)
    expect(goal.level).toBe(64)
    expect(goal.isInGoal(0, 64, 0)).toBe(true)
    expect(goal.isInGoal(100, 64, -100)).toBe(true)
    expect(goal.isInGoal(0, 63, 0)).toBe(false)
    expect(goal.heuristic(0, 64, 0)).toBe(0)
    expect(GoalYLevel.calculate(64, 64)).toBe(0)
    expect(GoalYLevel.calculate(64, 65)).toBeCloseTo(FALL_2_BLOCKS_COST / 2, 12)
    expect(GoalYLevel.calculate(64, 66)).toBeCloseTo(FALL_2_BLOCKS_COST, 12)
    expect(GoalYLevel.calculate(64, 63)).toBeCloseTo(JUMP_ONE_BLOCK_COST, 12)
    expect(GoalYLevel.calculate(64, 62)).toBeCloseTo(2 * JUMP_ONE_BLOCK_COST, 12)
    expect(goal.toString()).toBe('GoalYLevel{y=64}')
  })
})

describe('GoalNear', () => {
  it('uses the GoalBlock heuristic and exposes the goal position', () => {
    const goal = new GoalNear(new BlockPos(10, 64, -5), 3)
    expect(goal.heuristic(13, 66, -1)).toBe(GoalBlock.calculate(3, 2, 4))
    expect(goal.heuristicAtGoal?.() ?? 0).toBeCloseTo(11.765240170834078, 10)
    expect(goal.getGoalPos()).toEqual(new BlockPos(10, 64, -5))
    expect(goal.toString()).toBe('GoalNear{x=10, y=64, z=-5, rangeSq=9}')
  })

  it('has heuristic 0 at the goal when range is 0', () => {
    const goal = new GoalNear(new BlockPos(10, 64, -5), 0)
    expect(goal.heuristicAtGoal?.() ?? 0).toBe(0)
  })
})

describe('GoalAxis', () => {
  it('is satisfied on the axes and diagonals at axisHeight', () => {
    const goal = new GoalAxis()
    expect(goal.isInGoal(0, 120, 12345)).toBe(true)
    expect(goal.isInGoal(12345, 120, 0)).toBe(true)
    expect(goal.isInGoal(5, 120, 5)).toBe(true)
    expect(goal.isInGoal(5, 120, -5)).toBe(true)
    expect(goal.isInGoal(5, 120, 4)).toBe(false)
    expect(goal.isInGoal(5, 121, 5)).toBe(false)
    expect(goal.heuristic(10, 120, 0)).toBe(0)
    expect(goal.heuristic(10, 120, 5)).toBeCloseTo((5 * Math.SQRT2) / 2 * COST_HEURISTIC, 12)
    expect(goal.heuristic(5, 122, 0)).toBeCloseTo(GoalYLevel.calculate(120, 122), 12)
    expect(goal.toString()).toBe('GoalAxis')
  })

  it('uses the active axisHeight and costHeuristic settings', () => {
    const settings = new Settings()
    settings.axisHeight.value = 100
    settings.costHeuristic.value = 4
    setGoalSettings(settings)
    const goal = new GoalAxis()
    expect(goal.isInGoal(0, 100, 50)).toBe(true)
    expect(goal.isInGoal(0, 120, 50)).toBe(false)
    expect(goal.heuristic(10, 100, 5)).toBeCloseTo((5 * Math.SQRT2) / 2 * 4, 12)
  })
})

describe('GoalGetToBlock', () => {
  it('reaches adjacent blocks and uses the adjusted GoalBlock heuristic', () => {
    const goal = new GoalGetToBlock(new BlockPos(10, 64, -5))
    expect(goal.getGoalPos()).toEqual(new BlockPos(10, 64, -5))
    expect(goal.heuristic(10, 64, -5)).toBe(0)
    expect(goal.heuristic(10, 63, -5)).toBe(0)
    expect(goal.heuristic(10, 62, -5)).toBe(GoalBlock.calculate(0, -1, 0))
    expect(goal.heuristic(11, 64, -5)).toBe(GoalBlock.calculate(1, 0, 0))
    expect(goal.heuristic(10, 66, -5)).toBe(GoalBlock.calculate(0, 2, 0))
    expect(goal.toString()).toBe('GoalGetToBlock{x=10,y=64,z=-5}')
  })
})

describe('GoalComposite', () => {
  it('satisfies any child goal and takes the closest heuristic', () => {
    const block = new GoalBlock(10, 64, -5)
    const xz = new GoalXZ(30, -5)
    const goal = new GoalComposite(block, xz)
    expect(goal.goals()).toEqual([block, xz])
    expect(goal.isInGoal(10, 64, -5)).toBe(true)
    expect(goal.isInGoal(30, 120, -5)).toBe(true)
    expect(goal.isInGoal(0, 64, 0)).toBe(false)
    expect(goal.heuristic(10, 64, -5)).toBe(0)
    expect(goal.heuristic(30, 120, -5)).toBe(0)
    expect(goal.heuristic(20, 64, -5)).toBe(
      Math.min(block.heuristic(20, 64, -5), xz.heuristic(20, 64, -5))
    )
    expect(goal.heuristicAtGoal?.() ?? 0).toBe(0)
    expect(goal.equals(new GoalComposite(new GoalBlock(10, 64, -5), new GoalXZ(30, -5)))).toBe(true)
    expect(goal.equals(new GoalComposite(block))).toBe(false)
    expect(goal.toString()).toBe(
      'GoalComposite[GoalBlock{x=10,y=64,z=-5}, GoalXZ{x=30,z=-5}]'
    )
  })

  it('accepts an array and supports empty composites as upstream', () => {
    const goals = [new GoalBlock(0, 0, 0), new GoalYLevel(64)]
    const goal = new GoalComposite(goals)
    expect(goal.goals()).toEqual(goals)
    expect(goal.heuristicAtGoal?.() ?? 0).toBe(0)
    const empty = new GoalComposite()
    expect(empty.goals()).toEqual([])
    expect(empty.isInGoal(0, 0, 0)).toBe(false)
    expect(empty.heuristic(0, 0, 0)).toBe(Number.MAX_VALUE)
    expect(empty.heuristicAtGoal?.() ?? 0).toBe(Number.MAX_VALUE)
  })

  it('uses child heuristicAtGoal instead of the default 0', () => {
    const inverted = new GoalInverted(new GoalXZ(0, 0))
    const goal = new GoalComposite(inverted, new GoalYLevel(64))
    expect(goal.heuristicAtGoal?.() ?? 0).toBe(Number.NEGATIVE_INFINITY)
  })
})

describe('GoalInverted', () => {
  it('never satisfies and negates the origin heuristic', () => {
    const origin = new GoalBlock(10, 64, -5)
    const goal = new GoalInverted(origin)
    expect(goal.origin).toBe(origin)
    expect(goal.isInGoal(10, 64, -5)).toBe(false)
    expect(goal.heuristic(13, 66, -1)).toBe(-origin.heuristic(13, 66, -1))
    expect(goal.heuristicAtGoal?.() ?? 0).toBe(Number.NEGATIVE_INFINITY)
    expect(goal.equals(new GoalInverted(new GoalBlock(10, 64, -5)))).toBe(true)
    expect(goal.equals(new GoalInverted(new GoalBlock(10, 64, -4)))).toBe(false)
    expect(goal.toString()).toBe('GoalInverted{GoalBlock{x=10,y=64,z=-5}}')
  })
})

describe('GoalRunAway', () => {
  it('requires a non-empty list of positions', () => {
    expect(() => new GoalRunAway(1)).toThrow()
    expect(() => new GoalRunAway(1, [])).toThrow()
    expect(() => new GoalRunAway(1, null)).toThrow()
  })

  it('is satisfied outside the squared distance, ignoring Y without maintainY', () => {
    const goal = new GoalRunAway(2, new BlockPos(0, 64, 0))
    expect(goal.isInGoal(1, 64, 0)).toBe(false)
    expect(goal.isInGoal(0, 64, 0)).toBe(false)
    expect(goal.isInGoal(1, 64, 1)).toBe(false)
    expect(goal.isInGoal(2, 64, 0)).toBe(true)
    expect(goal.isInGoal(0, 999, 2)).toBe(true)
    expect(goal.isInGoal(2, 64, 2)).toBe(true)
  })

  it('requires maintainY when specified', () => {
    const goal = new GoalRunAway(2, 70, new BlockPos(0, 64, 0))
    expect(goal.isInGoal(2, 70, 0)).toBe(true)
    expect(goal.isInGoal(2, 64, 0)).toBe(false)
    expect(goal.isInGoal(1, 70, 0)).toBe(false)
    expect(goal.heuristic(3, 70, 0)).toBe(
      -GoalXZ.calculate(-3, 0) * 0.6 + GoalYLevel.calculate(70, 70) * 1.5
    )
    expect(goal.heuristic(3, 72, 0)).toBe(
      -GoalXZ.calculate(-3, 0) * 0.6 + GoalYLevel.calculate(70, 72) * 1.5
    )
  })

  it('is satisfied only if far from every source position', () => {
    const goal = new GoalRunAway(2, [new BlockPos(0, 64, 0), new BlockPos(10, 64, 0)])
    expect(goal.isInGoal(1, 64, 0)).toBe(false)
    expect(goal.isInGoal(10, 64, 0)).toBe(false)
    expect(goal.isInGoal(11, 64, 0)).toBe(false)
    expect(goal.isInGoal(3, 64, 0)).toBe(true) // distance 3 from 0, 7 from 10
    expect(goal.isInGoal(5, 64, 0)).toBe(true) // distance 5 from both
  })

  it('computes the negative closest GoalXZ distance heuristic', () => {
    const goal = new GoalRunAway(2, new BlockPos(0, 64, 0), new BlockPos(10, 64, 0))
    expect(goal.heuristic(3, 64, 0)).toBe(-GoalXZ.calculate(-3, 0))
    expect(goal.heuristic(8, 64, 0)).toBe(-GoalXZ.calculate(2, 0))
    expect(goal.heuristicAtGoal?.() ?? 0).toBeCloseTo(-2 * COST_HEURISTIC, 10)
    expect(goal.toString()).toBe(
      'GoalRunAwayFrom[BlockPos{x=0, y=64, z=0}, BlockPos{x=10, y=64, z=0}]'
    )
    expect(new GoalRunAway(1, 70, new BlockPos(0, 64, 0)).toString()).toBe(
      'GoalRunAwayFromMaintainY y=70, [BlockPos{x=0, y=64, z=0}]'
    )
  })

  it('accepts array and rest constructor forms', () => {
    const a = new GoalRunAway(2, [new BlockPos(0, 64, 0), new BlockPos(5, 64, 5)])
    const b = new GoalRunAway(2, new BlockPos(0, 64, 0), new BlockPos(5, 64, 5))
    expect(a.equals(b)).toBe(true)
    const c = new GoalRunAway(2, 70, [new BlockPos(0, 64, 0)])
    const d = new GoalRunAway(2, 70, new BlockPos(0, 64, 0))
    expect(c.equals(d)).toBe(true)
    expect(a.equals(new GoalRunAway(2, [new BlockPos(0, 64, 0)]))).toBe(false)
  })
})

describe('GoalStrictDirection', () => {
  it('scores desired, incorrect, and vertical movement', () => {
    const goal = new GoalStrictDirection(new BlockPos(10, 64, -5), Direction.EAST)
    expect(goal.x).toBe(10)
    expect(goal.y).toBe(64)
    expect(goal.z).toBe(-5)
    expect(goal.dx).toBe(1)
    expect(goal.dz).toBe(0)
    expect(goal.isInGoal(15, 64, -5)).toBe(false)
    expect(goal.heuristic(15, 64, -5)).toBe(-500)
    expect(goal.heuristic(15, 65, -5)).toBe(500)
    expect(goal.heuristic(15, 64, -4)).toBe(500)
    expect(goal.heuristic(9, 64, -5)).toBe(100)
    expect(goal.heuristicAtGoal?.() ?? 0).toBe(Number.NEGATIVE_INFINITY)
    expect(goal.toString()).toBe('GoalStrictDirection{x=10, y=64, z=-5, dx=1, dz=0}')
    const north = new GoalStrictDirection(new BlockPos(10, 64, -5), Direction.NORTH)
    expect(north.dx).toBe(0)
    expect(north.dz).toBe(-1)
    expect(north.heuristic(10, 64, -10)).toBe(-500)
    expect(north.equals(goal)).toBe(false)
  })

  it('rejects vertical directions', () => {
    expect(() => new GoalStrictDirection(new BlockPos(0, 0, 0), Direction.UP)).toThrow()
    expect(() => new GoalStrictDirection(new BlockPos(0, 0, 0), Direction.DOWN)).toThrow()
  })
})

describe('toString censoring', () => {
  it('honors censorCoordinates from the active settings', () => {
    const settings = new Settings()
    settings.censorCoordinates.value = true
    setGoalSettings(settings)
    expect(new GoalBlock(1, 2, 3).toString()).toBe('GoalBlock{x=<censored>,y=<censored>,z=<censored>}')
    expect(new GoalXZ(1, 3).toString()).toBe('GoalXZ{x=<censored>,z=<censored>}')
    expect(new GoalYLevel(64).toString()).toBe('GoalYLevel{y=<censored>}')
    expect(new GoalNear(new BlockPos(1, 2, 3), 3).toString()).toBe(
      'GoalNear{x=<censored>, y=<censored>, z=<censored>, rangeSq=9}'
    )
    expect(new GoalStrictDirection(new BlockPos(1, 2, 3), Direction.EAST).toString()).toBe(
      'GoalStrictDirection{x=<censored>, y=<censored>, z=<censored>, dx=<censored>, dz=<censored>}'
    )
    expect(new GoalRunAway(1, 7, new BlockPos(1, 2, 3)).toString()).toBe(
      'GoalRunAwayFromMaintainY y=<censored>, [BlockPos{x=1, y=2, z=3}]'
    )
  })
})
