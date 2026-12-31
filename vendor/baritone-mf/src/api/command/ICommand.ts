// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/ICommand.java

import type { IArgConsumer } from './argument/IArgConsumer'

export interface ICommand {
  execute(label: string, args: IArgConsumer): void

  tabComplete(label: string, args: IArgConsumer): string[]

  getShortDesc(): string

  getLongDesc(): string[]

  getNames(): readonly string[]

  hiddenFromHelp(): boolean
}
