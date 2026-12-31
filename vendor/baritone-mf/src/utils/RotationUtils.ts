// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/RotationUtils.java
//
// Adaptations:
// - Optional<Rotation> is represented as Rotation | null.
// - BaritoneAPI.getSettings() is per-bot: settings come from ctx.settings?.(); when a context
//   does not expose settings, a fresh default Settings instance supplies upstream defaults.
// - staysOnBlock obtains the look behavior's aim processor through an optional
//   `aimProcessor?(): IAimProcessor` method on the context (upstream looks it up through
//   BaritoneAPI.getProvider().getBaritoneForPlayer(player).getLookBehavior().getAimProcessor()).
//   When absent, peekRotation is the identity.
// - The deprecated LocalPlayer/Entity overloads that resolve a context through BaritoneAPI's
//   provider are omitted; use the IPlayerContext overloads.

import { Vec3 } from 'vec3'
import { BlockPos } from '../api/utils/BlockPos'
import { BetterBlockPos } from '../api/utils/BetterBlockPos'
import { Direction } from '../api/utils/Direction'
import { Rotation } from '../api/utils/Rotation'
import { BlockHitResult, HitResultType } from '../api/utils/HitResult'
import { Settings } from '../api/Settings'
import { RayTraceUtils } from './RayTraceUtils'
import { VecUtils } from './VecUtils'
import { isBaseFireBlock } from './BlockSemantics'
import type { IPlayerContext } from '../api/utils/IPlayerContext'
import type { IAimProcessor } from '../api/behavior/look/IAimProcessor'

interface ContextWithAimProcessor extends IPlayerContext {
  aimProcessor?(): IAimProcessor
}

function settingsFor (ctx: IPlayerContext): Settings {
  return ctx.settings?.() ?? new Settings()
}

function peekRotation (ctx: IPlayerContext, rotation: Rotation): Rotation {
  const provider = ctx as ContextWithAimProcessor
  if (typeof provider.aimProcessor === 'function') {
    return provider.aimProcessor().peekRotation(rotation)
  }
  return rotation
}

/**
 * @author Brady
 * @since 9/25/2018
 */
export class RotationUtils {
  /**
   * Constant that a degree value is multiplied by to get the equivalent radian value
   */
  static readonly DEG_TO_RAD = Math.PI / 180.0
  static readonly DEG_TO_RAD_F = Math.PI / 180.0

  /**
   * Constant that a radian value is multiplied by to get the equivalent degree value
   */
  static readonly RAD_TO_DEG = 180.0 / Math.PI
  static readonly RAD_TO_DEG_F = 180.0 / Math.PI

  /**
   * Offsets from the root block position to the center of each side.
   */
  private static readonly BLOCK_SIDE_MULTIPLIERS: readonly Vec3[] = [
    new Vec3(0.5, 0, 0.5), // Down
    new Vec3(0.5, 1, 0.5), // Up
    new Vec3(0.5, 0.5, 0), // North
    new Vec3(0.5, 0.5, 1), // South
    new Vec3(0, 0.5, 0.5), // West
    new Vec3(1, 0.5, 0.5) // East
  ]

  private constructor () {}

  /**
   * Calculates the rotation from BlockPos<sub>dest</sub> to BlockPos<sub>orig</sub>
   *
   * @param orig The origin position
   * @param dest The destination position
   * @return The rotation from the origin to the destination
   */
  static calcRotationFromCoords (orig: BlockPos, dest: BlockPos): Rotation {
    return RotationUtils.calcRotationFromVec3d(
      new Vec3(orig.getX(), orig.getY(), orig.getZ()),
      new Vec3(dest.getX(), dest.getY(), dest.getZ())
    )
  }

  /**
   * Wraps the target angles to a relative value from the current angles. This is done by
   * subtracting the current from the target, normalizing it, and then adding the current
   * angles back to it.
   *
   * @param current The current angles
   * @param target  The target angles
   * @return The wrapped angles
   */
  static wrapAnglesToRelative (current: Rotation, target: Rotation): Rotation {
    if (current.yawIsReallyClose(target)) {
      return new Rotation(current.getYaw(), target.getPitch())
    }
    return target.subtract(current).normalize().add(current)
  }

