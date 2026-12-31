import { resolve as resolvePath } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Settings } from '../../src/api/Settings'
import type { IBaritoneCommandHost } from '../../src/api/command/IBaritoneCommandHost'
import type { ICommandManager } from '../../src/api/command/ICommandManager'
import type { IArgConsumer } from '../../src/api/command/argument/IArgConsumer'
import type { IDatatypeContext } from '../../src/api/command/datatypes/IDatatypeContext'
import { ArgType } from '../../src/api/command/argparser/ArgType'
import { CommandInvalidTypeException } from '../../src/api/command/exception/CommandInvalidTypeException'
import { CommandNoParserForTypeException } from '../../src/api/command/exception/CommandNoParserForTypeException'
import { CommandNotEnoughArgumentsException } from '../../src/api/command/exception/CommandNotEnoughArgumentsException'
import { CommandTooManyArgumentsException } from '../../src/api/command/exception/CommandTooManyArgumentsException'
import type { ICommandArgument } from '../../src/api/command/argument/ICommandArgument'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { BlockOptionalMeta } from '../../src/api/utils/BlockOptionalMeta'
import { Direction } from '../../src/api/utils/Direction'
import { GoalBlock, GoalXZ, GoalYLevel } from '../../src/api/pathing/goals'
import { ArgConsumer } from '../../src/command/argument/ArgConsumer'
import { CommandArguments } from '../../src/command/argument/CommandArguments'
import { ArgParser } from '../../src/command/argparser/ArgParser'
import { ArgParserManager } from '../../src/command/argparser/ArgParserManager'
import { DefaultArgParsers } from '../../src/command/argparser/DefaultArgParsers'
import { CommandSystem } from '../../src/command/CommandSystem'
import type { IArgParser } from '../../src/api/command/argparser/IArgParser'
import { BlockById } from '../../src/command/datatypes/BlockById'
import { ForBlockOptionalMeta } from '../../src/command/datatypes/ForBlockOptionalMeta'
import { ForDirection } from '../../src/command/datatypes/ForDirection'
import { RelativeBlockPos } from '../../src/command/datatypes/RelativeBlockPos'
import { RelativeCoordinate } from '../../src/command/datatypes/RelativeCoordinate'
import { RelativeFile } from '../../src/command/datatypes/RelativeFile'
import { RelativeGoal } from '../../src/command/datatypes/RelativeGoal'
import { RelativeGoalBlock } from '../../src/command/datatypes/RelativeGoalBlock'
import { RelativeGoalXZ } from '../../src/command/datatypes/RelativeGoalXZ'
import { RelativeGoalYLevel } from '../../src/command/datatypes/RelativeGoalYLevel'
import { BlockState, Blocks } from '../../src/utils/BlockState'
import { TabCompleteHelper } from '../../src/api/command/helpers/TabCompleteHelper'

function stubHost (settings: Settings = new Settings()): IBaritoneCommandHost {
  return { settings: () => settings } as unknown as IBaritoneCommandHost
}

function stubManager (settings: Settings = new Settings()): ICommandManager {
  const host = stubHost(settings)
  return { getBaritone: () => host } as unknown as ICommandManager
}

function consumerFor (text: string, settings: Settings = new Settings()): ArgConsumer {
  return new ArgConsumer(stubManager(settings), CommandArguments.from(text))
}

function datatypeContext (consumer: IArgConsumer, settings: Settings = new Settings()): IDatatypeContext {
  return {
    getBaritone: () => stubHost(settings),
    getConsumer: () => consumer
  }
}

function argAt (text: string, index = 0): ICommandArgument {
  return CommandArguments.from(text)[index]!
}

function captureError (fn: () => unknown): Error {
  let caught: unknown
  try {
    fn()
  } catch (e) {
    caught = e
  }
  expect(caught).toBeInstanceOf(Error)
  return caught as Error
}

