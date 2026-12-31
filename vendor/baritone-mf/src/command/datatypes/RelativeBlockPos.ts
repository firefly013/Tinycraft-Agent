// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/datatypes/RelativeBlockPos.java

import type { IDatatypeContext } from '../../api/command/datatypes/IDatatypeContext'
import type { IDatatypePost } from '../../api/command/datatypes/IDatatypePost'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import { RelativeCoordinate } from './RelativeCoordinate'

export class RelativeBlockPos implements IDatatypePost<BetterBlockPos, BetterBlockPos | null> {
  static readonly INSTANCE = new RelativeBlockPos()

  apply (ctx: IDatatypeContext, origin: BetterBlockPos | null): BetterBlockPos {
    const base = origin ?? BetterBlockPos.ORIGIN
    const consumer = ctx.getConsumer()
    return new BetterBlockPos(
      consumer.getDatatypePost(RelativeCoordinate.INSTANCE, base.x),
      consumer.getDatatypePost(RelativeCoordinate.INSTANCE, base.y),
      consumer.getDatatypePost(RelativeCoordinate.INSTANCE, base.z)
    )
  }

  tabComplete (ctx: IDatatypeContext): string[] {
    const consumer = ctx.getConsumer()
    if (consumer.hasAny() && !consumer.has(4)) {
      while (consumer.has(2)) {
        if (consumer.peekDatatypeOrNull(RelativeCoordinate.INSTANCE) === null) {
          break
        }
        consumer.get()
      }
      return consumer.tabCompleteDatatype(RelativeCoordinate.INSTANCE)
    }
    return []
  }
}
