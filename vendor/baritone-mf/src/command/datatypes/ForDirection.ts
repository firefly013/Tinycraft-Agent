// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/datatypes/ForDirection.java

import type { IDatatypeContext } from '../../api/command/datatypes/IDatatypeContext'
import type { IDatatypeFor } from '../../api/command/datatypes/IDatatypeFor'
import { TabCompleteHelper } from '../../api/command/helpers/TabCompleteHelper'
import { Direction } from '../../api/utils/Direction'

export class ForDirection implements IDatatypeFor<Direction> {
  static readonly INSTANCE = new ForDirection()

  get (ctx: IDatatypeContext): Direction {
    return Direction.valueOf(ctx.getConsumer().getString().toUpperCase())
  }

  tabComplete (ctx: IDatatypeContext): string[] {
    return new TabCompleteHelper()
      .append(Direction.values().map(direction => direction.getName().toLowerCase()))
      .filterPrefix(ctx.getConsumer().getString())
      .stream()
  }
}