describe('CommandArguments tokenization (upstream ArgConsumer semantics)', () => {
  it('splits on any whitespace run and records rawRest from each token start', () => {
    const args = CommandArguments.from('1 64 2')
    expect(args.map(a => a.getValue())).toEqual(['1', '64', '2'])
    expect(args.map(a => a.getRawRest())).toEqual(['1 64 2', '64 2', '2'])
    expect(args.map(a => a.getIndex())).toEqual([0, 1, 2])
  })

  it('treats tabs and newlines as whitespace while preserving them in rawRest', () => {
    const args = CommandArguments.from('a\tb\nc')
    expect(args.map(a => a.getValue())).toEqual(['a', 'b', 'c'])
    expect(args[0]!.getRawRest()).toBe('a\tb\nc')
    expect(args[1]!.getRawRest()).toBe('b\nc')
  })

  it('preserves a trailing empty argument only when requested (tab completion)', () => {
    expect(CommandArguments.from('a ').map(a => a.getValue())).toEqual(['a'])
    const trailing = CommandArguments.from('a ', true)
    expect(trailing.map(a => a.getValue())).toEqual(['a', ''])
    expect(trailing.map(a => a.getRawRest())).toEqual(['a ', ''])
    expect(trailing.map(a => a.getIndex())).toEqual([0, 1])

    const empty = CommandArguments.from('', true)
    expect(empty.map(a => a.getValue())).toEqual([''])
    expect(empty[0]!.getRawRest()).toBe('')
    expect(CommandArguments.from('', false)).toEqual([])
  })

  it('does not interpret quotes, backslash escapes, @files or $variables (upstream Baritone has no such syntax)', () => {
    const args = CommandArguments.from('"a b" c\\d @file $var')
    expect(args.map(a => a.getValue())).toEqual(['"a', 'b"', 'c\\d', '@file', '$var'])
    expect(args[0]!.getRawRest()).toBe('"a b" c\\d @file $var')
  })

  it('provides the unknown argument sentinel used by exceptions', () => {
    const unknown = CommandArguments.unknown()
    expect(unknown.getIndex()).toBe(-1)
    expect(unknown.getValue()).toBe('<unknown>')
    expect(unknown.getRawRest()).toBe('')
  })
})

describe('ArgParser default value formats', () => {
  it('parses Java Integer.parseInt inputs and rejects overflow and non-integers', () => {
    expect(ArgParser.parseInteger('0')).toBe(0)
    expect(ArgParser.parseInteger('+42')).toBe(42)
    expect(ArgParser.parseInteger('-7')).toBe(-7)
    expect(ArgParser.parseInteger('007')).toBe(7)
    expect(() => ArgParser.parseInteger('1.0')).toThrow()
    expect(() => ArgParser.parseInteger(' 1')).toThrow()
    expect(() => ArgParser.parseInteger('1 ')).toThrow()
    expect(() => ArgParser.parseInteger('')).toThrow()
    expect(() => ArgParser.parseInteger('2147483648')).toThrow()
    expect(() => ArgParser.parseInteger('-2147483649')).toThrow()
  })

  it('parses Java Long.parseLong inputs with int64 bounds', () => {
    expect(ArgParser.parseLong('9223372036854775807')).toBe(9223372036854776000)
    expect(ArgParser.parseLong('-9223372036854775808')).toBe(-9223372036854776000)
    expect(ArgParser.parseLong('+123')).toBe(123)
    expect(() => ArgParser.parseLong('9223372036854775808')).toThrow()
    expect(() => ArgParser.parseLong('-9223372036854775809')).toThrow()
    expect(() => ArgParser.parseLong('1.5')).toThrow()
  })

  it('parses Float/Double with the upstream regex (no scientific notation, no NaN/Infinity)', () => {
    expect(ArgParser.parseFloat('1.5')).toBe(1.5)
    expect(ArgParser.parseFloat('1.')).toBe(1)
    expect(ArgParser.parseFloat('.5')).toBe(0.5)
    expect(ArgParser.parseFloat('-.5')).toBe(-0.5)
    expect(ArgParser.parseFloat('+2')).toBe(2)
    expect(ArgParser.parseDouble('1.25')).toBe(1.25)
    expect(() => ArgParser.parseFloat('')).toThrow()
    expect(() => ArgParser.parseFloat('1e3')).toThrow()
    expect(() => ArgParser.parseFloat('NaN')).toThrow()
    expect(() => ArgParser.parseDouble('Infinity')).toThrow()
    expect(() => ArgParser.parseDouble('1,5')).toThrow()
  })

  it('parses boolean using the upstream truthy/falsy lists', () => {
    for (const truthy of ['1', 'true', 'yes', 't', 'y', 'on', 'enable', 'TRUE', 'Yes']) {
      expect(ArgParser.parseBoolean(truthy)).toBe(true)
    }
    for (const falsy of ['0', 'false', 'no', 'f', 'n', 'off', 'disable', 'FALSE', 'No']) {
      expect(ArgParser.parseBoolean(falsy)).toBe(false)
    }
    expect(() => ArgParser.parseBoolean('2')).toThrow()
    expect(() => ArgParser.parseBoolean('maybe')).toThrow()
    expect(() => ArgParser.parseBoolean('')).toThrow()
  })
})

