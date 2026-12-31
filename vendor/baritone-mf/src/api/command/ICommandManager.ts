// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/manager/ICommandManager.java

import type { Registry } from '../../command/registry/Registry'
import type { IBaritoneCommandHost } from './IBaritoneCommandHost'
import type { ICommand } from './ICommand'
import type { ICommandArgument } from './argument/ICommandArgument'

export interface ICommandManager {
  getBaritone(): IBaritoneCommandHost

  getRegistry(): Registry<ICommand>

  getCommand(name: string): ICommand | null

  execute(input: string): ICommand | null

  executeArgs(args: readonly string[]): ICommand | null

  executeExpanded(label: string, args: ICommandArgument[]): ICommand | null

  tabComplete(prefix: string): string[]

  tabCompleteExpanded(label: string, args: ICommandArgument[]): string[]
}
