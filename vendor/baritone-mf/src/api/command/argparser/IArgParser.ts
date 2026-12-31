// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/argparser/IArgParser.java

import type { ArgType } from './ArgType'
import type { ICommandArgument } from '../argument/ICommandArgument'

export interface IArgParser<T> {
  /**
   * @return the type token of this parser.
   */
  getTarget(): ArgType<T>
}

export namespace IArgParser {
  /**
   * A stateless argument parser is just that. It takes a {@link ICommandArgument} and outputs its type.
   */
  export interface Stateless<T> extends IArgParser<T> {
    parseArg(arg: ICommandArgument): T
  }

  /**
   * A stated argument parser also takes a second argument (the state).
   */
  export interface Stated<T, S> extends IArgParser<T> {
    getStateType(): ArgType<S>
    parseArg(arg: ICommandArgument, state: S): T
  }
}