describe('IArgParser registry and CommandArgument typed access', () => {
  it('registers the five default parsers in upstream order', () => {
    expect(DefaultArgParsers.ALL.map(p => p.getTarget())).toEqual([
      ArgType.Integer,
      ArgType.Long,
      ArgType.Float,
      ArgType.Double,
      ArgType.Boolean
    ])
    expect(ArgParserManager.INSTANCE.getParserStateless(ArgType.Boolean)).toBe(
      DefaultArgParsers.BooleanArgumentParser.INSTANCE
    )
    expect(ArgParserManager.INSTANCE.getParserStateless(ArgType.Integer)).toBe(
      DefaultArgParsers.IntArgumentParser.INSTANCE
    )
  })

  it('parses arguments through CommandArgument.getAs', () => {
    expect(argAt('42').getAs(ArgType.Integer)).toBe(42)
    expect(argAt('true').getAs(ArgType.Boolean)).toBe(true)
    expect(argAt('1.5').getAs(ArgType.Double)).toBe(1.5)
    expect(argAt('42').is(ArgType.Integer)).toBe(true)
    expect(argAt('x').is(ArgType.Integer)).toBe(false)
  })

  it('wraps parser failures in CommandInvalidTypeException with the argument index', () => {
    const err = captureError(() => argAt('nope').getAs(ArgType.Integer))
    expect(err).toBeInstanceOf(CommandInvalidTypeException)
    expect(err.message).toBe('Error at argument #1: Expected Integer')
    expect(() => argAt('maybe').getAs(ArgType.Boolean)).toThrowError(
      'Error at argument #1: Expected Boolean'
    )
    const second = CommandArguments.from('1 nope')[1]!
    expect(() => second.getAs(ArgType.Integer)).toThrowError('Error at argument #2: Expected Integer')
  })

  it('throws CommandNoParserForTypeException when no parser exists', () => {
    const weird = new ArgType<number>('Weird')
    const err = captureError(() => ArgParserManager.INSTANCE.parseStateless(weird, argAt('1')))
    expect(err).toBeInstanceOf(CommandNoParserForTypeException)
    expect(err.message).toBe('Could not find a handler for type Weird')
  })

  it('supports stated parsers and exposes the parser manager through CommandSystem', () => {
    expect(CommandSystem.INSTANCE.getParserManager()).toBe(ArgParserManager.INSTANCE)
    const suffixType = new ArgType<string>('Suffix')
    class SuffixParser implements IArgParser.Stated<string, number> {
      getTarget (): ArgType<string> {
        return suffixType
      }

      getStateType (): ArgType<number> {
        return ArgType.Integer
      }

      parseArg (arg: ICommandArgument, state: number): string {
        return arg.getValue() + String(state)
      }
    }
    const parser = new SuffixParser()
    ArgParserManager.INSTANCE.getRegistry().register(parser)
    try {
      const arg = argAt('ab')
      expect(ArgParserManager.INSTANCE.getParserStated(suffixType, ArgType.Integer)).toBe(parser)
      expect(ArgParserManager.INSTANCE.parseStated(suffixType, ArgType.Integer, arg, 5)).toBe('ab5')
      expect(arg.getAs(suffixType, ArgType.Integer, 5)).toBe('ab5')
      expect(arg.is(suffixType, ArgType.Integer, 5)).toBe(true)
    } finally {
      ArgParserManager.INSTANCE.getRegistry().unregister(parser)
    }
  })
})

describe('command exception message formats', () => {
  it('formats invalid arguments with 1-based index or <unknown>', () => {
    expect(new CommandInvalidTypeException(argAt('1'), 'Integer').getMessage()).toBe(
      'Error at argument #1: Expected Integer'
    )
    expect(new CommandInvalidTypeException(CommandArguments.unknown(), 'Integer').getMessage()).toBe(
      'Error at argument #<unknown>: Expected Integer'
    )
    expect(new CommandInvalidTypeException(argAt('x'), 'a valid page (1-2)', '99').getMessage()).toBe(
      'Error at argument #1: Expected a valid page (1-2), but got 99 instead'
    )
  })

  it('formats not-enough and too-many argument messages', () => {
    expect(new CommandNotEnoughArgumentsException(2).getMessage()).toBe(
      'Not enough arguments (expected at least 2)'
    )
    expect(new CommandTooManyArgumentsException(3).getMessage()).toBe(
      'Too many arguments (expected at most 3)'
    )
  })
})

