// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/argparser/ArgParserManager.java

import type { ArgType } from '../../api/command/argparser/ArgType'
import type { IArgParser } from '../../api/command/argparser/IArgParser'
import type { IArgParserManager } from '../../api/command/argparser/IArgParserManager'
import type { ICommandArgument } from '../../api/command/argument/ICommandArgument'
import { CommandInvalidTypeException } from '../../api/command/exception/CommandInvalidTypeException'
import { CommandNoParserForTypeException } from '../../api/command/exception/CommandNoParserForTypeException'
import { Registry } from '../registry/Registry'
import { DefaultArgParsers } from './DefaultArgParsers'

function isStateless (parser: IArgParser<unknown>): parser is IArgParser.Stateless<unknown> {
  const candidate = parser as Partial<IArgParser.Stateless<unknown> & IArgParser.Stated<unknown, unknown>>
  return typeof candidate.parseArg === 'function' && typeof candidate.getStateType !== 'function'
}

function isStated (parser: IArgParser<unknown>): parser is IArgParser.Stated<unknown, unknown> {
  const candidate = parser as Partial<IArgParser.Stateless<unknown> & IArgParser.Stated<unknown, unknown>>
  return typeof candidate.parseArg === 'function' && typeof candidate.getStateType === 'function'
}

export class ArgParserManager implements IArgParserManager {
  static readonly INSTANCE = new ArgParserManager()

  readonly registry = new Registry<IArgParser<unknown>>()

  constructor () {
    for (const parser of DefaultArgParsers.ALL) {
      this.registry.register(parser)
    }
  }

  getParserStateless<T> (type: ArgType<T>): IArgParser.Stateless<T> | null {
    for (const parser of this.registry.descendingStream()) {
      if (isStateless(parser) && parser.getTarget() === type) {
        return parser as IArgParser.Stateless<T>
      }
    }
    return null
  }

  getParserStated<T, S> (type: ArgType<T>, stateKlass: ArgType<S>): IArgParser.Stated<T, S> | null {
    for (const parser of this.registry.descendingStream()) {
      if (
        isStated(parser) &&
        parser.getTarget() === type &&
        parser.getStateType() === stateKlass
      ) {
        return parser as IArgParser.Stated<T, S>
      }
    }
    return null
  }

  parseStateless<T> (type: ArgType<T>, arg: ICommandArgument): T {
    const parser = this.getParserStateless(type)
    if (parser === null) {
      throw new CommandNoParserForTypeException(type)
    }
    try {
      return parser.parseArg(arg)
    } catch {
      throw new CommandInvalidTypeException(arg, type.getName())
    }
  }

  parseStated<T, S> (type: ArgType<T>, stateKlass: ArgType<S>, arg: ICommandArgument, state: S): T {
    const parser = this.getParserStated(type, stateKlass)
    if (parser === null) {
      throw new CommandNoParserForTypeException(type)
    }
    try {
      return parser.parseArg(arg, state)
    } catch {
      throw new CommandInvalidTypeException(arg, type.getName())
    }
  }

  getRegistry (): Registry<IArgParser<unknown>> {
    return this.registry
  }
}
