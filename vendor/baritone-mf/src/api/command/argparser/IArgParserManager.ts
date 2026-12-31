// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/argparser/IArgParserManager.java

import type { ArgType } from './ArgType'
import type { IArgParser } from './IArgParser'
import type { ICommandArgument } from '../argument/ICommandArgument'
import type { CommandInvalidTypeException } from '../exception/CommandInvalidTypeException'
import type { Registry } from '../../../command/registry/Registry'

export interface IArgParserManager {
  getParserStateless<T>(type: ArgType<T>): IArgParser.Stateless<T> | null

  getParserStated<T, S>(type: ArgType<T>, stateKlass: ArgType<S>): IArgParser.Stated<T, S> | null

  parseStateless<T>(type: ArgType<T>, arg: ICommandArgument): T

  parseStated<T, S>(type: ArgType<T>, stateKlass: ArgType<S>, arg: ICommandArgument, state: S): T

  getRegistry(): Registry<IArgParser<unknown>>
}