  /**
   * Calculates the rotation from Vec<sub>dest</sub> to Vec<sub>orig</sub> and makes the
   * return value relative to the specified current rotations.
   *
   * @param orig    The origin position
   * @param dest    The destination position
   * @param current The current rotations
   * @return The rotation from the origin to the destination
   * @see #wrapAnglesToRelative(Rotation, Rotation)
   */
  static calcRotationFromVec3d (orig: Vec3, dest: Vec3): Rotation
  static calcRotationFromVec3d (orig: Vec3, dest: Vec3, current: Rotation): Rotation
  static calcRotationFromVec3d (orig: Vec3, dest: Vec3, current?: Rotation): Rotation {
    const delta = [orig.x - dest.x, orig.y - dest.y, orig.z - dest.z]
    const yaw = Math.atan2(delta[0]!, -delta[2]!)
    const dist = Math.sqrt(delta[0]! * delta[0]! + delta[2]! * delta[2]!)
    const pitch = Math.atan2(delta[1]!, dist)
    const raw = new Rotation(
      yaw * RotationUtils.RAD_TO_DEG,
      pitch * RotationUtils.RAD_TO_DEG
    )
    if (current === undefined) {
      return raw
    }
    return RotationUtils.wrapAnglesToRelative(current, raw)
  }

  /**
   * Calculates the look vector for the specified yaw/pitch rotations.
   *
   * @param rotation The input rotation
   * @return Look vector for the rotation
   */
  static calcLookDirectionFromRotation (rotation: Rotation): Vec3 {
    const flatZ = Math.cos((-rotation.getYaw() * RotationUtils.DEG_TO_RAD_F) - Math.PI)
    const flatX = Math.sin((-rotation.getYaw() * RotationUtils.DEG_TO_RAD_F) - Math.PI)
    const pitchBase = -Math.cos(-rotation.getPitch() * RotationUtils.DEG_TO_RAD_F)
    const pitchHeight = Math.sin(-rotation.getPitch() * RotationUtils.DEG_TO_RAD_F)
    return new Vec3(flatX * pitchBase, pitchHeight, flatZ * pitchBase)
  }

  /** @deprecated use calcLookDirectionFromRotation */
  static calcVec3dFromRotation (rotation: Rotation): Vec3 {
    return RotationUtils.calcLookDirectionFromRotation(rotation)
  }

  /**
   * @param ctx Context for the viewing entity
   * @param pos The target block position
   * @return The rotation, or null if unreachable
   * @see #reachable(IPlayerContext, BlockPos, double)
   */
  static reachable (ctx: IPlayerContext, pos: BlockPos): Rotation | null
  static reachable (ctx: IPlayerContext, pos: BlockPos, wouldSneak: boolean): Rotation | null
  static reachable (ctx: IPlayerContext, pos: BlockPos, blockReachDistance: number): Rotation | null
  static reachable (ctx: IPlayerContext, pos: BlockPos, blockReachDistance: number, wouldSneak: boolean): Rotation | null
  static reachable (
    ctx: IPlayerContext,
    pos: BlockPos,
    distanceOrSneak?: number | boolean,
    wouldSneakArg?: boolean
  ): Rotation | null {
    if (typeof distanceOrSneak === 'boolean') {
      return RotationUtils.reachableInternal(
        ctx,
        pos,
        ctx.playerController().getBlockReachDistance(),
        distanceOrSneak
      )
    }
    const blockReachDistance = distanceOrSneak ?? ctx.playerController().getBlockReachDistance()
    return RotationUtils.reachableInternal(ctx, pos, blockReachDistance, wouldSneakArg ?? false)
  }

  private static reachableInternal (
    ctx: IPlayerContext,
    pos: BlockPos,
    blockReachDistance: number,
    wouldSneak: boolean
  ): Rotation | null {
    // Prevent BetterBlockPos from leaking into Minecraft's block entity map
    if (pos instanceof BetterBlockPos) {
      pos = new BlockPos(pos.getX(), pos.getY(), pos.getZ())
    }
    if (settingsFor(ctx).remainWithExistingLookDirection.value && ctx.isLookingAt(pos)) {
      /*
       * why add 0.0001?
       * to indicate that we actually have a desired pitch
       * the way we indicate that the pitch can be whatever and we only care about the yaw
       * is by setting the desired pitch to the current pitch
       * setting the desired pitch to the current pitch + 0.0001 means that we do have a desired pitch, it's
       * just what it currently is
       *
       * or if you're a normal person literally all this does it ensure that we don't nudge the pitch to a normal level
       */
      const hypothetical = ctx.playerRotations().add(new Rotation(0, 0.0001))
      // the concern here is: what if we're looking at it now, but as soon as we start sneaking or random looking moves us we no longer are
      if (RotationUtils.staysOnBlock(ctx, pos, hypothetical, blockReachDistance, wouldSneak)) {
        return hypothetical
      }
    }
    let possibleRotation = RotationUtils.reachableCenter(ctx, pos, blockReachDistance, wouldSneak)
    if (possibleRotation !== null) {
      return possibleRotation
    }

    const state = ctx.world().getBlockState(pos)
    // Vanilla BlockState#getShape (outline shape) bounds are used for side-offset fallback.
    let shapes = state.getOutlineShapes()
    if (shapes.length === 0) {
      shapes = [[0, 0, 0, 1, 1, 1]]
    }
    // VoxelShape#min / #max take the union bounds of every box in the shape.
    let minX = Number.POSITIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let minZ = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY
    let maxZ = Number.NEGATIVE_INFINITY
    for (const box of shapes) {
      minX = Math.min(minX, box[0]!, box[3]!)
      minY = Math.min(minY, box[1]!, box[4]!)
      minZ = Math.min(minZ, box[2]!, box[5]!)
      maxX = Math.max(maxX, box[0]!, box[3]!)
      maxY = Math.max(maxY, box[1]!, box[4]!)
      maxZ = Math.max(maxZ, box[2]!, box[5]!)
    }
    for (const sideOffset of RotationUtils.BLOCK_SIDE_MULTIPLIERS) {
      const xDiff = minX * sideOffset.x + maxX * (1 - sideOffset.x)
      const yDiff = minY * sideOffset.y + maxY * (1 - sideOffset.y)
      const zDiff = minZ * sideOffset.z + maxZ * (1 - sideOffset.z)
      possibleRotation = RotationUtils.reachableOffset(
        ctx,
        pos,
        new Vec3(pos.getX() + xDiff, pos.getY() + yDiff, pos.getZ() + zDiff),
        blockReachDistance,
        wouldSneak
      )
      if (possibleRotation !== null) {
        return possibleRotation
      }
    }
    return null
  }

