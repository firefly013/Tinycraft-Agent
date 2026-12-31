// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/argument/CommandArguments.java

import type { ICommandArgument } from '../../api/command/argument/ICommandArgument'
import { CommandArgument } from './CommandArgument'

export class CommandArguments {
  private constructor () {}

  /**
   * Turns the argument suffix of a command string into a list of arguments. Tokens are runs of
   * non-whitespace characters; quotes and backslashes have no special meaning (upstream Baritone
   * has no shell-style quoting or escaping, @file or $variable expansion).
   */
  static from (string: string, preserveEmptyLast = false): ICommandArgument[] {
    const args: ICommandArgument[] = []
    const pattern = /[^\t\n\u000B\f\r ]+/g
    let match: RegExpExecArray | null
    let lastEnd = -1
    while ((match = pattern.exec(string)) !== null) {
      args.push(new CommandArgument(args.length, match[0], string.substring(match.index)))
      lastEnd = pattern.lastIndex
    }
    if (preserveEmptyLast && lastEnd < string.length) {
      args.push(new CommandArgument(args.length, '', ''))
    }
    return args
  }

  static unknown (): CommandArgument {
    return new CommandArgument(-1, '<unknown>', '')
  }
}
