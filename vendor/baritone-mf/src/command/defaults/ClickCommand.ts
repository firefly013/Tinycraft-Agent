// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/ClickCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import { Command } from '../Command'

export class ClickCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'click')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(0)
    if (typeof this.baritone.openClick !== 'function') {
      throw new CommandInvalidStateException('openClick is not available')
    }
    this.baritone.openClick()
    this.logDirect('aight dude')
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Open click'
  }

  getLongDesc (): string[] {
    return [
      'Opens a GUI to select positions using your mouse.',
      '- Right click to walk onto a block.',
      '- Left click to walk into a block.',
      '- Left click drag to create a selection for #selection.',
      '',
      'Usage:',
      '> click'
    ]
  }
}
