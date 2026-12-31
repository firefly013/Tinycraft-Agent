import { describe, expect, it } from 'vitest'
import { BlockPos } from '../../../src/api/utils/BlockPos'
import { GoalNear } from '../../../src/api/pathing/goals/GoalNear'

describe('GoalNearTest', () => {
  it('farPositionsAreNotInGoal', () => {
    const goal = new GoalNear(new BlockPos(0, 64, 0), 3)
    // the squared distance to a node this far away does not fit in an int
    expect(goal.isInGoal(65536, 64, 0), '65536 * 65536 is 0 as an int').toBe(false)
    expect(goal.isInGoal(0, 64, -65536), '65536 * 65536 is 0 as an int').toBe(false)
    expect(goal.isInGoal(46341, 64, 0), '46341 * 46341 is negative as an int').toBe(false)
    expect(goal.isInGoal(46341, 64, 46340), 'two wrapped squares can cancel').toBe(false)
  })

  it('rangeIsInclusive', () => {
    const goal = new GoalNear(new BlockPos(10, 64, -10), 3)
    expect(goal.isInGoal(10, 64, -10)).toBe(true)
    expect(goal.isInGoal(13, 64, -10)).toBe(true) // 3^2
    expect(goal.isInGoal(12, 66, -9)).toBe(true) // 2^2 + 2^2 + 1^2
    expect(goal.isInGoal(13, 64, -9)).toBe(false) // 3^2 + 1^2
    expect(goal.isInGoal(12, 66, -8)).toBe(false) // 2^2 + 2^2 + 2^2
  })
})
