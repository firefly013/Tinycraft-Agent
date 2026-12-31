// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/ThisWayCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { ArgType } from '../../api/command/argparser/ArgType'
import { GoalXZ } from '../../api/pathing/goals'
import { Command } from '../Command'

export class ThisWayCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'thisway', 'forward')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireExactly(1)
    const player = this.ctx.player()
    const yaw = player.getYHeadRot?.() ?? player.getYRot()
    const goal = GoalXZ.fromDirection(
      this.ctx.playerFeetAsVec(),
      yaw,
      args.getAs(ArgType.Double)
    )
    this.baritone.getCustomGoalProcess().setGoal(goal)
    this.logDirect(`Goal: ${goal.toString()}`)
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Travel in your current direction'
  }

  getLongDesc (): string[] {
    return [
      'Creates a GoalXZ some amount of blocks in the direction you\'re currently looking',
      '',
      'Usage:',
      '> thisway <distance> - makes a GoalXZ distance blocks in front of you'
    ]
  }
}
