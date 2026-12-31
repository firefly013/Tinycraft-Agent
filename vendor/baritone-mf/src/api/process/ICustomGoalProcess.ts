// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/process/ICustomGoalProcess.java

import type { Goal } from '../pathing/goals/Goal'
import type { IBaritoneProcess } from './IBaritoneProcess'

export interface ICustomGoalProcess extends IBaritoneProcess {
  setGoal(goal: Goal | null): void
  path(): void
  getGoal(): Goal | null
  mostRecentGoal(): Goal | null
  setGoalAndPath(goal: Goal | null): void
}
