// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/movement/movements/MovementPillar.java

import { Vec3 } from 'vec3'
import type { IBaritone } from '../../../api/IBaritone'
import { MovementStatus } from '../../../api/pathing/movement/MovementStatus'
import { BetterBlockPos } from '../../../api/utils/BetterBlockPos'
import { Rotation } from '../../../api/utils/Rotation'
import { RotationUtils } from '../../../utils/RotationUtils'
import { VecUtils } from '../../../utils/VecUtils'
import { Input } from '../../../api/utils/input/Input'
import { BlockStateInterface } from '../../../utils/BlockStateInterface'
import { Movement, validPositionSet } from '../Movement'
import { MovementHelper } from '../MovementHelper'
import { MovementState, MovementTarget } from '../MovementState'
import type { CalculationContext } from '../CalculationContext'
import { COST_INF, JUMP_ONE_BLOCK_COST, LADDER_UP_ONE_COST } from '../../../api/pathing/movement/ActionCosts'
import { getInventoryBehavior } from '../InventoryHelper'
import type { BlockState } from '../../../utils/BlockState'

export class MovementPillar extends Movement {
  constructor (baritone: IBaritone, start: BetterBlockPos, end: BetterBlockPos) {
    super(baritone, start, end, [start.above(2)], start)
  }

  override calculateCost (context: CalculationContext): number {
    return MovementPillar.cost(context, this.src.x, this.src.y, this.src.z)
  }

  protected override calculateValidPositions (): Set<BetterBlockPos> {
    return validPositionSet(this.src, this.dest)
  }

  static cost (context: CalculationContext, x: number, y: number, z: number): number {
    const fromState = context.get(x, y, z)
    const from = fromState.getBlock()
    const ladder = MovementHelper.isClimbable(from)
    const fromDown = context.get(x, y - 1, z)
    if (!ladder) {
      if (MovementHelper.isClimbable(fromDown.getBlock())) {
        return COST_INF // can't pillar from a ladder or vine onto something that isn't also climbable
      }
      if (MovementHelper.isSlab(fromDown.getBlock()) && fromDown.getValue('type') === 'bottom') {
        return COST_INF // can't pillar up from a bottom slab onto a non ladder
      }
    }
    const toBreak = context.get(x, y + 2, z)
    const toBreakBlock = toBreak.getBlock()
    if (MovementHelper.isFenceGate(toBreakBlock)) { // see issue #172
      return COST_INF
    }
    const waterPenalty = context.waterPathPenalty(x, y, z, x, y + 1, z)
    let srcUp: BlockState | null = null
    if (MovementHelper.isWater(toBreak) && MovementHelper.isWater(fromState)) { // TODO should this also be allowed if toBreakBlock is air?
      srcUp = context.get(x, y + 1, z)
      if (MovementHelper.isWater(srcUp)) {
        return LADDER_UP_ONE_COST + waterPenalty // allow ascending pillars of water, but only if we're already in one
      }
    }
    let placeCost = 0
    if (!ladder) {
      // we need to place a block where we started to jump on it
      placeCost = context.costOfPlacingAt(x, y, z, fromState)
      if (placeCost >= COST_INF) {
        return COST_INF
      }
      if (MovementHelper.isAirBlock(fromDown.getBlock())) {
        placeCost += 0.1 // slightly (1/200th of a second) penalize pillaring on what's currently air
      }
    }
    if ((MovementHelper.isLiquid(fromState) && !MovementHelper.canPlaceAgainst(context, x, y - 1, z, fromDown)) ||
      (MovementHelper.isLiquid(fromDown) && !MovementHelper.isWaterloggedSolidTop(fromDown) && context.assumeWalkOnWater)) {
      // otherwise, if we're standing in water, we cannot pillar
      // if we're standing on water and assumeWalkOnWater is true, we cannot pillar
      // if we're standing on water and assumeWalkOnWater is false, we must have ascended to here, or sneak backplaced, so it is possible to pillar again
      return COST_INF
    }
    if ((from.name === 'lily_pad' || MovementHelper.isCarpet(from)) && !fromDown.getFluidState().isEmpty()) {
      // to ascend here we'd have to break the block we are standing on
      return COST_INF
    }
    let hardness = MovementHelper.getMiningDurationTicks(context, x, y + 2, z, toBreak, true)
    if (hardness >= COST_INF) {
      return COST_INF
    }
    if (hardness !== 0) {
      if (MovementHelper.isClimbable(toBreakBlock)) {
        hardness = 0 // we won't actually need to break the ladder / vine because we're going to use it
      } else {
        const check = context.get(x, y + 3, z) // the block on top of the one we're going to break, could it fall on us?
        if (MovementHelper.isFallingBlock(check.getBlock())) {
          // see MovementAscend's identical check for breaking a falling block above our head
          if (srcUp === null) {
            srcUp = context.get(x, y + 1, z)
          }
          if (!MovementHelper.isFallingBlock(toBreakBlock) || !MovementHelper.isFallingBlock(srcUp.getBlock())) {
            return COST_INF
          }
        }
      }
    }
    if (ladder) {
      return LADDER_UP_ONE_COST + hardness * 5 + waterPenalty
    } else {
      return JUMP_ONE_BLOCK_COST + placeCost + context.jumpPenalty + hardness + waterPenalty
    }
  }

