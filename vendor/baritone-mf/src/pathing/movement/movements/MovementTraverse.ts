// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/movement/movements/MovementTraverse.java

import { Vec3 } from 'vec3'
import type { IBaritone } from '../../../api/IBaritone'
import { MovementStatus } from '../../../api/pathing/movement/MovementStatus'
import { BetterBlockPos } from '../../../api/utils/BetterBlockPos'
import { BlockPos } from '../../../api/utils/BlockPos'
import { Rotation } from '../../../api/utils/Rotation'
import { RotationUtils } from '../../../utils/RotationUtils'
import { VecUtils } from '../../../utils/VecUtils'
import { Input } from '../../../api/utils/input/Input'
import { BlockStateInterface } from '../../../utils/BlockStateInterface'
import { Movement, validPositionSet } from '../Movement'
import { MovementHelper, PlaceResult } from '../MovementHelper'
import { MovementState, MovementTarget } from '../MovementState'
import type { CalculationContext } from '../CalculationContext'
import {
  COST_INF,
  WALK_ONE_BLOCK_COST,
  WALK_ONE_OVER_SOUL_SAND_COST,
  SNEAK_ONE_BLOCK_COST,
  SPRINT_MULTIPLIER
} from '../../../api/pathing/movement/ActionCosts'

export class MovementTraverse extends Movement {
  /**
   * Did we have to place a bridge block or was it always there
   */
  private wasTheBridgeBlockAlwaysThere = true

  constructor (baritone: IBaritone, from: BetterBlockPos, to: BetterBlockPos) {
    super(baritone, from, to, [to.above(), to], to.below())
  }

  override reset (): void {
    super.reset()
    this.wasTheBridgeBlockAlwaysThere = true
  }

  override calculateCost (context: CalculationContext): number {
    return MovementTraverse.cost(context, this.src.x, this.src.y, this.src.z, this.dest.x, this.dest.z)
  }

  protected override calculateValidPositions (): Set<BetterBlockPos> {
    return validPositionSet(this.src, this.dest)
  }

