// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/process/PathingCommand.java

import type { Goal } from '../pathing/goals/Goal'
import { PathingCommandType } from './PathingCommandType'

export class PathingCommand {
  readonly goal: Goal | null
  readonly commandType: PathingCommandType

  constructor (goal: Goal | null, commandType: PathingCommandType) {
    if (commandType === null || commandType === undefined) {
      throw new Error('NullPointerException: commandType')
    }
    this.goal = goal
    this.commandType = commandType
  }

  toString (): string {
    return `${this.commandType} ${this.goal}`
  }
}
