// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/ForceCancelCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { Command } from '../Command'

export class ForceCancelCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'forcecancel')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(0)
    const pathingBehavior = this.baritone.getPathingBehavior()
    pathingBehavior.cancelEverything()
    pathingBehavior.forceCancel()
    this.logDirect('ok force canceled')
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Force cancel'
  }

  getLongDesc (): string[] {
    return [
      'Like cancel, but more forceful.',
      '',
      'Usage:',
      '> forcecancel'
    ]
  }
}
