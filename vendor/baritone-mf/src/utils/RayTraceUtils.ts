// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/RayTraceUtils.java
//
// Adaptation: upstream `entity.level().clip(new ClipContext(start, end, Block.OUTLINE, Fluid.NONE, entity))`
// needs the world, which PlayerLike/EntityLike do not carry. Overloads are provided:
//   RayTraceUtils.rayTraceTowards(ctx, rotation, blockReachDistance, wouldSneak = false)
//   RayTraceUtils.rayTraceTowards(world, entity, rotation, blockReachDistance, wouldSneak = false)
//   RayTraceUtils.rayTraceTowards(entity, rotation, blockReachDistance, wouldSneak = false)
//     (the entity form resolves the world through optional level()/getLevel()/getWorld()/world members)
// `Pose.CROUCHING` is passed to getEyeHeight as the string 'crouching'.

import { Vec3 } from 'vec3'
import { RotationUtils } from './RotationUtils'
import type { IPlayerContext } from '../api/utils/IPlayerContext'
import type { Rotation } from '../api/utils/Rotation'
import type { HitResult } from '../api/utils/HitResult'
import type { WorldLike } from '../api/utils/WorldLike'

/** Minimal entity surface used by ray traces; satisfied by both PlayerLike and EntityLike. */
export interface RayTraceEntity {
  getX(): number
  getY(): number
  getZ(): number
  getEyePosition(partialTicks?: number): Vec3
  getEyeHeight(pose?: string): number
}

/** Entity that can also expose the world it lives in (optional upstream level() equivalent). */
export interface RayTraceEntityWithWorld extends RayTraceEntity {
  level?(): WorldLike
  getLevel?(): WorldLike
  getWorld?(): WorldLike
  world?: WorldLike
}

function worldOfEntity (entity: RayTraceEntityWithWorld): WorldLike {
  if (typeof entity.level === 'function') return entity.level()
  if (typeof entity.getLevel === 'function') return entity.getLevel()
  if (typeof entity.getWorld === 'function') return entity.getWorld()
  if (entity.world !== undefined) return entity.world
  throw new Error('RayTraceUtils.rayTraceTowards: entity does not expose its world; use the (ctx, ...) or (world, entity, ...) overload')
}

/**
 * @author Brady
 * @since 8/25/2018
 */
export class RayTraceUtils {
  private constructor () {}

  /**
   * Performs a block raytrace with the specified rotations. This should only be used when
   * any entity collisions can be ignored, because this method will not recognize if an
   * entity is in the way or not. The local player's block reach distance will be used.
   *
   * @param ctx                The player context to raytrace from
   * @param rotation           The rotation to raytrace towards
   * @param blockReachDistance The block reach distance of the entity
   * @param wouldSneak         Whether to use the crouching eye position
   * @return The calculated raytrace result
   */
  static rayTraceTowards (ctx: IPlayerContext, rotation: Rotation, blockReachDistance: number, wouldSneak?: boolean): HitResult
  static rayTraceTowards (world: WorldLike, entity: RayTraceEntity, rotation: Rotation, blockReachDistance: number, wouldSneak?: boolean): HitResult
  static rayTraceTowards (entity: RayTraceEntityWithWorld, rotation: Rotation, blockReachDistance: number, wouldSneak?: boolean): HitResult
  static rayTraceTowards (
    source: IPlayerContext | WorldLike | RayTraceEntityWithWorld,
    entityOrRotation: RayTraceEntity | Rotation,
    rotationOrReach: Rotation | number,
    blockReachDistanceOrSneak?: number | boolean,
    maybeWouldSneak?: boolean
  ): HitResult {
    let world: WorldLike
    let entity: RayTraceEntity
    let rotation: Rotation
    let blockReachDistance: number
    let wouldSneak: boolean
    const maybeContext = source as Partial<IPlayerContext>
    if (typeof maybeContext.player === 'function' && typeof maybeContext.world === 'function') {
      const ctx = source as IPlayerContext
      world = ctx.world()
      entity = ctx.player()
      rotation = entityOrRotation as Rotation
      blockReachDistance = rotationOrReach as number
      wouldSneak = typeof blockReachDistanceOrSneak === 'boolean' ? blockReachDistanceOrSneak : false
    } else if (typeof (source as Partial<RayTraceEntity>).getEyePosition === 'function') {
      // upstream entity-first form: the entity must expose its world
      entity = source as RayTraceEntityWithWorld
      world = worldOfEntity(entity)
      rotation = entityOrRotation as Rotation
      blockReachDistance = rotationOrReach as number
      wouldSneak = typeof blockReachDistanceOrSneak === 'boolean' ? blockReachDistanceOrSneak : false
    } else {
      world = source as WorldLike
      entity = entityOrRotation as RayTraceEntity
      rotation = rotationOrReach as Rotation
      blockReachDistance = blockReachDistanceOrSneak as number
      wouldSneak = maybeWouldSneak ?? false
    }

    const start = wouldSneak
      ? RayTraceUtils.inferSneakingEyePosition(entity)
      : entity.getEyePosition(1.0) // do whatever is correct

    const direction = RotationUtils.calcLookDirectionFromRotation(rotation)
    const end = start.offset(
      direction.x * blockReachDistance,
      direction.y * blockReachDistance,
      direction.z * blockReachDistance
    )
    return world.clip(start, end, { block: 'outline', fluid: 'none' })
  }

  static inferSneakingEyePosition (entity: RayTraceEntity): Vec3 {
    return new Vec3(entity.getX(), entity.getY() + entity.getEyeHeight('crouching'), entity.getZ())
  }
}
