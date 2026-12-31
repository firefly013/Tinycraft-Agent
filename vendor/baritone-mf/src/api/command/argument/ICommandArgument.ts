// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/argument/ICommandArgument.java

import type { ArgType } from '../argparser/ArgType'

/** Mirrors a Java enum class: matched case-insensitively by constant name (and string value). */
export type EnumLike<E> = { readonly [key: string]: E }

export interface ICommandArgument {
  getIndex(): number

  getValue(): string

  getRawRest(): string

  getEnum<E>(enumClass: EnumLike<E>): E

  getAs<T>(type: ArgType<T>): T

  is<T>(type: ArgType<T>): boolean

  getAs<T, S>(type: ArgType<T>, stateType: ArgType<S>, state: S): T

  is<T, S>(type: ArgType<T>, stateType: ArgType<S>, state: S): boolean
}
