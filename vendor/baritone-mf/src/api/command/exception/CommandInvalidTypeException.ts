// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/exception/CommandInvalidTypeException.java

import type { ICommandArgument } from '../argument/ICommandArgument'
import { CommandInvalidArgumentException } from './CommandInvalidArgumentException'

export class CommandInvalidTypeException extends CommandInvalidArgumentException {
  constructor (arg: ICommandArgument, expected: string)
  constructor (arg: ICommandArgument, expected: string, got: string)
  constructor (arg: ICommandArgument, expected: string, cause: unknown)
  constructor (arg: ICommandArgument, expected: string, gotOrCause?: string | unknown) {
    const got = typeof gotOrCause === 'string' ? gotOrCause : undefined
    const cause = typeof gotOrCause === 'string' ? undefined : gotOrCause
    super(
      arg,
      got !== undefined ? `Expected ${expected}, but got ${got} instead` : `Expected ${expected}`,
      cause
    )
  }
}
