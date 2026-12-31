// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/datatypes/RelativeGoalBlock.java

import type { IDatatypeContext } from '../../api/command/datatypes/IDatatypeContext'
import type { IDatatypePost } from '../../api/command/datatypes/IDatatypePost'
import { GoalBlock } from '../../api/pathing/goals'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import { Mth } from '../../utils/Mth'
import { RelativeCoordinate } from './RelativeCoordinate'

export class RelativeGoalBlock implements IDatatypePost<GoalBlock, BetterBlockPos | null> {
  static readonly INSTANCE = new RelativeGoalBlock()

  apply (ctx: IDatatypeContext, origin: BetterBlockPos | null): GoalBlock {
    const base = origin ?? BetterBlockPos.ORIGIN
    const consumer = ctx.getConsumer()
    return new GoalBlock(
      Mth.floor(consumer.getDatatypePost(RelativeCoordinate.INSTANCE, base.x)),
      Mth.floor(consumer.getDatatypePost(RelativeCoordinate.INSTANCE, base.y)),
      Mth.floor(consumer.getDatatypePost(RelativeCoordinate.INSTANCE, base.z))
    )
  }

  tabComplete (ctx: IDatatypeContext): string[] {
    const consumer = ctx.getConsumer()
    if (consumer.hasAtMost(3)) {
      return consumer.tabCompleteDatatype(RelativeCoordinate.INSTANCE)
    }
    return []
  }
}
