// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/ComeCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { GoalBlock } from '../../api/pathing/goals'
import { Command } from '../Command'

export class ComeCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'come')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(0)
    this.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(this.ctx.viewerPos()))
    this.logDirect('Coming')
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Start heading towards your camera'
  }

  getLongDesc (): string[] {
    return [
      'The come command tells Baritone to head towards your camera.',
      '',
      'This can be useful in hacked clients where freecam doesn\'t move your player position.',
      '',
      'Usage:',
      '> come'
    ]
  }
}
