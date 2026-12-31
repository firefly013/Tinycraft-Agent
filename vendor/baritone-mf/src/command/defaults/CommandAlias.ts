// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/CommandAlias.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { Command } from '../Command'

export class CommandAlias extends Command {
  private readonly shortDesc: string
  readonly target: string

  constructor (
    baritone: IBaritoneCommandHost,
    names: readonly string[],
    shortDesc: string,
    target: string
  )
  constructor (
    baritone: IBaritoneCommandHost,
    name: string,
    shortDesc: string,
    target: string
  )
  constructor (
    baritone: IBaritoneCommandHost,
    namesOrName: readonly string[] | string,
    shortDesc: string,
    target: string
  ) {
    super(baritone, ...(typeof namesOrName === 'string' ? [namesOrName] : namesOrName))
    this.shortDesc = shortDesc
    this.target = target
  }

  execute (_label: string, args: IArgConsumer): void {
    this.baritone.getCommandManager().execute(`${this.target} ${args.rawRest()}`)
  }

  tabComplete (_label: string, args: IArgConsumer): string[] {
    return this.baritone.getCommandManager().tabComplete(`${this.target} ${args.rawRest()}`)
  }

  getShortDesc (): string {
    return this.shortDesc
  }

  getLongDesc (): string[] {
    return [`This command is an alias, for: ${this.target} ...`]
  }
}
