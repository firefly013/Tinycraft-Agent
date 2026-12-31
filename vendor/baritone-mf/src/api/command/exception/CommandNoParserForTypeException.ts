// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/exception/CommandNoParserForTypeException.java

import type { ArgType } from '../argparser/ArgType'
import { CommandUnhandledException } from './CommandUnhandledException'

export class CommandNoParserForTypeException extends CommandUnhandledException {
  constructor (klass: ArgType<unknown>) {
    super(`Could not find a handler for type ${klass.getName()}`)
  }
}
