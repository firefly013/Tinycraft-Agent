// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/VersionCommand.java

import packageJson from '../../../package.json'
import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import { Command } from '../Command'

export class VersionCommand extends Command {
  private readonly version: string | null

  constructor (baritone: IBaritoneCommandHost, version?: string | null) {
    super(baritone, 'version')
    this.version = version === undefined
      ? (typeof packageJson.version === 'string' ? packageJson.version : null)
      : version
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(0)
    if (this.version === null) {
      throw new CommandInvalidStateException('Null version (this is normal in a dev environment)')
    } else {
      this.logDirect(`You are running Baritone v${this.version}`)
    }
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'View the Baritone version'
  }

  getLongDesc (): string[] {
    return [
      'The version command prints the version of Baritone you\'re currently running.',
      '',
      'Usage:',
      '> version - View version information, if present'
    ]
  }
}