  /**
   * Determines if the specified entity is able to reach the specified block with
   * the given offsetted position. The return type will be null if the entity is
   * unable to reach the block with the offset applied.
   *
   * @param ctx                Context for the viewing entity
   * @param pos                The target block position
   * @param offsetPos          The position of the block with the offset applied.
   * @param blockReachDistance The block reach distance of the entity
   * @return The optional rotation
   */
  static reachableOffset (
    ctx: IPlayerContext,
    pos: BlockPos,
    offsetPos: Vec3,
    blockReachDistance: number,
    wouldSneak: boolean
  ): Rotation | null {
    const eyes = wouldSneak
      ? RayTraceUtils.inferSneakingEyePosition(ctx.player())
      : ctx.player().getEyePosition(1.0)
    const rotation = RotationUtils.calcRotationFromVec3d(eyes, offsetPos, ctx.playerRotations())
    return RotationUtils.staysOnBlock(ctx, pos, rotation, blockReachDistance, wouldSneak) ? rotation : null
  }

  /**
   * Aiming at the edge of a block, or at one that's only just in range, random looking makes us hit it on some ticks and
   * miss it on others, and breaking it starts over every time we miss. So don't only check the rotation we'd get this
   * tick, but also the furthest random looking can turn us to either side.
   */
  private static staysOnBlock (
    ctx: IPlayerContext,
    pos: BlockPos,
    rotation: Rotation,
    blockReachDistance: number,
    wouldSneak: boolean
  ): boolean {
    const actualRotation = peekRotation(ctx, rotation)
    const settings = settingsFor(ctx)
    const maxOffset = new Rotation(
      (settings.randomLooking.value + settings.randomLooking113.value) / 2,
      0
    )
    return RotationUtils.hitsBlock(ctx, pos, actualRotation, blockReachDistance, wouldSneak) &&
      RotationUtils.hitsBlock(ctx, pos, rotation.add(maxOffset), blockReachDistance, wouldSneak) &&
      RotationUtils.hitsBlock(ctx, pos, rotation.subtract(maxOffset), blockReachDistance, wouldSneak)
  }

  private static hitsBlock (
    ctx: IPlayerContext,
    pos: BlockPos,
    rotation: Rotation,
    blockReachDistance: number,
    wouldSneak: boolean
  ): boolean {
    const result = RayTraceUtils.rayTraceTowards(ctx, rotation, blockReachDistance, wouldSneak)
    if (result.getType() !== HitResultType.BLOCK) {
      return false
    }
    const hit = (result as BlockHitResult).getBlockPos()
    return hit.equals(pos) ||
      (isBaseFireBlock(ctx.world().getBlockState(pos)) && hit.equals(pos.below()))
  }

  /**
   * Determines if the specified entity is able to reach the specified block where it is
   * looking at the direct center of it's hitbox.
   *
   * @param ctx                Context for the viewing entity
   * @param pos                The target block position
   * @param blockReachDistance The block reach distance of the entity
   * @return The optional rotation
   */
  static reachableCenter (
    ctx: IPlayerContext,
    pos: BlockPos,
    blockReachDistance: number,
    wouldSneak: boolean
  ): Rotation | null {
    return RotationUtils.reachableOffset(
      ctx,
      pos,
      VecUtils.calculateBlockCenter(ctx.world(), pos),
      blockReachDistance,
      wouldSneak
    )
  }
}
