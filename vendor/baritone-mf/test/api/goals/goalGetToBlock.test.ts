import { describe, expect, it } from 'vitest'
import { BlockPos } from '../../../src/api/utils/BlockPos'
import { GoalGetToBlock } from '../../../src/api/pathing/goals/GoalGetToBlock'

describe('GoalGetToBlockTest', () => {
  it('isInGoal', () => {
    const acceptableOffsets = new Set([
      '0,0,0',
      '0,0,1',
      '0,0,-1',
      '1,0,0',
      '-1,0,0',
      '0,-1,1',
      '0,-1,-1',
      '1,-1,0',
      '-1,-1,0',
      '0,1,0',
      '0,-1,0',
      '0,-2,0'
    ])
    const goal = new GoalGetToBlock(new BlockPos(0, 0, 0))
    for (let x = -10; x <= 10; x++) {
      for (let y = -10; y <= 10; y++) {
        for (let z = -10; z <= 10; z++) {
          const inGoal = goal.isInGoal(new BlockPos(x, y, z))
          const repr = `${x},${y},${z}`
          if (inGoal) {
            expect(acceptableOffsets.has(repr), repr).toBe(true)
            acceptableOffsets.delete(repr)
          }
        }
      }
    }
    expect([...acceptableOffsets]).toEqual([])
  })

  it('accepts bare coordinates as well as BlockPos', () => {
    const goal = new GoalGetToBlock(0, 0, 0)
    expect(goal.isInGoal(1, 0, 0)).toBe(true)
    expect(goal.isInGoal(2, 0, 0)).toBe(false)
    expect(goal.isInGoal(new BlockPos(0, -2, 0))).toBe(true)
  })
})
