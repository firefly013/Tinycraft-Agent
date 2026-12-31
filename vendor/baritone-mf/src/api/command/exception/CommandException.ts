// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/exception/CommandException.java

import { ChatFormatting } from '../ChatFormatting'
import type { IBaritoneCommandHost } from '../IBaritoneCommandHost'
import type { ICommand } from '../ICommand'
import type { ICommandArgument } from '../argument/ICommandArgument'
import type { ICommandException } from './ICommandException'

export abstract class CommandException extends Error implements ICommandException {
  protected constructor (reason: string, cause?: unknown) {
    super(reason, cause === undefined ? undefined : { cause })
  }

  getMessage (): string {
    return this.message
  }

  handle (
    _command: ICommand | null,
    _args: readonly ICommandArgument[] | null,
    host: IBaritoneCommandHost
  ): void {
    host.logDirect(this.getMessage(), ChatFormatting.RED)
  }
}
