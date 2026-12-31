// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/ExploreCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import { GoalXZ } from '../../api/pathing/goals'
import { RelativeGoalXZ } from '../datatypes/RelativeGoalXZ'
import { Command } from '../Command'

export class ExploreCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'explore')
  }

  execute (_label: string, args: IArgConsumer): void {
    if (args.hasAny()) {
      args.requireExactly(2)
    } else {
      args.requireMax(0)
    }
    const goal = args.hasAny()
      ? args.getDatatypePost(RelativeGoalXZ.INSTANCE, this.ctx.playerFeet())
      : new GoalXZ(this.ctx.playerFeet())
    const exploreProcess = this.baritone.getExploreProcess?.()
    if (exploreProcess === undefined) {
      throw new CommandInvalidStateException('ExploreProcess is not available')
    }
    exploreProcess.explore(goal.getX(), goal.getZ())
    this.logDirect(`Exploring from ${goal.toString()}`)
  }

  tabComplete (_label: string, args: IArgConsumer): string[] {
    if (args.hasAtMost(2)) {
      return args.tabCompleteDatatype(RelativeGoalXZ.INSTANCE)
    }
    return []
  }

  getShortDesc (): string {
    return 'Explore things'
  }

  getLongDesc (): string[] {
    return [
      'Tell Baritone to explore chunks it does not have cached yet by distance.',
      'If you used explorefilter before this, it will be applied.',
      '',
      'Usage:',
      '> explore - Explore from your current position.',
      '> explore <x> <z> - Explore from the specified X and Z position.'
    ]
  }
}
