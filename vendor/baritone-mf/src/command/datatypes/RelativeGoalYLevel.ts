// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/datatypes/RelativeGoalYLevel.java

import type { IDatatypeContext } from '../../api/command/datatypes/IDatatypeContext'
import type { IDatatypePost } from '../../api/command/datatypes/IDatatypePost'
import { GoalYLevel } from '../../api/pathing/goals'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import { Mth } from '../../utils/Mth'
import { RelativeCoordinate } from './RelativeCoordinate'

export class RelativeGoalYLevel implements IDatatypePost<GoalYLevel, BetterBlockPos | null> {
  static readonly INSTANCE = new RelativeGoalYLevel()

  apply (ctx: IDatatypeContext, origin: BetterBlockPos | null): GoalYLevel {
    const base = origin ?? BetterBlockPos.ORIGIN
    return new GoalYLevel(
      Mth.floor(ctx.getConsumer().getDatatypePost(RelativeCoordinate.INSTANCE, base.y))
    )
  }

  tabComplete (ctx: IDatatypeContext): string[] {
    const consumer = ctx.getConsumer()
    if (consumer.hasAtMost(1)) {
      return consumer.tabCompleteDatatype(RelativeCoordinate.INSTANCE)
    }
    return []
  }
}
