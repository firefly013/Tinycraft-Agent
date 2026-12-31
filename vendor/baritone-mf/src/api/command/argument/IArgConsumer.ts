// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/argument/IArgConsumer.java

import type { ArgType } from '../argparser/ArgType'
import type { IDatatype } from '../datatypes/IDatatype'
import type { IDatatypeFor } from '../datatypes/IDatatypeFor'
import type { IDatatypePost } from '../datatypes/IDatatypePost'
import type { EnumLike, ICommandArgument } from './ICommandArgument'

export interface IArgConsumer {
  getArgs(): ICommandArgument[]

  getConsumed(): ICommandArgument[]

  has(num: number): boolean

  hasAny(): boolean

  hasAtMost(num: number): boolean

  hasAtMostOne(): boolean

  hasExactly(num: number): boolean

  hasExactlyOne(): boolean

  peek(index?: number): ICommandArgument

  is<T>(type: ArgType<T>, index?: number): boolean

  peekString(index?: number): string

  peekEnum<E>(enumClass: EnumLike<E>, index?: number): E

  peekEnumOrNull<E>(enumClass: EnumLike<E>, index?: number): E | null

  peekAs<T>(type: ArgType<T>, index?: number): T

  peekAsOrDefault<T>(type: ArgType<T>, def: T, index?: number): T

  peekAsOrNull<T>(type: ArgType<T>, index?: number): T | null

  peekDatatype<T>(datatype: IDatatypeFor<T>): T

  peekDatatype<T, O>(datatype: IDatatypePost<T, O>, original?: O | null): T

  peekDatatypeOrNull<T>(datatype: IDatatypeFor<T>): T | null

  peekDatatypeOrNull<T, O>(datatype: IDatatypePost<T, O>, original?: O | null): T | null

  peekDatatypePost<T, O>(datatype: IDatatypePost<T, O>, original: O | null): T

  peekDatatypePostOrDefault<T, O>(datatype: IDatatypePost<T, O>, original: O | null, def: T): T

  peekDatatypePostOrNull<T, O>(datatype: IDatatypePost<T, O>, original: O | null): T | null

  peekDatatypeFor<T>(datatype: IDatatypeFor<T>): T

  peekDatatypeForOrDefault<T>(datatype: IDatatypeFor<T>, def: T): T

  peekDatatypeForOrNull<T>(datatype: IDatatypeFor<T>): T | null

  get(): ICommandArgument

  getString(): string

  getEnum<E>(enumClass: EnumLike<E>): E

  getEnumOrDefault<E>(enumClass: EnumLike<E>, def: E): E

  getEnumOrNull<E>(enumClass: EnumLike<E>): E | null

  getAs<T>(type: ArgType<T>): T

  getAsOrDefault<T>(type: ArgType<T>, def: T): T

  getAsOrNull<T>(type: ArgType<T>): T | null

  getDatatypePost<T, O>(datatype: IDatatypePost<T, O>, original: O | null): T

  getDatatypePostOrDefault<T, O>(datatype: IDatatypePost<T, O>, original: O | null, def: T): T

  getDatatypePostOrNull<T, O>(datatype: IDatatypePost<T, O>, original: O | null): T | null

  getDatatypeFor<T>(datatype: IDatatypeFor<T>): T

  getDatatypeForOrDefault<T>(datatype: IDatatypeFor<T>, def: T): T

  getDatatypeForOrNull<T>(datatype: IDatatypeFor<T>): T | null

  tabCompleteDatatype(datatype: IDatatype): string[]

  rawRest(): string

  requireMin(min: number): void

  requireMax(max: number): void

  requireExactly(args: number): void

  hasConsumed(): boolean

  consumed(): ICommandArgument

  consumedString(): string

  copy(): IArgConsumer
}