  static cost (context: CalculationContext, x: number, y: number, z: number, destX: number, destZ: number): number {
    const waterPenalty = context.waterPathPenalty(x, y, z, destX, y, destZ)
    const pb0 = context.get(destX, y + 1, destZ)
    const pb1 = context.get(destX, y, destZ)
    const destOn = context.get(destX, y - 1, destZ)
    const srcDown = context.get(x, y - 1, z)
    const srcDownBlock = srcDown.getBlock()
    const standingOnABlock = MovementHelper.mustBeSolidToWalkOn(context, x, y - 1, z, srcDown)
    const frostWalker = standingOnABlock && !context.assumeWalkOnWater && MovementHelper.canUseFrostWalker(context, destOn)
    if (frostWalker || MovementHelper.canWalkOn(context, destX, y - 1, destZ, destOn)) { // this is a walk, not a bridge
      let WC = WALK_ONE_BLOCK_COST
      let water = false
      let sneaking = false
      if (MovementHelper.isWater(pb0) || MovementHelper.isWater(pb1)) {
        WC = context.waterWalkSpeed
        water = true
      } else {
        if (destOn.getBlock().name === 'soul_sand') {
          WC += (WALK_ONE_OVER_SOUL_SAND_COST - WALK_ONE_BLOCK_COST) / 2
        } else if (frostWalker) {
          // with frostwalker we can walk on water without the penalty, if we are sure we won't be using jesus
        } else if (destOn.getBlock().name === 'water') {
          WC += context.walkOnWaterOnePenalty
        }
        if (srcDownBlock.name === 'soul_sand') {
          WC += (WALK_ONE_OVER_SOUL_SAND_COST - WALK_ONE_BLOCK_COST) / 2
        } else if (context.allowWalkOnMagmaBlocks && srcDownBlock.name === 'magma_block') {
          if (context.frostWalker === 0) {
            sneaking = true
          }
          WC += sneaking ? (SNEAK_ONE_BLOCK_COST - WALK_ONE_BLOCK_COST) / 2 : 0
        }
      }
      let hardness1 = MovementHelper.getMiningDurationTicks(context, destX, y, destZ, pb1, false)
      if (hardness1 >= COST_INF) {
        return COST_INF
      }
      let hardness2 = MovementHelper.getMiningDurationTicks(context, destX, y + 1, destZ, pb0, true) // only include falling on the upper block to break
      if (hardness1 === 0 && hardness2 === 0) {
        if (!water && !sneaking && context.canSprint) {
          // If there's nothing in the way, and this isn't water, and we aren't sneak placing
          // We can sprint =D
          // Don't check for soul sand, since we can sprint on that too
          WC *= SPRINT_MULTIPLIER
        }
        return WC + waterPenalty
      }
      if (MovementHelper.isClimbable(srcDownBlock)) {
        hardness1 *= 5
        hardness2 *= 5
      }
      return WC + hardness1 + hardness2 + waterPenalty
    } else { // this is a bridge, so we need to place a block
      if (MovementHelper.isClimbable(srcDownBlock)) {
        return COST_INF
      }
      if (MovementHelper.isReplaceable(destX, y - 1, destZ, destOn, context.bsi)) {
        const throughWater = MovementHelper.isWater(pb0) || MovementHelper.isWater(pb1)
        if (MovementHelper.isWater(destOn) && throughWater) {
          // this happens when assume walk on water is true and this is a traverse in water, which isn't allowed
          return COST_INF
        }
        const placeCost = context.costOfPlacingAt(destX, y - 1, destZ, destOn)
        if (placeCost >= COST_INF) {
          return COST_INF
        }
        let hardness1 = MovementHelper.getMiningDurationTicks(context, destX, y, destZ, pb1, false)
        if (hardness1 >= COST_INF) {
          return COST_INF
        }
        let hardness2 = MovementHelper.getMiningDurationTicks(context, destX, y + 1, destZ, pb0, true) // only include falling on the upper block to break
        let WC = throughWater ? context.waterWalkSpeed : WALK_ONE_BLOCK_COST
        for (let i = 0; i < 5; i++) {
          const dir = Movement.HORIZONTALS_BUT_ALSO_DOWN_____SO_EVERY_DIRECTION_EXCEPT_UP[i]!
          const againstX = destX + dir.getStepX()
          const againstY = y - 1 + dir.getStepY()
          const againstZ = destZ + dir.getStepZ()
          if (againstX === x && againstZ === z) { // this would be a backplace
            continue
          }
          if (MovementHelper.canPlaceAgainst(context, againstX, againstY, againstZ)) { // found a side place option
            return WC + placeCost + hardness1 + hardness2 + waterPenalty
          }
        }
        // now that we've checked all possible directions to side place, we actually need to backplace
        if (srcDownBlock.name === 'soul_sand' ||
          (MovementHelper.isSlab(srcDownBlock) && srcDown.getValue('type') !== 'double')) {
          return COST_INF // can't sneak and backplace against soul sand or half slabs (regardless of whether it's top half or bottom half) =/
        }
        if (!standingOnABlock) { // standing on water / swimming
          return COST_INF // this is obviously impossible
        }
        const blockSrc = context.getBlock(x, y, z)
        if ((blockSrc.name === 'lily_pad' || MovementHelper.isCarpet(blockSrc)) && !srcDown.getFluidState().isEmpty()) {
          return COST_INF // we can stand on these but can't place against them
        }
        WC = WC * (SNEAK_ONE_BLOCK_COST / WALK_ONE_BLOCK_COST) // since we are sneak backplacing, we are sneaking lol
        return WC + placeCost + hardness1 + hardness2 + waterPenalty
      }
      return COST_INF
    }
  }

