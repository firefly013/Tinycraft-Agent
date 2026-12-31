// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/ReloadAllCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { Command } from '../Command'

export class ReloadAllCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'reloadall')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(0)
    this.ctx.worldData().getCachedWorld().reloadAllFromDisk()
    this.logDirect('Reloaded')
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Reloads Baritone\'s cache for this world'
  }

  getLongDesc (): string[] {
    return [
      'The reloadall command reloads Baritone\'s world cache.',
      '',
      'Usage:',
      '> reloadall'
    ]
  }
}
