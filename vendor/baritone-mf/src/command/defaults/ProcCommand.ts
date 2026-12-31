// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/ProcCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import { Command } from '../Command'

export class ProcCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'proc')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(0)
    const pathingControlManager = this.baritone.getPathingControlManager()
    const process = pathingControlManager.mostRecentInControl()
    if (process === null) {
      throw new CommandInvalidStateException('No process in control')
    }
    const className = (process.constructor as { name?: string } | undefined)?.name ?? 'Object'
    this.logDirect(
      `Class: ${className}\n` +
      `Priority: ${process.priority().toFixed(6)}\n` +
      `Temporary: ${String(process.isTemporary())}\n` +
      `Display name: ${process.displayName()}\n` +
      `Last command: ${pathingControlManager.mostRecentCommand()?.toString() ?? 'None'}`
    )
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'View process state information'
  }

  getLongDesc (): string[] {
    return [
      'The proc command provides miscellaneous information about the process currently controlling Baritone.',
      '',
      'You are not expected to understand this if you aren\'t familiar with how Baritone works.',
      '',
      'Usage:',
      '> proc - View process information, if present'
    ]
  }
}
