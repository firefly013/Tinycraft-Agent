// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/exception/CommandInvalidArgumentException.java

import type { ICommandArgument } from '../argument/ICommandArgument'
import { CommandErrorMessageException } from './CommandErrorMessageException'

export abstract class CommandInvalidArgumentException extends CommandErrorMessageException {
  readonly arg: ICommandArgument

  protected constructor (arg: ICommandArgument, message: string, cause?: unknown) {
    super(formatMessage(arg, message), cause)
    this.arg = arg
  }
}

function formatMessage (arg: ICommandArgument, message: string): string {
  return `Error at argument #${arg.getIndex() === -1 ? '<unknown>' : String(arg.getIndex() + 1)}: ${message}`
}
