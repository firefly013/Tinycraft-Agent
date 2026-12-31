// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/VecUtils.java
//
// Optional<Rotation> etc. are not used here; entity helpers accept both EntityLike (position
// property) and PlayerLike (position() method) because PlayerLike and EntityLike are separate
// minimal interfaces in this port.

import { Vec3 } from 'vec3'
import { BlockPos } from '../api/utils/BlockPos'
import { BetterBlockPos } from '../api/utils/BetterBlockPos'
import { isBaseFireBlock } from './BlockSemantics'
import type { EntityLike } from '../api/utils/EntityLike'
import type { PlayerLike } from '../api/utils/PlayerLike'
import type { WorldLike } from '../api/utils/WorldLike'

type Positioned = EntityLike | PlayerLike | { position: Vec3 } | { position(): Vec3 }

function positionOf (entity: Positioned): Vec3 {
  const value = (entity as { position: unknown }).position
  return typeof value === 'function' ? (value as () => Vec3).call(entity) : value as Vec3
}

/**
 * @author Brady
 * @since 10/13/2018
 */
export class VecUtils {
  private constructor () {}

  /**
   * Calculates the center of the block at the specified position's bounding box
   *
   * @param world The world that the block is in, used to provide the bounding box
   * @param pos   The block position
   * @return The center of the block's bounding box
   * @see #getBlockPosCenter(BlockPos)
   */
  static calculateBlockCenter (world: WorldLike, pos: BlockPos): Vec3 {
    // Prevent BetterBlockPos from leaking into Minecraft's block entity map
    if (pos instanceof BetterBlockPos) {
      pos = new BlockPos(pos.getX(), pos.getY(), pos.getZ())
    }
    const state = world.getBlockState(pos)
    const shape = state.getShapes()
    if (shape.length === 0) {
      return VecUtils.getBlockPosCenter(pos)
    }
    // VoxelShape#min / #max take the union bounds of every box in the shape.
    let minX = Number.POSITIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let minZ = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY
    let maxZ = Number.NEGATIVE_INFINITY
    for (const box of shape) {
      if (box.length !== 6) {
        throw new Error(`Invalid shape box ${state} ${pos} ${JSON.stringify(shape)}`)
      }
      minX = Math.min(minX, box[0]!, box[3]!)
      minY = Math.min(minY, box[1]!, box[4]!)
      minZ = Math.min(minZ, box[2]!, box[5]!)
      maxX = Math.max(maxX, box[0]!, box[3]!)
      maxY = Math.max(maxY, box[1]!, box[4]!)
      maxZ = Math.max(maxZ, box[2]!, box[5]!)
    }
    let xDiff = (minX + maxX) / 2
    let yDiff = (minY + maxY) / 2
    let zDiff = (minZ + maxZ) / 2
    if (Number.isNaN(xDiff) || Number.isNaN(yDiff) || Number.isNaN(zDiff)) {
      throw new Error(`IllegalStateException: ${state.getName()}#${state.stateId} ${pos} ${JSON.stringify(shape)}`)
    }
    if (isBaseFireBlock(state)) { // look at bottom of fire when putting it out
      yDiff = 0
    }
    return new Vec3(
      pos.getX() + xDiff,
      pos.getY() + yDiff,
      pos.getZ() + zDiff
    )
  }

  /**
   * Gets the assumed center position of the given block position.
   * This is done by adding 0.5 to the X, Y, and Z axes.
   *
   * @param pos The block position
   * @return The assumed center of the position
   * @see #calculateBlockCenter(WorldLike, BlockPos)
   */
  static getBlockPosCenter (pos: BlockPos): Vec3 {
    return new Vec3(pos.getX() + 0.5, pos.getY() + 0.5, pos.getZ() + 0.5)
  }

  /**
   * Gets the distance from the specified position to the assumed center of the specified block position.
   *
   * @param pos The block position
   * @param x   The x pos
   * @param y   The y pos
   * @param z   The z pos
   * @return The distance from the assumed block center to the position
   * @see #getBlockPosCenter(BlockPos)
   */
  static distanceToCenter (pos: BlockPos, x: number, y: number, z: number): number {
    const xdiff = pos.getX() + 0.5 - x
    const ydiff = pos.getY() + 0.5 - y
    const zdiff = pos.getZ() + 0.5 - z
    return Math.sqrt(xdiff * xdiff + ydiff * ydiff + zdiff * zdiff)
  }

  /**
   * Gets the distance from the specified entity's position to the assumed
   * center of the specified block position.
   *
   * @param entity The entity
   * @param pos    The block position
   * @return The distance from the entity to the block's assumed center
   * @see #getBlockPosCenter(BlockPos)
   */
  static entityDistanceToCenter (entity: Positioned, pos: BlockPos): number {
    const position = positionOf(entity)
    return VecUtils.distanceToCenter(pos, position.x, position.y, position.z)
  }

  /**
   * Gets the distance from the specified entity's position to the assumed
   * center of the specified block position, ignoring the Y axis.
   *
   * @param entity The entity
   * @param pos    The block position
   * @return The horizontal distance from the entity to the block's assumed center
   * @see #getBlockPosCenter(BlockPos)
   */
  static entityFlatDistanceToCenter (entity: Positioned, pos: BlockPos): number {
    const position = positionOf(entity)
    return VecUtils.distanceToCenter(pos, position.x, pos.getY() + 0.5, position.z)
  }
}