describe('ArgConsumer', () => {
  it('tracks consumed arguments and rawRest', () => {
    const c = new ArgConsumer(stubManager(), CommandArguments.from('a b c'))
    expect(c.hasAny()).toBe(true)
    expect(c.has(3)).toBe(true)
    expect(c.has(4)).toBe(false)
    expect(c.hasAtMostOne()).toBe(false)
    expect(c.hasExactly(3)).toBe(true)
    expect(c.peek().getValue()).toBe('a')
    expect(c.peek(2).getValue()).toBe('c')
    expect(c.hasConsumed()).toBe(false)
    expect(c.consumed().getValue()).toBe('<unknown>')
    expect(c.getString()).toBe('a')
    expect(c.hasConsumed()).toBe(true)
    expect(c.consumed().getIndex()).toBe(0)
    expect(c.consumedString()).toBe('a')
    expect(c.rawRest()).toBe('b c')
    expect(c.get().getValue()).toBe('b')
    expect(c.rawRest()).toBe('c')
    expect(c.getString()).toBe('c')
    expect(c.rawRest()).toBe('')
    expect(c.hasAny()).toBe(false)
  })

  it('copies do not share consumption state', () => {
    const c = new ArgConsumer(stubManager(), CommandArguments.from('1 2'))
    const copy = c.copy()
    expect(copy.getString()).toBe('1')
    expect(copy.consumedString()).toBe('1')
    expect(copy.rawRest()).toBe('2')
    // the original consumer is untouched
    expect(c.hasConsumed()).toBe(false)
    expect(c.peekString()).toBe('1')
    expect(c.has(2)).toBe(true)
    // consuming on the original also leaves the copy independent
    c.getString()
    expect(c.rawRest()).toBe('2')
    expect(copy.rawRest()).toBe('2')
  })

  it('reports limits relative to already consumed arguments like upstream', () => {
    const c = new ArgConsumer(stubManager(), CommandArguments.from('a b c'))
    expect(() => c.requireMin(1)).not.toThrow()
    c.getString()
    expect(() => c.requireMin(3)).toThrowError('Not enough arguments (expected at least 4)')
    expect(() => c.requireMax(1)).toThrowError('Too many arguments (expected at most 2)')
    expect(() => c.requireExactly(4)).toThrowError('Not enough arguments (expected at least 5)')
    expect(() => c.requireExactly(2)).not.toThrow()

    const d = new ArgConsumer(stubManager(), CommandArguments.from('a b c d'))
    d.getString()
    expect(() => d.requireExactly(2)).toThrowError('Too many arguments (expected at most 3)')

    const empty = new ArgConsumer(stubManager(), [])
    expect(() => empty.requireMin(1)).toThrow(CommandNotEnoughArgumentsException)
    expect(() => empty.peek()).toThrow(CommandNotEnoughArgumentsException)
    expect(() => empty.get()).toThrow(CommandNotEnoughArgumentsException)
    // upstream `is` propagates the missing-argument error from peek()
    expect(() => empty.is(ArgType.Integer)).toThrow(CommandNotEnoughArgumentsException)
  })

  it('parses typed arguments', () => {
    const c = new ArgConsumer(stubManager(), CommandArguments.from('42 nope'))
    expect(c.peekAs(ArgType.Integer)).toBe(42)
    expect(c.peekAsOrNull(ArgType.Integer)).toBe(42)
    expect(c.peekAsOrDefault(ArgType.Integer, 7)).toBe(42)
    expect(c.peekAsOrNull(ArgType.Boolean)).toBe(null)
    expect(c.peekAsOrDefault(ArgType.Boolean, false)).toBe(false)
    expect(c.hasAny()).toBe(true)
    expect(c.getString()).toBe('42')

    const d = new ArgConsumer(stubManager(), CommandArguments.from('42'))
    expect(d.getAs(ArgType.Integer)).toBe(42)
    expect(d.hasAny()).toBe(false)

    const invalid = new ArgConsumer(stubManager(), CommandArguments.from('nope'))
    expect(invalid.getAsOrDefault(ArgType.Integer, 7)).toBe(7)
    expect(invalid.hasAny()).toBe(true) // invalid peek does not consume
    expect(() => invalid.getAs(ArgType.Integer)).toThrow(CommandInvalidTypeException)
  })

  it('supports enum getters with case-insensitive matching', () => {
    const Colors = { RED: 'red', GREEN: 'green' } as const
    const c = new ArgConsumer(stubManager(), CommandArguments.from('GrEeN blue'))
    expect(c.peekEnum(Colors)).toBe('green')
    expect(c.getEnum(Colors)).toBe('green')
    expect(c.getEnumOrNull(Colors)).toBe(null)
    expect(c.getEnumOrDefault(Colors, 'red')).toBe('red')
    expect(c.hasAny()).toBe(true) // invalid enum is not consumed
    expect(c.getString()).toBe('blue')

    const valid = new ArgConsumer(stubManager(), CommandArguments.from('gReEn'))
    expect(valid.getEnumOrNull(Colors)).toBe('green')
    const bad = new ArgConsumer(stubManager(), CommandArguments.from('purple'))
    expect(() => bad.getEnum(Colors)).toThrow(CommandInvalidTypeException)
  })

  it('peekDatatype does not consume and getDatatypePost/For do', () => {
    const c = new ArgConsumer(stubManager(), CommandArguments.from('~5 stone'))
    expect(c.peekDatatype(RelativeCoordinate.INSTANCE, 10)).toBe(15)
    expect(c.has(2)).toBe(true)
    expect(c.getDatatypePost(RelativeCoordinate.INSTANCE, 10)).toBe(15)
    expect(c.hasExactlyOne()).toBe(true)
    const bom = c.getDatatypeFor(ForBlockOptionalMeta.INSTANCE)
    expect(bom.getBlock()).toBe(Blocks.STONE)
    expect(c.hasAny()).toBe(false)
  })

  it('getDatatypePost catches and wraps datatype failures', () => {
    // RelativeCoordinate consumes the token before failing, so with another token
    // remaining the upstream error points at the next argument (peek()).
    const c = new ArgConsumer(stubManager(), CommandArguments.from('bad 5'))
    const err = captureError(() => c.getDatatypePost(RelativeCoordinate.INSTANCE, 0))
    expect(err).toBeInstanceOf(CommandInvalidTypeException)
    expect(err.message).toBe('Error at argument #2: Expected RelativeCoordinate')
    expect(c.hasExactlyOne()).toBe(true)
    expect(c.peek().getValue()).toBe('5')

    const only = new ArgConsumer(stubManager(), CommandArguments.from('bad'))
    const onlyErr = captureError(() => only.getDatatypePost(RelativeCoordinate.INSTANCE, 0))
    expect(onlyErr.message).toBe('Error at argument #1: Expected RelativeCoordinate')
    expect(only.hasAny()).toBe(false)
  })

  it('OrDefault datatype variants restore the consumer on failure', () => {
    const c = new ArgConsumer(stubManager(), CommandArguments.from('bad 5'))
    expect(c.peekDatatypePostOrNull(RelativeCoordinate.INSTANCE, 10)).toBe(null)
    expect(c.has(2)).toBe(true)
    expect(c.getDatatypePostOrDefault(RelativeCoordinate.INSTANCE, 10, 999)).toBe(999)
    expect(c.has(2)).toBe(true)
    expect(c.peek().getValue()).toBe('bad')

    expect(c.peekDatatypeForOrNull(ForBlockOptionalMeta.INSTANCE)).toBe(null)
    expect(c.getDatatypeForOrDefault(ForBlockOptionalMeta.INSTANCE, null)).toBe(null)
    expect(c.has(2)).toBe(true)
  })

  it('reports missing arguments as invalid type when a datatype requests them', () => {
    const c = new ArgConsumer(stubManager(), [])
    const err = captureError(() => c.getDatatypeFor(ForBlockOptionalMeta.INSTANCE))
    expect(err).toBeInstanceOf(CommandInvalidTypeException)
    expect(err.message).toBe('Error at argument #<unknown>: Expected ForBlockOptionalMeta')
  })

  it('supports requireExactly error paths', () => {
    const c = new ArgConsumer(stubManager(), CommandArguments.from('a'))
    expect(() => c.requireExactly(2)).toThrowError('Not enough arguments (expected at least 2)')
  })
})

