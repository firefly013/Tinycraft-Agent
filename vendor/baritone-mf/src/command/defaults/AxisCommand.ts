// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/AxisCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import type { Goal } from '../../api/pathing/goals/Goal'
import { GoalAxis } from '../../api/pathing/goals/GoalAxis'
import { Command } from '../Command'

export class AxisCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'axis', 'highway')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(0)
    const goal: Goal = new GoalAxis()
    this.baritone.getCustomGoalProcess().setGoal(goal)
    this.logDirect(`Goal: ${goal.toString()}`)
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Set a goal to the axes'
  }

  getLongDesc (): string[] {
    return [
      'The axis command sets a goal that tells Baritone to head towards the nearest axis. That is, X=0 or Z=0 or X=Z or X=-Z.',
      'The target y level is configured using the axisHeight setting.',
      '',
      'Usage:',
      '> axis'
    ]
  }
}
