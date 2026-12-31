// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/exception/CommandNotEnoughArgumentsException.java

import { CommandErrorMessageException } from './CommandErrorMessageException'

export class CommandNotEnoughArgumentsException extends CommandErrorMessageException {
  constructor (minArgs: number) {
    super(`Not enough arguments (expected at least ${minArgs})`)
  }
}
