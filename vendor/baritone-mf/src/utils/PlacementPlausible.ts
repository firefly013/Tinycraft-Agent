// Ported from Baritone (LGPL-3.0): BuilderProcess#placementPlausible
//
// Upstream:
//   VoxelShape voxelshape = state.getCollisionShape(ctx.world(), pos);
//   return voxelshape.isEmpty() || ctx.world().isUnobstructed(null, voxelshape.move(pos.getX(), pos.getY(), pos.getZ()));
// EntityGetter#isUnobstructed checks alive, non-spectator entities whose bounding box overlaps
// the shape. Used by BackfillProcess while BuilderProcess (Phase 3) is not wired yet.

import { AABB } from '../api/utils/AABB'
import type { BlockPos } from '../api/utils/BlockPos'
import type { IPlayerContext } from '../api/utils/IPlayerContext'
import type { EntityLike } from '../api/utils/EntityLike'
import type { PlayerLike } from '../api/utils/PlayerLike'
import type { BlockState } from './BlockState'
import { entityBlocksBuilding, entityIsAlive, entityIsSpectator } from './EntityUtils'

function obstructs (entity: EntityLike | PlayerLike, box: AABB): boolean {
  if (entityIsSpectator(entity)) {
    return false
  }
  if (!entityIsAlive(entity)) {
    return false
  }
  // EntityGetter#isUnobstructed only considers entities with blocksBuilding set (living
  // entities; dropped items, arrows, boats, XP orbs and marker armor stands do not obstruct)
  if (!entityBlocksBuilding(entity)) {
    return false
  }
  return entity.getBoundingBox().intersects(box)
}

export function placementPlausible (ctx: IPlayerContext, pos: BlockPos, state: BlockState): boolean {
  const shapes = state.getShapes()
  if (shapes.length === 0) {
    return true
  }
  const player = ctx.player()
  const entities = [...ctx.entities()]
  for (const shape of shapes) {
    if (shape.length !== 6) {
      throw new Error(`Invalid voxel shape box ${JSON.stringify(shape)}`)
    }
    const box = new AABB(
      pos.x + shape[0]!,
      pos.y + shape[1]!,
      pos.z + shape[2]!,
      pos.x + shape[3]!,
      pos.y + shape[4]!,
      pos.z + shape[5]!
    )
    if (obstructs(player, box)) {
      return false
    }
    for (const entity of entities) {
      if (obstructs(entity, box)) {
        return false
      }
    }
  }
  return true
}
