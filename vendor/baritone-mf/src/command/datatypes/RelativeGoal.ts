// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/datatypes/RelativeGoal.java

import type { IDatatypeContext } from '../../api/command/datatypes/IDatatypeContext'
import type { IDatatypePost } from '../../api/command/datatypes/IDatatypePost'
import { GoalBlock, type Goal } from '../../api/pathing/goals'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import { RelativeCoordinate } from './RelativeCoordinate'
import { RelativeGoalBlock } from './RelativeGoalBlock'
import { RelativeGoalXZ } from './RelativeGoalXZ'
import { RelativeGoalYLevel } from './RelativeGoalYLevel'

export class RelativeGoal implements IDatatypePost<Goal, BetterBlockPos | null> {
  static readonly INSTANCE = new RelativeGoal()

  apply (ctx: IDatatypeContext, origin: BetterBlockPos | null): Goal {
    const base = origin ?? BetterBlockPos.ORIGIN
    const consumer = ctx.getConsumer()

    const goalBlock = consumer.peekDatatypePostOrNull(RelativeGoalBlock.INSTANCE, base)
    if (goalBlock !== null) {
      return goalBlock
    }

    const goalXZ = consumer.peekDatatypePostOrNull(RelativeGoalXZ.INSTANCE, base)
    if (goalXZ !== null) {
      return goalXZ
    }

    const goalYLevel = consumer.peekDatatypePostOrNull(RelativeGoalYLevel.INSTANCE, base)
    if (goalYLevel !== null) {
      return goalYLevel
    }

    // when the user doesn't input anything, default to the origin
    return new GoalBlock(base)
  }

  tabComplete (ctx: IDatatypeContext): string[] {
    return ctx.getConsumer().tabCompleteDatatype(RelativeCoordinate.INSTANCE)
  }
}
