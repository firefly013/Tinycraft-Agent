// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/exception/CommandTooManyArgumentsException.java

import { CommandErrorMessageException } from './CommandErrorMessageException'

export class CommandTooManyArgumentsException extends CommandErrorMessageException {
  constructor (maxArgs: number) {
    super(`Too many arguments (expected at most ${maxArgs})`)
  }
}
