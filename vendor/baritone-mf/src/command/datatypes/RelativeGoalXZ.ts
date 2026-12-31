// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/datatypes/RelativeGoalXZ.java

import type { IDatatypeContext } from '../../api/command/datatypes/IDatatypeContext'
import type { IDatatypePost } from '../../api/command/datatypes/IDatatypePost'
import { GoalXZ } from '../../api/pathing/goals'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import { Mth } from '../../utils/Mth'
import { RelativeCoordinate } from './RelativeCoordinate'

export class RelativeGoalXZ implements IDatatypePost<GoalXZ, BetterBlockPos | null> {
  static readonly INSTANCE = new RelativeGoalXZ()

  apply (ctx: IDatatypeContext, origin: BetterBlockPos | null): GoalXZ {
    const base = origin ?? BetterBlockPos.ORIGIN
    const consumer = ctx.getConsumer()
    return new GoalXZ(
      Mth.floor(consumer.getDatatypePost(RelativeCoordinate.INSTANCE, base.x)),
      Mth.floor(consumer.getDatatypePost(RelativeCoordinate.INSTANCE, base.z))
    )
  }

  tabComplete (ctx: IDatatypeContext): string[] {
    const consumer = ctx.getConsumer()
    if (consumer.hasAtMost(2)) {
      return consumer.tabCompleteDatatype(RelativeCoordinate.INSTANCE)
    }
    return []
  }
}
