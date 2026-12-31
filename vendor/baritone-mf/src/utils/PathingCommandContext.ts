// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/PathingCommandContext.java

import type { Goal } from '../api/pathing/goals/Goal'
import { PathingCommand } from '../api/process/PathingCommand'
import type { PathingCommandType } from '../api/process/PathingCommandType'
import type { CalculationContext } from '../pathing/movement/CalculationContext'

export class PathingCommandContext extends PathingCommand {
  readonly desiredCalcContext: CalculationContext

  constructor (goal: Goal | null, commandType: PathingCommandType, context: CalculationContext) {
    super(goal, commandType)
    this.desiredCalcContext = context
  }
}
