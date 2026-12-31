// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/argument/ArgConsumer.java

import type { ArgType } from '../../api/command/argparser/ArgType'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import type { EnumLike, ICommandArgument } from '../../api/command/argument/ICommandArgument'
import type { IDatatype } from '../../api/command/datatypes/IDatatype'
import type { IDatatypeContext } from '../../api/command/datatypes/IDatatypeContext'
import type { IDatatypeFor } from '../../api/command/datatypes/IDatatypeFor'
import type { IDatatypePost } from '../../api/command/datatypes/IDatatypePost'
import { CommandException } from '../../api/command/exception/CommandException'
import { CommandInvalidTypeException } from '../../api/command/exception/CommandInvalidTypeException'
import { CommandNotEnoughArgumentsException } from '../../api/command/exception/CommandNotEnoughArgumentsException'
import { CommandTooManyArgumentsException } from '../../api/command/exception/CommandTooManyArgumentsException'
import type { ICommandManager } from '../../api/command/ICommandManager'
import { CommandArguments } from './CommandArguments'

function isDatatypeFor<T> (
  datatype: IDatatypeFor<T> | IDatatypePost<T, unknown>
): datatype is IDatatypeFor<T> {
  return typeof (datatype as Partial<IDatatypeFor<T>>).get === 'function'
}

function datatypeName (datatype: IDatatype): string {
  return (datatype.constructor as { name?: string } | undefined)?.name ?? 'Object'
}

export class ArgConsumer implements IArgConsumer {
  private readonly manager: ICommandManager
  private readonly context: IDatatypeContext
  private readonly args: ICommandArgument[]
  private readonly consumedArgs: ICommandArgument[]

  constructor (
    manager: ICommandManager,
    args: ICommandArgument[],
    consumed: ICommandArgument[] = []
  ) {
    this.manager = manager
    this.context = {
      getBaritone: () => this.manager.getBaritone(),
      getConsumer: () => this
    }
    this.args = [...args]
    this.consumedArgs = [...consumed]
  }

  getArgs (): ICommandArgument[] {
    return this.args
  }

  getConsumed (): ICommandArgument[] {
    return this.consumedArgs
  }

  has (num: number): boolean {
    return this.args.length >= num
  }

  hasAny (): boolean {
    return this.has(1)
  }

  hasAtMost (num: number): boolean {
    return this.args.length <= num
  }

  hasAtMostOne (): boolean {
    return this.hasAtMost(1)
  }

  hasExactly (num: number): boolean {
    return this.args.length === num
  }

  hasExactlyOne (): boolean {
    return this.hasExactly(1)
  }

  peek (index = 0): ICommandArgument {
    this.requireMin(index + 1)
    return this.args[index]!
  }

  is<T> (type: ArgType<T>, index = 0): boolean {
    // peek() throws CommandNotEnoughArgumentsException, which upstream propagates (only the
    // type-parsing failure turns into false).
    const arg = this.peek(index)
    try {
      arg.getAs(type)
      return true
    } catch {
      return false
    }
  }

  peekString (index = 0): string {
    return this.peek(index).getValue()
  }

  peekEnum<E> (enumClass: EnumLike<E>, index = 0): E {
    return this.peek(index).getEnum(enumClass)
  }

  peekEnumOrNull<E> (enumClass: EnumLike<E>, index = 0): E | null {
    try {
      return this.peekEnum(enumClass, index)
    } catch (e) {
      if (e instanceof CommandInvalidTypeException) {
        return null
      }
      throw e
    }
  }

  peekAs<T> (type: ArgType<T>, index = 0): T {
    return this.peek(index).getAs(type)
  }

  peekAsOrDefault<T> (type: ArgType<T>, def: T, index = 0): T {
    try {
      return this.peekAs(type, index)
    } catch (e) {
      if (e instanceof CommandInvalidTypeException) {
        return def
      }
      throw e
    }
  }

  peekAsOrNull<T> (type: ArgType<T>, index = 0): T | null {
    return this.peekAsOrDefault<T>(type, null as T, index)
  }

  peekDatatype<T> (datatype: IDatatypeFor<T>): T
  peekDatatype<T, O> (datatype: IDatatypePost<T, O>, original?: O | null): T
  peekDatatype<T, O> (
    datatype: IDatatypeFor<T> | IDatatypePost<T, O>,
    original: O | null = null
  ): T {
    const copy = this.copy()
    if (isDatatypeFor(datatype)) {
      return copy.getDatatypeFor(datatype)
    }
    return copy.getDatatypePost(datatype, original)
  }

  peekDatatypeOrNull<T> (datatype: IDatatypeFor<T>): T | null
  peekDatatypeOrNull<T, O> (datatype: IDatatypePost<T, O>, original?: O | null): T | null
  peekDatatypeOrNull<T, O> (
    datatype: IDatatypeFor<T> | IDatatypePost<T, O>,
    original: O | null = null
  ): T | null {
    const copy = this.copy()
    if (isDatatypeFor(datatype)) {
      return copy.getDatatypeForOrNull(datatype)
    }
    return copy.getDatatypePostOrNull(datatype, original)
  }

  peekDatatypePost<T, O> (datatype: IDatatypePost<T, O>, original: O | null): T {
    return this.copy().getDatatypePost(datatype, original)
  }

  peekDatatypePostOrDefault<T, O> (
    datatype: IDatatypePost<T, O>,
    original: O | null,
    def: T
  ): T {
    return this.copy().getDatatypePostOrDefault(datatype, original, def)
  }