describe('RelativeCoordinate', () => {
  function apply (text: string, origin: number | null): number {
    const c = consumerFor(text)
    return RelativeCoordinate.INSTANCE.apply(datatypeContext(c), origin)
  }

  it('parses absolute, relative and scaled coordinates', () => {
    expect(apply('5', 10)).toBe(5)
    expect(apply('~', 10)).toBe(10)
    expect(apply('~', null)).toBe(0)
    expect(apply('~', 0)).toBe(0)
    expect(apply('~5', 10)).toBe(15)
    expect(apply('~-5', 10)).toBe(5)
    expect(apply('~+2.5', 10)).toBe(12.5)
    expect(apply('2.5', null)).toBe(2.5)
    expect(apply('.5', null)).toBe(0.5)
    expect(apply('-.5', null)).toBe(-0.5)
    expect(apply('1.', null)).toBe(1)
    // Upstream regex accepts an empty token as the absolute coordinate 0.
    const emptyToken = new ArgConsumer(stubManager(), CommandArguments.from('', true))
    expect(RelativeCoordinate.INSTANCE.apply(datatypeContext(emptyToken), 5)).toBe(0)
    expect(apply('1k', null)).toBe(1000)
    expect(apply('1K', null)).toBe(1000)
    expect(apply('~2k', 10)).toBe(2010)
    expect(apply('1m', null)).toBe(1000000)
    expect(apply('1M', null)).toBe(1000000)
    expect(apply('~1m', 10)).toBe(1000010)
    expect(apply('~-1k', 10)).toBe(-990)
  })

  it('rejects malformed coordinates', () => {
    for (const bad of ['k', 'abc', '1kk', '~abc', '~~1', '--1', '1.2.3', '1k2']) {
      expect(() => apply(bad, 0), bad).toThrow()
    }
  })

  it('tab completes ~ when appropriate', () => {
    const tilde = new ArgConsumer(stubManager(), CommandArguments.from('', true))
    expect(tilde.tabCompleteDatatype(RelativeCoordinate.INSTANCE)).toEqual(['~'])
    const first = new ArgConsumer(stubManager(), CommandArguments.from('~', true))
    expect(first.tabCompleteDatatype(RelativeCoordinate.INSTANCE)).toEqual(['~'])
    const other = new ArgConsumer(stubManager(), CommandArguments.from('5', true))
    expect(other.tabCompleteDatatype(RelativeCoordinate.INSTANCE)).toEqual([])
    const second = new ArgConsumer(stubManager(), CommandArguments.from('1 2', true))
    expect(second.tabCompleteDatatype(RelativeCoordinate.INSTANCE)).toEqual([])
  })
})

