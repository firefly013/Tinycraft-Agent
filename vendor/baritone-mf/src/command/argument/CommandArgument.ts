// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/argument/CommandArgument.java

import type { ArgType } from '../../api/command/argparser/ArgType'
import type { EnumLike, ICommandArgument } from '../../api/command/argument/ICommandArgument'
import { CommandInvalidTypeException } from '../../api/command/exception/CommandInvalidTypeException'
import { ArgParserManager } from '../argparser/ArgParserManager'

export class CommandArgument implements ICommandArgument {
  private readonly index: number
  private readonly value: string
  private readonly rawRest: string

  constructor (index: number, value: string, rawRest: string) {
    this.index = index
    this.value = value
    this.rawRest = rawRest
  }

  getIndex (): number {
    return this.index
  }

  getValue (): string {
    return this.value
  }

  getRawRest (): string {
    return this.rawRest
  }

  getEnum<E> (enumClass: EnumLike<E>): E {
    const target = this.value.toLowerCase()
    for (const key of Object.keys(enumClass)) {
      if (key === 'name' || /^\d+$/.test(key)) {
        continue
      }
      const member = enumClass[key]
      if (member === undefined) {
        continue
      }
      if (key.toLowerCase() === target) {
        return member
      }
      if (typeof member === 'string' && member.toLowerCase() === target) {
        return member
      }
    }
    const enumName = (enumClass as { name?: unknown }).name
    throw new CommandInvalidTypeException(this, typeof enumName === 'string' ? enumName : 'enum')
  }

  getAs<T> (type: ArgType<T>): T
  getAs<T, S> (type: ArgType<T>, stateType: ArgType<S>, state: S): T
  getAs<T, S> (type: ArgType<T>, stateType?: ArgType<S>, state?: S): T {
    if (stateType !== undefined) {
      return ArgParserManager.INSTANCE.parseStated(type, stateType, this, state as S)
    }
    return ArgParserManager.INSTANCE.parseStateless(type, this)
  }

  is<T> (type: ArgType<T>): boolean
  is<T, S> (type: ArgType<T>, stateType: ArgType<S>, state: S): boolean
  is<T, S> (type: ArgType<T>, stateType?: ArgType<S>, state?: S): boolean {
    try {
      if (stateType !== undefined) {
        this.getAs(type, stateType, state as S)
      } else {
        this.getAs(type)
      }
      return true
    } catch {
      return false
    }
  }
}