  override updateState (state: MovementState): MovementState {
    super.updateState(state)
    if (state.getStatus() !== MovementStatus.RUNNING) {
      return state
    }

    if (this.ctx.playerFeet().y < this.src.y) {
      return state.setStatus(MovementStatus.UNREACHABLE)
    }

    const fromDown = BlockStateInterface.get(this.ctx, this.src)
    if (MovementHelper.isWater(fromDown) && MovementHelper.isWater(this.ctx, this.dest)) {
      // stay centered while swimming up a water column
      state.setTarget(new MovementTarget(RotationUtils.calcRotationFromVec3d(
        this.ctx.playerHead(),
        VecUtils.getBlockPosCenter(this.dest),
        this.ctx.playerRotations()
      ), false))
      const destCenter = VecUtils.getBlockPosCenter(this.dest)
      if (Math.abs(this.ctx.player().position().x - destCenter.x) > 0.2 ||
        Math.abs(this.ctx.player().position().z - destCenter.z) > 0.2) {
        state.setInput(Input.MOVE_FORWARD, true)
      }
      if (this.ctx.playerFeet().equals(this.dest)) {
        return state.setStatus(MovementStatus.SUCCESS)
      }
      return state
    }
    const ladder = MovementHelper.isClimbable(fromDown.getBlock())

    const rotation = RotationUtils.calcRotationFromVec3d(
      this.ctx.playerHead(),
      VecUtils.getBlockPosCenter(this.positionToPlace!),
      this.ctx.playerRotations()
    )
    if (!ladder) {
      state.setTarget(new MovementTarget(this.ctx.playerRotations().withPitch(rotation.getPitch()), true))
    }

    let blockIsThere = MovementHelper.canWalkOn(this.ctx, this.src) || ladder
    if (ladder) {
      if (this.ctx.playerFeet().equals(this.dest)) {
        return state.setStatus(MovementStatus.SUCCESS)
      }

      MovementHelper.moveTowards(this.ctx, state, this.dest)
      state.setInput(Input.JUMP, true)
      return state
    } else {
      // Get ready to place a throwaway block
      if (!getInventoryBehavior(this.baritone).selectThrowawayForLocation(true, this.src.x, this.src.y, this.src.z)) {
        return state.setStatus(MovementStatus.UNREACHABLE)
      }

      state.setInput(Input.SNEAK, true)
      // since (lower down) we only right click once player.isSneaking, and that happens the tick after we request to sneak

      const diffX = this.ctx.player().position().x - (this.dest.getX() + 0.5)
      const diffZ = this.ctx.player().position().z - (this.dest.getZ() + 0.5)
      const dist = Math.sqrt(diffX * diffX + diffZ * diffZ)
      const delta = this.ctx.player().getDeltaMovement()
      const flatMotion = Math.sqrt(delta.x * delta.x + delta.z * delta.z)
      if (dist > 0.17) { // why 0.17? because it seemed like a good number, that's why
        state.setInput(Input.MOVE_FORWARD, true)
        // revise our target to both yaw and pitch if we're going to be moving forward
        state.setTarget(new MovementTarget(rotation, true))
      } else if (flatMotion < 0.05) {
        // If our Y coordinate is above our goal, stop jumping
        state.setInput(Input.JUMP, this.ctx.player().position().y < this.dest.getY())
      }

      if (!blockIsThere) {
        const frState = BlockStateInterface.get(this.ctx, this.src)
        const fr = frState.getBlock()
        if (!(MovementHelper.isAirBlock(fr) || MovementHelper.canBeReplaced(frState))) {
          const reach = RotationUtils.reachable(
            this.ctx,
            this.src,
            this.ctx.playerController().getBlockReachDistance()
          )
          if (reach !== null) {
            state.setTarget(new MovementTarget(reach, true))
          }
          state.setInput(Input.JUMP, false) // breaking is like 5x slower when you're jumping
          state.setInput(Input.CLICK_LEFT, true)
          blockIsThere = false
        } else if (this.ctx.player().isCrouching() &&
          (this.ctx.isLookingAt(this.src.below()) || this.ctx.isLookingAt(this.src)) &&
          this.ctx.player().position().y > this.dest.getY() + 0.1) {
          state.setInput(Input.CLICK_RIGHT, true)
        }
      }
    }

    // If we are at our goal and the block below us is placed
    if (this.ctx.playerFeet().equals(this.dest) && blockIsThere) {
      return state.setStatus(MovementStatus.SUCCESS)
    }

    return state
  }

  protected override prepared (state: MovementState): boolean {
    if (this.ctx.playerFeet().equals(this.src) || this.ctx.playerFeet().equals(this.src.below())) {
      const block = BlockStateInterface.getBlock(this.ctx, this.src.below())
      if (MovementHelper.isClimbable(block)) {
        state.setInput(Input.SNEAK, true)
      }
    }
    if (MovementHelper.isWater(this.ctx, this.dest.above())) {
      return true
    }
    return super.prepared(state)
  }
}