describe('RelativeBlockPos / Relative*Goal datatypes', () => {
  const origin = new BetterBlockPos(10, 64, -3)

  it('RelativeBlockPos resolves three coordinates and floors', () => {
    const c = consumerFor('~5 70.9 ~-4')
    expect(c.getDatatypePost(RelativeBlockPos.INSTANCE, origin)).toEqual(
      new BetterBlockPos(15, 70, -7)
    )
    const defaults = consumerFor('~ ~ ~')
    expect(defaults.getDatatypePost(RelativeBlockPos.INSTANCE, null)).toEqual(BetterBlockPos.ORIGIN)
  })

  it('RelativeGoalBlock / XZ / YLevel build the matching goal classes', () => {
    expect(consumerFor('1 2 3').getDatatypePost(RelativeGoalBlock.INSTANCE, origin)).toBeInstanceOf(
      GoalBlock
    )
    expect(consumerFor('~5 ~-2 ~10').getDatatypePost(RelativeGoalBlock.INSTANCE, origin)).toEqual(
      new GoalBlock(15, 62, 7)
    )
    expect(consumerFor('1.9 2.1 3.9').getDatatypePost(RelativeGoalBlock.INSTANCE, origin)).toEqual(
      new GoalBlock(1, 2, 3)
    )
    expect(consumerFor('~ ~').getDatatypePost(RelativeGoalXZ.INSTANCE, origin)).toEqual(
      new GoalXZ(10, -3)
    )
    expect(consumerFor('~').getDatatypePost(RelativeGoalYLevel.INSTANCE, origin)).toEqual(
      new GoalYLevel(64)
    )
    expect(consumerFor('~ ~ ~').getDatatypePost(RelativeGoalBlock.INSTANCE, null)).toEqual(
      new GoalBlock(0, 0, 0)
    )
  })

  it('RelativeGoal tries full block, then XZ, then Y level, and defaults to the origin', () => {
    expect(consumerFor('1 2 3').getDatatypePost(RelativeGoal.INSTANCE, origin)).toEqual(
      new GoalBlock(1, 2, 3)
    )
    expect(consumerFor('1 2').getDatatypePost(RelativeGoal.INSTANCE, origin)).toEqual(
      new GoalXZ(1, 2)
    )
    expect(consumerFor('1').getDatatypePost(RelativeGoal.INSTANCE, origin)).toEqual(
      new GoalYLevel(1)
    )
    expect(consumerFor('~ ~ ~').getDatatypePost(RelativeGoal.INSTANCE, origin)).toEqual(
      new GoalBlock(10, 64, -3)
    )
    expect(consumerFor('~ ~').getDatatypePost(RelativeGoal.INSTANCE, origin)).toEqual(
      new GoalXZ(10, -3)
    )
    expect(consumerFor('~').getDatatypePost(RelativeGoal.INSTANCE, origin)).toEqual(
      new GoalYLevel(64)
    )
    expect(consumerFor('').getDatatypePost(RelativeGoal.INSTANCE, origin)).toEqual(
      new GoalBlock(10, 64, -3)
    )
  })

  it('RelativeBlockPos tab completes remaining coordinates', () => {
    const c = new ArgConsumer(stubManager(), CommandArguments.from('1 2 ', true))
    expect(c.tabCompleteDatatype(RelativeBlockPos.INSTANCE)).toEqual(['~'])
  })
})

