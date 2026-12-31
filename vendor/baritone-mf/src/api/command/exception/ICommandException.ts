// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/exception/ICommandException.java

import type { IBaritoneCommandHost } from '../IBaritoneCommandHost'
import type { ICommand } from '../ICommand'
import type { ICommandArgument } from '../argument/ICommandArgument'

export interface ICommandException extends Error {
  getMessage(): string

  /**
   * Called when this exception is thrown during command execution.
   */
  handle(
    command: ICommand | null,
    args: readonly ICommandArgument[] | null,
    host: IBaritoneCommandHost
  ): void
}
