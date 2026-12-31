// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/manager/CommandManager.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { ICommand } from '../../api/command/ICommand'
import type { ICommandManager } from '../../api/command/ICommandManager'
import type { ICommandArgument } from '../../api/command/argument/ICommandArgument'
import { CommandException } from '../../api/command/exception/CommandException'
import { CommandUnhandledException } from '../../api/command/exception/CommandUnhandledException'
import type { ICommandException } from '../../api/command/exception/ICommandException'
import { TabCompleteHelper } from '../../api/command/helpers/TabCompleteHelper'
import { ArgConsumer } from '../argument/ArgConsumer'
import { CommandArgument } from '../argument/CommandArgument'
import { CommandArguments } from '../argument/CommandArguments'
import { DefaultCommands } from '../defaults/DefaultCommands'

import { Registry } from '../registry/Registry'

const WHITESPACE = /[\t\n\u000B\f\r ]/

function expandCommand (string: string, preserveEmptyLast = false): [string, ICommandArgument[]] {
  const firstWhitespace = WHITESPACE.exec(string)
  const label = firstWhitespace === null ? string : string.substring(0, firstWhitespace.index)
  const rest = string.substring(label.length)
  // CommandArguments.from splits the remainder with the same \S+ semantics as upstream.
  const args = CommandArguments.from(rest, preserveEmptyLast)
  return [label, args]
}

function isCommandException (value: unknown): value is ICommandException {
  if (value instanceof CommandException || value instanceof CommandUnhandledException) {
    return true
  }
  // Upstream does t instanceof ICommandException; match custom implementations by shape.
  return typeof value === 'object' && value !== null &&
    typeof (value as ICommandException).getMessage === 'function' &&
    typeof (value as ICommandException).handle === 'function'
}

/**
 * The default, internal implementation of {@link ICommandManager}
 */
export class CommandManager implements ICommandManager {
  private readonly registry = new Registry<ICommand>()
  private readonly baritone: IBaritoneCommandHost

  constructor (baritone: IBaritoneCommandHost) {
    this.baritone = baritone
    for (const command of DefaultCommands.createAll(baritone)) {
      this.registry.register(command)
    }
  }

  getBaritone (): IBaritoneCommandHost {
    return this.baritone
  }

  getRegistry (): Registry<ICommand> {
    return this.registry
  }

  getCommand (name: string): ICommand | null {
    const lower = name.toLowerCase()
    for (const command of this.registry.entries) {
      if (command.getNames().includes(lower)) {
        return command
      }
    }
    return null
  }

  execute (input: string): ICommand | null {
    if (input.trim() === '') {
      return null
    }
    const settings = this.baritone.settings()
    let text = input
    let [label, args] = expandCommand(text)
    if (
      this.getCommand(label) === null &&
      settings.prefixControl.value &&
      settings.prefix.value.length > 0 &&
      text.startsWith(settings.prefix.value)
    ) {
      text = text.slice(settings.prefix.value.length)
      ;[label, args] = expandCommand(text)
    }
    return this.dispatch(label, args)
  }

  executeArgs (args: readonly string[]): ICommand | null {
    if (args.length === 0) {
      return null
    }
    let [label = '', ...rest] = args
    const settings = this.baritone.settings()
    if (
      this.getCommand(label) === null &&
      settings.prefixControl.value &&
      settings.prefix.value.length > 0 &&
      label.startsWith(settings.prefix.value)
    ) {
      label = label.slice(settings.prefix.value.length)
    }
    const commandArguments = rest.map(
      (value, index) => new CommandArgument(index, value, rest.slice(index).join(' '))
    )
    return this.dispatch(label, commandArguments)
  }

  executeExpanded (label: string, args: ICommandArgument[]): ICommand | null {
    return this.dispatch(label, args)
  }

  tabComplete (prefix: string): string[] {
    const settings = this.baritone.settings()
    let text = prefix
    const [rawLabel] = expandCommand(prefix)
    if (
      this.getCommand(rawLabel) === null &&
      settings.prefixControl.value &&
      settings.prefix.value.length > 0 &&
      prefix.startsWith(settings.prefix.value)
    ) {
      text = prefix.slice(settings.prefix.value.length)
    }
    const [label, args] = expandCommand(text, true)
    if (args.length === 0) {
      return new TabCompleteHelper()
        .addCommands(this)
        .filterPrefix(label)
        .stream()
    }
    return this.tabCompleteExpanded(label, args)
  }

  tabCompleteExpanded (label: string, args: ICommandArgument[]): string[] {
    const command = this.getCommand(label)
    if (command === null) {
      return []
    }
    const consumer = new ArgConsumer(this, args)
    try {
      return command.tabComplete(label, consumer)
    } catch (e) {
      if (e instanceof CommandException) {
        return []
      }
      console.error(e)
      return []
    }
  }

  private dispatch (label: string, args: ICommandArgument[]): ICommand | null {
    const command = this.getCommand(label)
    const consumer = new ArgConsumer(this, args)
    if (command === null) {
      // Upstream CommandManager#execute silently returns null for unknown labels; chat prefix
      // handlers (ExampleBaritoneControl) log CommandNotFoundException themselves.
      return null
    }
    try {
      command.execute(label, consumer)
    } catch (t) {
      const exception: ICommandException = isCommandException(t)
        ? t
        : new CommandUnhandledException(t)
      exception.handle(command, consumer.getArgs(), this.baritone)
    }
    return command
  }

  static expand (string: string, preserveEmptyLast = false): [string, ICommandArgument[]] {
    return expandCommand(string, preserveEmptyLast)
  }
}
