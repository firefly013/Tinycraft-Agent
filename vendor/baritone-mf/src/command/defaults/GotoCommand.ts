// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/GotoCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { ForBlockOptionalMeta } from '../datatypes/ForBlockOptionalMeta'
import { RelativeCoordinate } from '../datatypes/RelativeCoordinate'
import { RelativeGoal } from '../datatypes/RelativeGoal'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import { Command } from '../Command'

export class GotoCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'goto')
  }

  execute (_label: string, args: IArgConsumer): void {
    // If we have a numeric first argument, then parse arguments as coordinates.
    // Note: There is no reason to want to go where you're already at so there
    // is no need to handle the case of empty arguments.
    if (args.peekDatatypeOrNull(RelativeCoordinate.INSTANCE) !== null) {
      args.requireMax(3)
      const origin = this.ctx.playerFeet()
      const goal = args.getDatatypePost(RelativeGoal.INSTANCE, origin)
      this.logDirect(`Going to: ${goal.toString()}`)
      this.baritone.getCustomGoalProcess().setGoalAndPath(goal)
      return
    }
    args.requireMax(1)
    const destination = args.getDatatypeFor(ForBlockOptionalMeta.INSTANCE)
    const getToBlockProcess = this.baritone.getGetToBlockProcess?.()
    if (getToBlockProcess === undefined) {
      throw new CommandInvalidStateException('GetToBlockProcess is not available')
    }
    getToBlockProcess.getToBlock(destination)
  }

  tabComplete (_label: string, args: IArgConsumer): string[] {
    // since it's either a goal or a block, I don't think we can tab complete properly?
    // so just tab complete for the block variant
    args.requireMax(1)
    return args.tabCompleteDatatype(ForBlockOptionalMeta.INSTANCE)
  }

  getShortDesc (): string {
    return 'Go to a coordinate or block'
  }

  getLongDesc (): string[] {
    return [
      'The goto command tells Baritone to head towards a given goal or block.',
      '',
      'Wherever a coordinate is expected, you can use ~ just like in regular Minecraft commands. Or, you can just use regular numbers.',
      '',
      'Usage:',
      '> goto <block> - Go to a block, wherever it is in the world',
      '> goto <y> - Go to a Y level',
      '> goto <x> <z> - Go to an X,Z position',
      '> goto <x> <y> <z> - Go to an X,Y,Z position'
    ]
  }
}
