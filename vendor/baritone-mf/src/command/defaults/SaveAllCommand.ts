// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/SaveAllCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { Command } from '../Command'

export class SaveAllCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'saveall')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(0)
    this.ctx.worldData().getCachedWorld().save()
    this.logDirect('Saved')
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Saves Baritone\'s cache for this world'
  }

  getLongDesc (): string[] {
    return [
      'The saveall command saves Baritone\'s world cache.',
      '',
      'Usage:',
      '> saveall'
    ]
  }
}
