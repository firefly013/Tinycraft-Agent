// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/MineCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { ArgType } from '../../api/command/argparser/ArgType'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import { BlockOptionalMeta } from '../../api/utils/BlockOptionalMeta'
import { BlockOptionalMetaLookup } from '../../api/utils/BlockOptionalMetaLookup'
import { ForBlockOptionalMeta } from '../datatypes/ForBlockOptionalMeta'
import { Command } from '../Command'

export class MineCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'mine')
  }

  execute (_label: string, args: IArgConsumer): void {
    const quantity = args.getAsOrDefault(ArgType.Integer, 0)
    args.requireMin(1)
    const boms: BlockOptionalMeta[] = []
    while (args.hasAny()) {
      boms.push(args.getDatatypeFor(ForBlockOptionalMeta.INSTANCE))
    }
    const mineProcess = this.baritone.getMineProcess?.()
    if (mineProcess === undefined) {
      throw new CommandInvalidStateException('MineProcess is not available')
    }
    this.baritone.getWorldScanner?.()?.repack(this.ctx)
    this.logDirect(`Mining [${boms.map(bom => bom.toString()).join(', ')}]`)
    mineProcess.mine(
      quantity,
      new BlockOptionalMetaLookup(boms, this.baritone.settings().mineDropsConsiderSilkTouch.value)
    )
  }

  tabComplete (_label: string, args: IArgConsumer): string[] {
    args.getAsOrDefault(ArgType.Integer, 0)
    while (args.has(2)) {
      args.getDatatypeFor(ForBlockOptionalMeta.INSTANCE)
    }
    return args.tabCompleteDatatype(ForBlockOptionalMeta.INSTANCE)
  }

  getShortDesc (): string {
    return 'Mine some blocks'
  }

  getLongDesc (): string[] {
    return [
      'The mine command allows you to tell Baritone to search for and mine individual blocks.',
      '',
      'The specified blocks can be ores, or any other block.',
      '',
      'Also see the legitMine settings (see #set l legitMine).',
      '',
      'Usage:',
      '> mine <blocks...> - Mine blocks.',
      '> mine <n> <blocks...> - Mine blocks until you have n of their drops.',
      '',
      'Examples:',
      '> mine diamond_ore deepslate_diamond_ore - Mines all diamonds it can find.',
      '> mine 64 diamond_ore - Mines diamond ore until you have 5 diamonds.'
    ]
  }
}
