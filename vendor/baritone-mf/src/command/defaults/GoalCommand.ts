// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/GoalCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { TabCompleteHelper } from '../../api/command/helpers/TabCompleteHelper'
import { RelativeCoordinate } from '../datatypes/RelativeCoordinate'
import { RelativeGoal } from '../datatypes/RelativeGoal'
import { Command } from '../Command'

export class GoalCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'goal')
  }

  execute (_label: string, args: IArgConsumer): void {
    const goalProcess = this.baritone.getCustomGoalProcess()
    if (args.hasAny() && ['reset', 'clear', 'none'].includes(args.peekString())) {
      args.requireMax(1)
      if (goalProcess.getGoal() !== null) {
        goalProcess.setGoal(null)
        this.logDirect('Cleared goal')
      } else {
        this.logDirect('There was no goal to clear')
      }
    } else {
      args.requireMax(3)
      const origin = this.ctx.playerFeet()
      const goal = args.getDatatypePost(RelativeGoal.INSTANCE, origin)
      goalProcess.setGoal(goal)
      this.logDirect(`Goal: ${goal.toString()}`)
    }
  }

  tabComplete (_label: string, args: IArgConsumer): string[] {
    const helper = new TabCompleteHelper()
    if (args.hasExactlyOne()) {
      helper.append('reset', 'clear', 'none', '~')
    } else {
      if (args.hasAtMost(3)) {
        while (args.has(2)) {
          if (args.peekDatatypeOrNull(RelativeCoordinate.INSTANCE) === null) {
            break
          }
          args.get()
          if (!args.has(2)) {
            helper.append('~')
          }
        }
      }
    }
    return helper.filterPrefix(args.getString()).stream()
  }

  getShortDesc (): string {
    return 'Set or clear the goal'
  }

  getLongDesc (): string[] {
    return [
      'The goal command allows you to set or clear Baritone\'s goal.',
      '',
      'Wherever a coordinate is expected, you can use ~ just like in regular Minecraft commands. Or, you can just use regular numbers.',
      '',
      'Usage:',
      '> goal - Set the goal to your current position',
      '> goal <reset/clear/none> - Erase the goal',
      '> goal <y> - Set the goal to a Y level',
      '> goal <x> <z> - Set the goal to an X,Z position',
      '> goal <x> <y> <z> - Set the goal to an X,Y,Z position'
    ]
  }
}
