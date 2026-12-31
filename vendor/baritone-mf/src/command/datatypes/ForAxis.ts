// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/datatypes/ForAxis.java

import type { IDatatypeContext } from '../../api/command/datatypes/IDatatypeContext'
import type { IDatatypeFor } from '../../api/command/datatypes/IDatatypeFor'
import { TabCompleteHelper } from '../../api/command/helpers/TabCompleteHelper'
import { Direction, type DirectionAxis } from '../../api/utils/Direction'

export class ForAxis implements IDatatypeFor<DirectionAxis> {
  static readonly INSTANCE = new ForAxis()

  get (ctx: IDatatypeContext): DirectionAxis {
    const upper = ctx.getConsumer().getString().toUpperCase()
    for (const axis of Direction.Axis.values()) {
      // Java Direction.Axis#valueOf matches the enum constant name (X, Y, Z).
      if (axis.name.toUpperCase() === upper) {
        return axis
      }
    }
    throw new Error(`No enum constant Direction.Axis.${upper}`)
  }

  tabComplete (ctx: IDatatypeContext): string[] {
    return new TabCompleteHelper()
      .append(Direction.Axis.values().map(axis => axis.getName().toLowerCase()))
      .filterPrefix(ctx.getConsumer().getString())
      .stream()
  }
}