  peekDatatypePostOrNull<T, O> (datatype: IDatatypePost<T, O>, original: O | null): T | null {
    return this.peekDatatypePostOrDefault(datatype, original, null as T)
  }

  peekDatatypeFor<T> (datatype: IDatatypeFor<T>): T {
    return this.copy().getDatatypeFor(datatype)
  }

  peekDatatypeForOrDefault<T> (datatype: IDatatypeFor<T>, def: T): T {
    return this.copy().getDatatypeForOrDefault(datatype, def)
  }

  peekDatatypeForOrNull<T> (datatype: IDatatypeFor<T>): T | null {
    return this.peekDatatypeForOrDefault(datatype, null as T)
  }

  get (): ICommandArgument {
    this.requireMin(1)
    const arg = this.args.shift()!
    this.consumedArgs.push(arg)
    return arg
  }

  getString (): string {
    return this.get().getValue()
  }

  getEnum<E> (enumClass: EnumLike<E>): E {
    return this.get().getEnum(enumClass)
  }

  getEnumOrDefault<E> (enumClass: EnumLike<E>, def: E): E {
    try {
      this.peekEnum(enumClass)
      return this.getEnum(enumClass)
    } catch (e) {
      if (e instanceof CommandInvalidTypeException) {
        return def
      }
      throw e
    }
  }

  getEnumOrNull<E> (enumClass: EnumLike<E>): E | null {
    return this.getEnumOrDefault(enumClass, null as E)
  }

  getAs<T> (type: ArgType<T>): T {
    return this.get().getAs(type)
  }

  getAsOrDefault<T> (type: ArgType<T>, def: T): T {
    try {
      const value = this.peek().getAs(type)
      this.get()
      return value
    } catch (e) {
      if (e instanceof CommandInvalidTypeException) {
        return def
      }
      throw e
    }
  }

  getAsOrNull<T> (type: ArgType<T>): T | null {
    return this.getAsOrDefault(type, null as T)
  }

  getDatatypePost<T, O> (datatype: IDatatypePost<T, O>, original: O | null): T {
    try {
      return datatype.apply(this.context, original)
    } catch (e) {
      if (this.manager.getBaritone().settings().verboseCommandExceptions.value) {
        console.error(e)
      }
      throw new CommandInvalidTypeException(
        this.hasAny() ? this.peek() : this.consumed(),
        datatypeName(datatype),
        e
      )
    }
  }

  getDatatypePostOrDefault<T, O> (
    datatype: IDatatypePost<T, O>,
    original: O | null,
    def: T
  ): T {
    const argsSnapshot = [...this.args]
    const consumedSnapshot = [...this.consumedArgs]
    try {
      return this.getDatatypePost(datatype, original)
    } catch {
      this.args.splice(0, this.args.length, ...argsSnapshot)
      this.consumedArgs.splice(0, this.consumedArgs.length, ...consumedSnapshot)
      return def
    }
  }

  getDatatypePostOrNull<T, O> (datatype: IDatatypePost<T, O>, original: O | null): T | null {
    return this.getDatatypePostOrDefault(datatype, original, null as T)
  }

  getDatatypeFor<T> (datatype: IDatatypeFor<T>): T {
    try {
      return datatype.get(this.context)
    } catch (e) {
      if (this.manager.getBaritone().settings().verboseCommandExceptions.value) {
        console.error(e)
      }
      throw new CommandInvalidTypeException(
        this.hasAny() ? this.peek() : this.consumed(),
        datatypeName(datatype),
        e
      )
    }
  }

  getDatatypeForOrDefault<T> (datatype: IDatatypeFor<T>, def: T): T {
    const argsSnapshot = [...this.args]
    const consumedSnapshot = [...this.consumedArgs]
    try {
      return this.getDatatypeFor(datatype)
    } catch {
      this.args.splice(0, this.args.length, ...argsSnapshot)
      this.consumedArgs.splice(0, this.consumedArgs.length, ...consumedSnapshot)
      return def
    }
  }

  getDatatypeForOrNull<T> (datatype: IDatatypeFor<T>): T | null {
    return this.getDatatypeForOrDefault(datatype, null as T)
  }

  tabCompleteDatatype (datatype: IDatatype): string[] {
    try {
      return datatype.tabComplete(this.context)
    } catch (e) {
      if (e instanceof CommandException) {
        return []
      }
      console.error(e)
      return []
    }
  }

  rawRest (): string {
    return this.args.length > 0 ? this.args[0]!.getRawRest() : ''
  }

  requireMin (min: number): void {
    if (this.args.length < min) {
      throw new CommandNotEnoughArgumentsException(min + this.consumedArgs.length)
    }
  }

  requireMax (max: number): void {
    if (this.args.length > max) {
      throw new CommandTooManyArgumentsException(max + this.consumedArgs.length)
    }
  }

  requireExactly (args: number): void {
    this.requireMin(args)
    this.requireMax(args)
  }

  hasConsumed (): boolean {
    return this.consumedArgs.length > 0
  }

  consumed (): ICommandArgument {
    return this.consumedArgs.length > 0
      ? this.consumedArgs[this.consumedArgs.length - 1]!
      : CommandArguments.unknown()
  }

  consumedString (): string {
    return this.consumed().getValue()
  }

  copy (): ArgConsumer {
    return new ArgConsumer(this.manager, this.args, this.consumedArgs)
  }
}