  override updateState (state: MovementState): MovementState {
    super.updateState(state)
    const settings = this.baritone.settings()
    const pb0 = BlockStateInterface.get(this.ctx, this.positionsToBreak[0]!)
    const pb1 = BlockStateInterface.get(this.ctx, this.positionsToBreak[1]!)
    if (state.getStatus() !== MovementStatus.RUNNING) {
      // if the setting is enabled
      if (!settings.walkWhileBreaking.value) {
        return state
      }
      // and if we're prepping (aka mining the block in front)
      if (state.getStatus() !== MovementStatus.PREPPING) {
        return state
      }
      // and if it's fine to walk into the blocks in front
      if (MovementHelper.avoidWalkingInto(pb0, settings)) {
        return state
      }
      if (MovementHelper.avoidWalkingInto(pb1, settings)) {
        return state
      }
      // and we aren't already pressed up against the block
      const pos = this.ctx.player().position()
      const dist = Math.max(Math.abs(pos.x - (this.dest.getX() + 0.5)), Math.abs(pos.z - (this.dest.getZ() + 0.5)))
      if (dist < 0.83) {
        return state
      }
      if (state.getTarget().getRotation() === null) {
        // this can happen rarely when the server lags and doesn't send the falling sand entity until you've already walked through the block and are now mining the next one
        return state
      }

      // combine the yaw to the center of the destination, and the pitch to the specific block we're trying to break
      // it's safe to do this since the two blocks we break (in a traverse) are right on top of each other and so will have the same yaw
      const yawToDest = RotationUtils.calcRotationFromVec3d(
        this.ctx.playerHead(),
        VecUtils.calculateBlockCenter(this.ctx.world(), this.dest),
        this.ctx.playerRotations()
      ).getYaw()
      let pitchToBreak = state.getTarget().getRotation()!.getPitch()
      if (MovementHelper.isBlockNormalCube(pb0) ||
        (MovementHelper.isAirBlock(pb0) && (MovementHelper.isBlockNormalCube(pb1) || MovementHelper.isAirBlock(pb1)))) {
        // in the meantime, before we're right up against the block, we can break efficiently at this angle
        pitchToBreak = 26
      }

      return state.setTarget(new MovementTarget(new Rotation(yawToDest, pitchToBreak), true))
        .setInput(Input.MOVE_FORWARD, true)
        .setInput(Input.SPRINT, true)
    }

    const fd = BlockStateInterface.get(this.ctx, this.src.below()).getBlock()
    const ladder = MovementHelper.isClimbable(fd)

    // sneak may have been set to true in the PREPPING state while mining an adjacent block, but we still want it to be true if the player is about to go on magma
    state.setInput(Input.SNEAK,
      settings.allowWalkOnMagmaBlocks.value &&
      MovementHelper.steppingOnBlocks(this.ctx).some(block =>
        this.ctx.world().getBlockState(block).getBlock().name === 'magma_block') &&
      !MovementHelper.hasFrostWalker(this.ctx))

    if (!MovementHelper.openDoors(this.ctx, state, this.src, this.dest)) {
      return state
    }

    if (MovementHelper.isFenceGate(pb0.getBlock()) || MovementHelper.isFenceGate(pb1.getBlock())) {
      const blocked = !MovementHelper.isGatePassable(this.ctx, this.positionsToBreak[0]!, this.src.above())
        ? this.positionsToBreak[0]!
        : (!MovementHelper.isGatePassable(this.ctx, this.positionsToBreak[1]!, this.src)
            ? this.positionsToBreak[1]!
            : null)
      if (blocked !== null) {
        const rotation = RotationUtils.reachable(this.ctx, blocked)
        if (rotation !== null) {
          state.setTarget(new MovementTarget(rotation, true))
          // the click goes to whatever we're looking at this tick, and we don't turn to the gate until the next one
          if (this.ctx.isLookingAt(blocked)) {
            state.setInput(Input.CLICK_RIGHT, true)
          }
          return state
        }
      }
    }

    const positionToPlace = this.positionToPlace!
    const isTheBridgeBlockThere = MovementHelper.canWalkOn(this.ctx, positionToPlace) || ladder ||
      MovementHelper.canUseFrostWalker(this.ctx, positionToPlace)
    const feet = this.ctx.playerFeet()
    if (feet.getY() !== this.dest.getY() && !ladder) {
      this.baritone.logDebug('Wrong Y coordinate')
      if (feet.getY() < this.dest.getY()) {
        // upstream: System.out.println("In movement traverse");
        console.log('In movement traverse')
        return state.setInput(Input.JUMP, true)
      }
      return state
    }

    if (isTheBridgeBlockThere) {
      if (feet.equals(this.dest)) {
        return state.setStatus(MovementStatus.SUCCESS)
      }
      if (settings.overshootTraverse.value &&
        (feet.equals(this.dest.offset(this.getDirection())) ||
          feet.equals(this.dest.offset(this.getDirection()).offset(this.getDirection())))) {
        return state.setStatus(MovementStatus.SUCCESS)
      }
      const low = BlockStateInterface.get(this.ctx, this.src).getBlock()
      const high = BlockStateInterface.get(this.ctx, this.src.above()).getBlock()
      if (this.ctx.player().position().y > this.src.y + 0.1 &&
        !this.ctx.player().onGround() && !this.ctx.player().isInWater() &&
        (MovementHelper.isClimbable(low) || MovementHelper.isClimbable(high))) {
        // hitting W could cause us to climb the ladder instead of going forward
        // wait until we're on the ground
        return state
      }
      const into = this.dest.subtract(this.src).offset(this.dest)
      const intoBelow = BlockStateInterface.get(this.ctx, into)
      const intoAbove = BlockStateInterface.get(this.ctx, into.above())
      if (this.wasTheBridgeBlockAlwaysThere &&
        (!MovementHelper.isLiquid(this.ctx, feet) || settings.sprintInWater.value) &&
        (!MovementHelper.avoidWalkingInto(intoBelow, settings) || MovementHelper.isWater(intoBelow)) &&
        !MovementHelper.avoidWalkingInto(intoAbove, settings)) {
        state.setInput(Input.SPRINT, true)
      }

      const destDown = BlockStateInterface.get(this.ctx, this.dest.below())
      if (feet.getY() !== this.dest.getY() && ladder && MovementHelper.isClimbable(destDown.getBlock())) {
        state.setInput(Input.JUMP, true)
      }
      MovementHelper.moveTowards(this.ctx, state, this.positionsToBreak[0]!)
      return state
    } else {
      this.wasTheBridgeBlockAlwaysThere = false
      const standingOn = BlockStateInterface.get(this.ctx, feet.below()).getBlock()
      if (standingOn.name === 'soul_sand' || MovementHelper.isSlab(standingOn)) { // see issue #118
        const pos = this.ctx.player().position()
        const dist = Math.max(Math.abs(this.dest.getX() + 0.5 - pos.x), Math.abs(this.dest.getZ() + 0.5 - pos.z))
        if (dist < 0.85) { // 0.5 + 0.3 + epsilon
          MovementHelper.moveTowards(this.ctx, state, this.dest)
          return state.setInput(Input.MOVE_FORWARD, false)
            .setInput(Input.MOVE_BACK, true)
        }
      }
      const pos = this.ctx.player().position()
      const dist1 = Math.max(Math.abs(pos.x - (this.dest.getX() + 0.5)), Math.abs(pos.z - (this.dest.getZ() + 0.5)))
      const p = MovementHelper.attemptToPlaceABlock(
        state,
        this.baritone,
        this.dest.below(),
        false,
        !settings.assumeSafeWalk.value
      )
      if ((p === PlaceResult.READY_TO_PLACE || dist1 < 0.6) && !settings.assumeSafeWalk.value) {
        state.setInput(Input.SNEAK, true)
      }
      switch (p) {
        case PlaceResult.READY_TO_PLACE: {
          if (this.ctx.player().isCrouching() || settings.assumeSafeWalk.value) {
            state.setInput(Input.CLICK_RIGHT, true)
          }
          return state
        }
        case PlaceResult.ATTEMPTING: {
          if (dist1 > 0.83) {
            // might need to go forward a bit
            const yaw = RotationUtils.calcRotationFromVec3d(
              this.ctx.playerHead(),
              VecUtils.getBlockPosCenter(this.dest),
              this.ctx.playerRotations()
            ).getYaw()
            const targetRotation = state.getTarget().rotation
            if (targetRotation !== null && Math.abs(targetRotation.getYaw() - yaw) < 0.1) {
              // but only if our attempted place is straight ahead
              return state.setInput(Input.MOVE_FORWARD, true)
            }
          } else if (state.getTarget().rotation !== null &&
            this.ctx.playerRotations().isReallyCloseTo(state.getTarget().rotation!)) {
            // well i guess theres something in the way
            return state.setInput(Input.CLICK_LEFT, true)
          }
          return state
        }
        default:
          break
      }
      if (feet.equals(this.dest)) {
        // If we are in the block that we are trying to get to, we are sneaking over air and we need to place a block beneath us against the one we just walked off of
        const faceX = (this.dest.getX() + this.src.getX() + 1.0) * 0.5
        const faceY = (this.dest.getY() + this.src.getY() - 1.0) * 0.5
        const faceZ = (this.dest.getZ() + this.src.getZ() + 1.0) * 0.5
        // faceX, faceY, faceZ is the middle of the face between from and to
        const goalLook = this.src.below() // this is the block we were just standing on, and the one we want to place against

        const backToFace = RotationUtils.calcRotationFromVec3d(
          this.ctx.playerHead(),
          new Vec3(faceX, faceY, faceZ),
          this.ctx.playerRotations()
        )
        const pitch = backToFace.getPitch()
        const dist2 = Math.max(Math.abs(pos.x - faceX), Math.abs(pos.z - faceZ))
        if (dist2 < 0.29) { // see issue #208
          const yaw = RotationUtils.calcRotationFromVec3d(
            VecUtils.getBlockPosCenter(this.dest),
            this.ctx.playerHead(),
            this.ctx.playerRotations()
          ).getYaw()
          state.setTarget(new MovementTarget(new Rotation(yaw, pitch), true))
          state.setInput(Input.MOVE_BACK, true)
        } else {
          state.setTarget(new MovementTarget(backToFace, true))
        }
        if (this.ctx.isLookingAt(goalLook)) {
          return state.setInput(Input.CLICK_RIGHT, true) // wait to right click until we are able to place
        }
        if (state.getTarget().rotation !== null &&
          this.ctx.playerRotations().isReallyCloseTo(state.getTarget().rotation!)) {
          state.setInput(Input.CLICK_LEFT, true)
        }
        return state
      }
      MovementHelper.moveTowardsWithSlightRotation(this.ctx, state, this.dest)
      return state
    }
  }

  protected override safeToCancelState (state: MovementState): boolean {
    // if we're in the process of breaking blocks before walking forwards
    // or if this isn't a sneak place (the block is already there)
    // then it's safe to cancel this
    return state.getStatus() !== MovementStatus.RUNNING || MovementHelper.canWalkOn(this.ctx, this.dest.below())
  }

  protected override prepared (state: MovementState): boolean {
    if (this.ctx.playerFeet().equals(this.src) || this.ctx.playerFeet().equals(this.src.below())) {
      const block = BlockStateInterface.getBlock(this.ctx, this.src.below())
      if (MovementHelper.isClimbable(block)) {
        state.setInput(Input.SNEAK, true)
      }
    }
    return super.prepared(state)
  }
}
