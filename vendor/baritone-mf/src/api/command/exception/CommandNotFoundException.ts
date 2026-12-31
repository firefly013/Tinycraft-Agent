// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/exception/CommandNotFoundException.java

import { ChatFormatting } from '../ChatFormatting'
import type { IBaritoneCommandHost } from '../IBaritoneCommandHost'
import type { ICommand } from '../ICommand'
import type { ICommandArgument } from '../argument/ICommandArgument'
import { CommandException } from './CommandException'

export class CommandNotFoundException extends CommandException {
  readonly command: string

  constructor (command: string) {
    super(`Command not found: ${command}`)
    this.command = command
  }

  override handle (
    _command: ICommand | null,
    _args: readonly ICommandArgument[] | null,
    host: IBaritoneCommandHost
  ): void {
    host.logDirect(this.getMessage(), ChatFormatting.GRAY)
  }
}