describe('ForDirection / BlockById / BlockOptionalMeta', () => {
  it('ForDirection parses case-insensitively and tab completes', () => {
    expect(consumerFor('north').getDatatypeFor(ForDirection.INSTANCE)).toBe(Direction.NORTH)
    expect(consumerFor('SOUTH').getDatatypeFor(ForDirection.INSTANCE)).toBe(Direction.SOUTH)
    expect(() => consumerFor('sideways').getDatatypeFor(ForDirection.INSTANCE)).toThrow(
      CommandInvalidTypeException
    )
    const c = new ArgConsumer(stubManager(), CommandArguments.from('n', true))
    expect(c.tabCompleteDatatype(ForDirection.INSTANCE)).toEqual(['north'])
    const all = new ArgConsumer(stubManager(), CommandArguments.from('', true))
    expect(all.tabCompleteDatatype(ForDirection.INSTANCE)).toEqual([
      'down',
      'up',
      'north',
      'south',
      'west',
      'east'
    ])
  })

  it('BlockById resolves block ids with optional namespace and tab completes', () => {
    expect(BlockById.INSTANCE.get(datatypeContext(consumerFor('stone')))).toBe(Blocks.STONE)
    expect(BlockById.INSTANCE.get(datatypeContext(consumerFor('minecraft:stone')))).toBe(Blocks.STONE)
    expect(() => BlockById.INSTANCE.get(datatypeContext(consumerFor('not_a_block')))).toThrow(
      'no block found by that id'
    )
    expect(() => BlockById.INSTANCE.get(datatypeContext(consumerFor('bad:stone')))).toThrow(
      'no block found by that id'
    )

    const c = new ArgConsumer(stubManager(), CommandArguments.from('stone', true))
    const completions = c.tabCompleteDatatype(BlockById.INSTANCE)
    expect(completions[0]).toBe('minecraft:stone')
    expect(completions).toContain('minecraft:stone_bricks')
    expect(completions.every(id => id.startsWith('minecraft:stone'))).toBe(true)
    // fully qualified prefix restricts to the namespace
    const ns = new ArgConsumer(stubManager(), CommandArguments.from('minecraft:stone', true))
    expect(ns.tabCompleteDatatype(BlockById.INSTANCE)[0]).toBe('minecraft:stone')
    // invalid prefix produces no completions
    const invalid = new ArgConsumer(stubManager(), CommandArguments.from('STONE', true))
    expect(invalid.tabCompleteDatatype(BlockById.INSTANCE)).toEqual([])
  })

  it('BlockOptionalMeta parses selectors and matches block states', () => {
    const stone = new BlockOptionalMeta('stone')
    expect(stone.getBlock()).toBe(Blocks.STONE)
    expect(stone.matches(Blocks.STONE)).toBe(true)
    expect(stone.matches(Blocks.DIRT)).toBe(false)
    expect(stone.matches(BlockState.fromName('stone'))).toBe(true)
    expect(stone.matches(BlockState.fromName('dirt'))).toBe(false)
    expect(stone.getAllBlockStates().size).toBe(1)
    expect(stone.toString()).toBe('BlockOptionalMeta{block=Block{minecraft:stone},properties={}}')

    const stairs = new BlockOptionalMeta('oak_stairs[facing=east,half=top]')
    expect(stairs.getBlock().name).toBe('oak_stairs')
    expect(stairs.toString()).toBe(
      'BlockOptionalMeta{block=Block{minecraft:oak_stairs},properties={facing:east,half:top}}'
    )
    const any = stairs.getAnyBlockState()
    expect(any).not.toBe(null)
    expect(any!.getValue('facing')).toBe('east')
    expect(any!.getValue('half')).toBe('top')
    expect(
      stairs.matches(
        BlockState.fromName('oak_stairs', {
          facing: 'east',
          half: 'top',
          shape: 'inner_left',
          waterlogged: true
        })
      )
    ).toBe(true)
    expect(stairs.matches(BlockState.fromName('oak_stairs', { facing: 'east', half: 'bottom' }))).toBe(
      false
    )
    expect(stairs.matches(BlockState.fromName('oak_stairs'))).toBe(false)

    const slab = new BlockOptionalMeta('minecraft:oak_slab[type=double]')
    expect(slab.matches(BlockState.fromName('oak_slab', { type: 'double' }))).toBe(true)
    expect(slab.matches(BlockState.fromName('oak_slab'))).toBe(false)

    // Java String.split drops trailing empty segments, so a trailing comma is tolerated.
    const trailingComma = new BlockOptionalMeta('oak_slab[type=top,]')
    expect(trailingComma.matches(BlockState.fromName('oak_slab', { type: 'top' }))).toBe(true)
    expect(new BlockOptionalMeta('stone[]').matches(Blocks.STONE)).toBe(true)
  })

  it('BlockOptionalMeta rejects invalid selectors', () => {
    expect(() => new BlockOptionalMeta('')).toThrow()
    expect(() => new BlockOptionalMeta('not_a_block')).toThrow()
    expect(() => new BlockOptionalMeta('bad:stone')).toThrow()
    expect(() => new BlockOptionalMeta('stone[bad=1]')).toThrow()
    expect(() => new BlockOptionalMeta('oak_slab[type=bogus]')).toThrow()
    expect(() => new BlockOptionalMeta('oak_slab[type]')).toThrow()
    expect(() => new BlockOptionalMeta('oak_slab[type=top=extra]')).toThrow()
  })

  it('ForBlockOptionalMeta consumes selectors and tab completes blocks and properties', () => {
    const c = consumerFor('oak_stairs[facing=east]')
    const bom = c.getDatatypeFor(ForBlockOptionalMeta.INSTANCE)
    expect(bom).toBeInstanceOf(BlockOptionalMeta)
    expect(bom.getBlock().name).toBe('oak_stairs')

    const blockTab = new ArgConsumer(stubManager(), CommandArguments.from('stone', true))
    const blockCompletions = blockTab.tabCompleteDatatype(ForBlockOptionalMeta.INSTANCE)
    expect(blockCompletions[0]).toBe('minecraft:stone')

    const propTab = new ArgConsumer(stubManager(), CommandArguments.from('oak_stairs[facing=', true))
    expect(propTab.tabCompleteDatatype(ForBlockOptionalMeta.INSTANCE)).toEqual([
      'oak_stairs[facing=east',
      'oak_stairs[facing=north',
      'oak_stairs[facing=south',
      'oak_stairs[facing=west'
    ])

    const propNameTab = new ArgConsumer(stubManager(), CommandArguments.from('oak_stairs[', true))
    expect(propNameTab.tabCompleteDatatype(ForBlockOptionalMeta.INSTANCE)).toEqual([
      'oak_stairs[facing',
      'oak_stairs[half',
      'oak_stairs[shape',
      'oak_stairs[waterlogged'
    ])

    const usedPropTab = new ArgConsumer(
      stubManager(),
      CommandArguments.from('oak_stairs[facing=east,', true)
    )
    expect(usedPropTab.tabCompleteDatatype(ForBlockOptionalMeta.INSTANCE)).toEqual([
      'oak_stairs[facing=east,half',
      'oak_stairs[facing=east,shape',
      'oak_stairs[facing=east,waterlogged'
    ])

    const boolTab = new ArgConsumer(stubManager(), CommandArguments.from('oak_stairs[waterlogged=t', true))
    expect(boolTab.tabCompleteDatatype(ForBlockOptionalMeta.INSTANCE)).toEqual([
      'oak_stairs[waterlogged=true'
    ])

    const doneTab = new ArgConsumer(
      stubManager(),
      CommandArguments.from('oak_stairs[facing=east]', true)
    )
    expect(doneTab.tabCompleteDatatype(ForBlockOptionalMeta.INSTANCE)).toEqual([])
    expect(doneTab.hasAny()).toBe(false) // consumed on early return

    const unknownBlock = new ArgConsumer(stubManager(), CommandArguments.from('not_a_block[', true))
    expect(unknownBlock.tabCompleteDatatype(ForBlockOptionalMeta.INSTANCE)).toEqual([])
  })
})

