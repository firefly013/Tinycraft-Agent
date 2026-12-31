// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/exception/CommandInvalidStateException.java

import { CommandErrorMessageException } from './CommandErrorMessageException'

export class CommandInvalidStateException extends CommandErrorMessageException {
  constructor (reason: string) {
    super(reason)
  }
}
