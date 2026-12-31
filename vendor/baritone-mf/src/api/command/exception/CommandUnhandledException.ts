// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/exception/CommandUnhandledException.java

import { ChatFormatting } from '../ChatFormatting'
import type { IBaritoneCommandHost } from '../IBaritoneCommandHost'
import type { ICommand } from '../ICommand'
import type { ICommandArgument } from '../argument/ICommandArgument'
import type { ICommandException } from './ICommandException'

export class CommandUnhandledException extends Error implements ICommandException {
  constructor (messageOrCause: string | unknown) {
    if (typeof messageOrCause === 'string') {
      super(messageOrCause)
    } else {
      const cause = messageOrCause
      super(
        cause instanceof Error ? cause.message : String(cause),
        cause instanceof Error ? { cause } : undefined
      )
    }
  }

  getMessage (): string {
    return this.message
  }

  handle (
    _command: ICommand | null,
    _args: readonly ICommandArgument[] | null,
    host: IBaritoneCommandHost
  ): void {
    host.logDirect(
      'An unhandled exception occurred. The error is in your game\'s log, please report this at https://github.com/cabaletta/baritone/issues',
      ChatFormatting.RED
    )
    console.error(this.cause ?? this)
  }
}
