// Stand-in for a user workerSetupModule: registers a custom goal codec on import.

import { registerGoalCodec } from '../../src/api/pathing/goals'
import { jsonNumber } from '../../src/api/pathing/goals/goalSupport'
import type { Goal, GoalJSON } from '../../src/api/pathing/goals'

export const SETUP_GOAL_TYPE = 'WorkerSetupTestGoal'

registerGoalCodec(SETUP_GOAL_TYPE, (json: GoalJSON): Goal => {
  const x = jsonNumber(json, 'x')
  const y = jsonNumber(json, 'y')
  const z = jsonNumber(json, 'z')
  return {
    isInGoal: (px, py, pz) => px === x && py === y && pz === z,
    heuristic: (px, py, pz) => Math.abs(px - x) + Math.abs(py - y) + Math.abs(pz - z),
    toString: () => `WorkerSetupTestGoal{x=${x},y=${y},z=${z}}`,
    toJSON: () => ({ type: SETUP_GOAL_TYPE, x, y, z })
  }
})
