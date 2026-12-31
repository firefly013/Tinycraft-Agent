// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/datatypes/NearbyPlayer.java

import type { IDatatypeContext } from '../../api/command/datatypes/IDatatypeContext'
import type { IDatatypeFor } from '../../api/command/datatypes/IDatatypeFor'
import { TabCompleteHelper } from '../../api/command/helpers/TabCompleteHelper'
import type { EntityLike } from '../../api/utils/EntityLike'

export function isPlayerEntity (entity: EntityLike): boolean {
  return entity.getType?.() === 'minecraft:player'
}

interface WorldWithPlayers {
  players?: () => Iterable<EntityLike>
}

function getPlayers (ctx: IDatatypeContext): EntityLike[] {
  const context = ctx.getBaritone().getPlayerContext()
  let fromEntities: EntityLike[] = []
  try {
    fromEntities = [...context.entities()].filter(isPlayerEntity)
  } catch (ignored) {
    // intentional: partial contexts may leave entities() unimplemented; world().players() below
    // mirrors the upstream NearbyPlayer path and is tried next.
  }
  if (fromEntities.length > 0) {
    return fromEntities
  }
  try {
    const world = context.world() as unknown as WorldWithPlayers
    if (typeof world.players === 'function') {
      return [...world.players()]
    }
  } catch (ignored) {
    // intentional: same partial-context case as above; fall back to the empty entities result.
  }
  return fromEntities
}

export class NearbyPlayer implements IDatatypeFor<EntityLike | null> {
  static readonly INSTANCE = new NearbyPlayer()

  get (ctx: IDatatypeContext): EntityLike | null {
    const username = ctx.getConsumer().getString()
    return getPlayers(ctx).find(player =>
      player.getName().toLowerCase() === username.toLowerCase()
    ) ?? null
  }

  tabComplete (ctx: IDatatypeContext): string[] {
    return new TabCompleteHelper()
      .append(getPlayers(ctx).map(player => player.getName()))
      .filterPrefix(ctx.getConsumer().getString())
      .sortAlphabetically()
      .stream()
  }
}
