// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/RepackCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import { Command } from '../Command'

export class RepackCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'repack', 'rescan')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(0)
    const worldScanner = this.baritone.getWorldScanner?.()
    if (worldScanner === undefined) {
      throw new CommandInvalidStateException('WorldScanner is not available')
    }
    this.logDirect(`Queued ${worldScanner.repack(this.ctx)} chunks for repacking`)
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Re-cache chunks'
  }

  getLongDesc (): string[] {
    return [
      'Repack chunks around you. This basically re-caches them.',
      '',
      'Usage:',
      '> repack - Repack chunks.'
    ]
  }
}
