import { describe, expect, it } from 'vitest'
import { GoalAxis } from '../../../src/api/pathing/goals/GoalAxis'
import { GoalXZ } from '../../../src/api/pathing/goals/GoalXZ'
import { getGoalSettings, setGoalSettings, withGoalSettings } from '../../../src/api/pathing/goals/Goal'
import { Settings } from '../../../src/api/Settings'

describe('per-bot goal settings binding', () => {
  it('withGoalSettings scopes settings to its callback and restores the previous binding', () => {
    const a = new Settings()
    setGoalSettings(a)
    const b = new Settings()
    b.axisHeight.value = 120
    b.costHeuristic.value = 2
    const axis = new GoalAxis()
    // axisHeight default is 120 too; use distinct heights so isInGoal differs
    b.axisHeight.value = 90
    a.axisHeight.value = 120

    const inA = withGoalSettings(a, () => axis.isInGoal(0, 120, 0))
    const inB = withGoalSettings(b, () => axis.isInGoal(0, 90, 0))
    expect(inA).toBe(true)
    expect(inB).toBe(true)
    expect(getGoalSettings()).toBe(a)

    const hA = withGoalSettings(a, () => new GoalXZ(10, 10).heuristic(0, 64, 0))
    const hB = withGoalSettings(b, () => new GoalXZ(10, 10).heuristic(0, 64, 0))
    expect(hA).not.toBeCloseTo(hB)
    expect(getGoalSettings()).toBe(a)
  })
})
