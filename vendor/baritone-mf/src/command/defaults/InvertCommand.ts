// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/InvertCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import type { Goal } from '../../api/pathing/goals/Goal'
import { GoalInverted } from '../../api/pathing/goals/GoalInverted'
import { Command } from '../Command'

export class InvertCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'invert')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(0)
    const customGoalProcess = this.baritone.getCustomGoalProcess()
    let goal: Goal | null = customGoalProcess.getGoal()
    if (goal === null) {
      throw new CommandInvalidStateException('No goal')
    }
    if (goal instanceof GoalInverted) {
      goal = goal.origin
    } else {
      goal = new GoalInverted(goal)
    }
    customGoalProcess.setGoalAndPath(goal)
    this.logDirect(`Goal: ${goal.toString()}`)
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Run away from the current goal'
  }

  getLongDesc (): string[] {
    return [
      'The invert command tells Baritone to head away from the current goal rather than towards it.',
      '',
      'Usage:',
      '> invert - Invert the current goal.'
    ]
  }
}
