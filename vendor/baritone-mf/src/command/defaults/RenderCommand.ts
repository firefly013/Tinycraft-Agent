// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/RenderCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { Command } from '../Command'

export class RenderCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'render')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(0)
    // Upstream marks client chunk sections dirty to fix glitched chunk rendering. There is no
    // chunk renderer in the headless Mineflayer port, so the command explicitly reports that it
    // does not apply instead of pretending to refresh chunks.
    this.logDirect(
      'The render command is not applicable in this headless port: there is no chunk renderer to refresh'
    )
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Fix glitched chunks'
  }

  getLongDesc (): string[] {
    return [
      'The render command fixes glitched chunk rendering without having to reload all of them.',
      '',
      'Usage:',
      '> render'
    ]
  }
}
