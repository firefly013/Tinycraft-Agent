// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/exception/CommandErrorMessageException.java

import { CommandException } from './CommandException'

export abstract class CommandErrorMessageException extends CommandException {
  protected constructor (reason: string, cause?: unknown) {
    super(reason, cause)
  }
}
