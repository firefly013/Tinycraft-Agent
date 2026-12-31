// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/BlacklistCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import { Command } from '../Command'

export class BlacklistCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'blacklist')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(0)
    const proc = this.baritone.getGetToBlockProcess?.()
    if (proc === undefined) {
      throw new CommandInvalidStateException('GetToBlockProcess is not available')
    }
    if (!proc.isActive()) {
      throw new CommandInvalidStateException('GetToBlockProcess is not currently active')
    }
    if (proc.blacklistClosest()) {
      this.logDirect('Blacklisted closest instances')
    } else {
      throw new CommandInvalidStateException('No known locations, unable to blacklist')
    }
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Blacklist closest block'
  }

  getLongDesc (): string[] {
    return [
      'While going to a block this command blacklists the closest block so that Baritone won\'t attempt to get to it.',
      '',
      'Usage:',
      '> blacklist'
    ]
  }
}
