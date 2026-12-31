// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/argparser/DefaultArgParsers.java

import { ArgType } from '../../api/command/argparser/ArgType'
import type { IArgParser } from '../../api/command/argparser/IArgParser'
import type { ICommandArgument } from '../../api/command/argument/ICommandArgument'
import { ArgParser } from './ArgParser'

export namespace DefaultArgParsers {
  export class IntArgumentParser implements IArgParser.Stateless<number> {
    static readonly INSTANCE = new IntArgumentParser()

    getTarget (): ArgType<number> {
      return ArgType.Integer
    }

    parseArg (arg: ICommandArgument): number {
      return ArgParser.parseInteger(arg.getValue())
    }
  }

  export class LongArgumentParser implements IArgParser.Stateless<number> {
    static readonly INSTANCE = new LongArgumentParser()

    getTarget (): ArgType<number> {
      return ArgType.Long
    }

    parseArg (arg: ICommandArgument): number {
      return ArgParser.parseLong(arg.getValue())
    }
  }

  export class FloatArgumentParser implements IArgParser.Stateless<number> {
    static readonly INSTANCE = new FloatArgumentParser()

    getTarget (): ArgType<number> {
      return ArgType.Float
    }

    parseArg (arg: ICommandArgument): number {
      return ArgParser.parseFloat(arg.getValue())
    }
  }

  export class DoubleArgumentParser implements IArgParser.Stateless<number> {
    static readonly INSTANCE = new DoubleArgumentParser()

    getTarget (): ArgType<number> {
      return ArgType.Double
    }

    parseArg (arg: ICommandArgument): number {
      return ArgParser.parseDouble(arg.getValue())
    }
  }

  export class BooleanArgumentParser implements IArgParser.Stateless<boolean> {
    static readonly INSTANCE = new BooleanArgumentParser()
    static readonly TRUTHY_VALUES = ArgParser.TRUTHY_VALUES
    static readonly FALSY_VALUES = ArgParser.FALSY_VALUES

    getTarget (): ArgType<boolean> {
      return ArgType.Boolean
    }

    parseArg (arg: ICommandArgument): boolean {
      return ArgParser.parseBoolean(arg.getValue())
    }
  }

  export const ALL: Array<IArgParser<unknown>> = [
    IntArgumentParser.INSTANCE,
    LongArgumentParser.INSTANCE,
    FloatArgumentParser.INSTANCE,
    DoubleArgumentParser.INSTANCE,
    BooleanArgumentParser.INSTANCE
  ]
}
