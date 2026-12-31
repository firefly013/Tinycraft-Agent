// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/PathCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { Command } from '../Command'

export class PathCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'path')
  }

  execute (_label: string, args: IArgConsumer): void {
    const customGoalProcess = this.baritone.getCustomGoalProcess()
    args.requireMax(0)
    if (customGoalProcess.getGoal() === null) {
      this.logDirect('No goal set')
      return
    }
    this.baritone.getWorldScanner?.()?.repack(this.ctx)
    customGoalProcess.path()
    this.logDirect('Now pathing')
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Start heading towards the goal'
  }

  getLongDesc (): string[] {
    return [
      'The path command tells Baritone to head towards the current goal.',
      '',
      'Usage:',
      '> path - Start the pathing.'
    ]
  }
}