describe('TabCompleteHelper (ported upstream TabCompleteHelperTest cases)', () => {
  const IDS = [
    'minecraft:diamond_ore',
    'minecraft:stone',
    'example:diamond_ore',
    'example:ore/cobalt',
    'another_mod:liveroot_block',
    'another_mod:mining_log_core'
  ]

  function complete (prefix: string): string[] {
    return new TabCompleteHelper(IDS)
      .filterPrefixNamespaced(prefix)
      .sortAlphabetically()
      .stream()
  }

  it('empty prefix includes every namespace', () => {
    expect(complete('')).toEqual([...IDS].sort((a, b) => a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0))
  })

  it('bare path matches modded and vanilla ids', () => {
    expect(complete('live')).toEqual(['another_mod:liveroot_block'])
    expect(complete('diamond')).toEqual(['example:diamond_ore', 'minecraft:diamond_ore'])
  })

  it('partial namespace does not need a colon', () => {
    expect(complete('another')).toEqual(['another_mod:liveroot_block', 'another_mod:mining_log_core'])
    expect(complete('examp')).toEqual(['example:diamond_ore', 'example:ore/cobalt'])
  })

  it('explicit namespace never broadens', () => {
    expect(complete('minecraft:diamond')).toEqual(['minecraft:diamond_ore'])
    expect(complete('example:diamond')).toEqual(['example:diamond_ore'])
    expect(complete('example:')).toEqual(['example:diamond_ore', 'example:ore/cobalt'])
  })

  it('explicit empty namespace keeps the minecraft default', () => {
    expect(complete(':stone')).toEqual(['minecraft:stone'])
  })

  it('supports slash and underscore paths', () => {
    expect(complete('ore/')).toEqual(['example:ore/cobalt'])
    expect(complete('example:ore/')).toEqual(['example:ore/cobalt'])
    expect(complete('mining_')).toEqual(['another_mod:mining_log_core'])
  })

  it('invalid and missing prefixes are empty', () => {
    for (const prefix of ['bad prefix', 'bad@id', 'example:path:bad', 'UpperCase', 'absent:', 'no_match']) {
      expect(complete(prefix), prefix).toEqual([])
    }
  })

  it('fully qualified candidates remain unambiguous', () => {
    expect(complete('example:diamond_ore')).toEqual(['example:diamond_ore'])
    expect(complete('').every(id => id.includes(':'))).toBe(true)
  })

  it('ordinary command prefix filter is unchanged', () => {
    expect(
      new TabCompleteHelper(['MiNe', 'pickup']).filterPrefix('mi').stream()
    ).toEqual(['MiNe'])
  })
})

describe('RelativeFile', () => {
  it('resolves relative paths against the supplied base', () => {
    const s = new Settings()
    const c = consumerFor('foo/bar', s)
    expect(RelativeFile.INSTANCE.apply(datatypeContext(c, s), '/tmp/base')).toBe(
      resolvePath('/tmp/base', 'foo/bar')
    )
    const abs = consumerFor('/tmp/other', s)
    expect(RelativeFile.INSTANCE.apply(datatypeContext(abs, s), '/tmp/base')).toBe('/tmp/other')
    const def = consumerFor('x', s)
    expect(RelativeFile.INSTANCE.apply(datatypeContext(def, s), null)).toBe(resolvePath('./x'))
    const bad = consumerFor('a\u0000b', s)
    expect(() => RelativeFile.INSTANCE.apply(datatypeContext(bad, s), '/tmp')).toThrow()
  })
})
