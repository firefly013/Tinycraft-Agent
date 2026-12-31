// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/movement/movements/MovementAscend.java

import type { IBaritone } from '../../../api/IBaritone'
import { MovementStatus } from '../../../api/pathing/movement/MovementStatus'
import { BetterBlockPos } from '../../../api/utils/BetterBlockPos'
import { Direction } from '../../../api/utils/Direction'
import { Input } from '../../../api/utils/input/Input'
import { BlockStateInterface } from '../../../utils/BlockStateInterface'
import { Movement, validPositionSet } from '../Movement'
import { MovementHelper, PlaceResult } from '../MovementHelper'
import type { MovementState } from '../MovementState'
import type { CalculationContext } from '../CalculationContext'
import {
  COST_INF,
  JUMP_ONE_BLOCK_COST,
  WALK_ONE_BLOCK_COST,
  WALK_ONE_OVER_SOUL_SAND_COST,
  SNEAK_ONE_BLOCK_COST
} from '../../../api/pathing/movement/ActionCosts'

export class MovementAscend extends Movement {
  private ticksWithoutPlacement = 0

  constructor (baritone: IBaritone, src: BetterBlockPos, dest: BetterBlockPos) {
    super(baritone, src, dest, [dest, src.above(2), dest.above()], dest.below())
  }

  override reset (): void {
    super.reset()
    this.ticksWithoutPlacement = 0
  }

  override calculateCost (context: CalculationContext): number {
    return MovementAscend.cost(context, this.src.x, this.src.y, this.src.z, this.dest.x, this.dest.z)
  }

  protected override calculateValidPositions (): Set<BetterBlockPos> {
    const prior = new BetterBlockPos(this.src.subtract(this.getDirection()).above()) // sometimes we back up to place the block, also sprint ascends, also skip descend to straight ascend
    return validPositionSet(this.src, this.src.above(), this.dest, prior, prior.above())
  }

  static cost (context: CalculationContext, x: number, y: number, z: number, destX: number, destZ: number): number {
    const toPlace = context.get(destX, y, destZ)
    let additionalPlacementCost = 0
    if (!MovementHelper.canWalkOn(context, destX, y, destZ, toPlace)) {
      additionalPlacementCost = context.costOfPlacingAt(destX, y, destZ, toPlace)
      if (additionalPlacementCost >= COST_INF) {
        return COST_INF
      }
      if (!MovementHelper.isReplaceable(destX, y, destZ, toPlace, context.bsi)) {
        return COST_INF
      }
      let foundPlaceOption = false
      for (let i = 0; i < 5; i++) {
        const dir = Movement.HORIZONTALS_BUT_ALSO_DOWN_____SO_EVERY_DIRECTION_EXCEPT_UP[i]!
        const againstX = destX + dir.getStepX()
        const againstY = y + dir.getStepY()
        const againstZ = destZ + dir.getStepZ()
        if (againstX === x && againstZ === z) { // we might be able to backplace now, but it doesn't matter because it will have been broken by the time we'd need to use it
          continue
        }
        if (MovementHelper.canPlaceAgainst(context, againstX, againstY, againstZ)) {
          foundPlaceOption = true
          break
        }
      }
      if (!foundPlaceOption) { // didn't find a valid place =(
        return COST_INF
      }
    }
    const srcUp2 = context.get(x, y + 2, z) // used lower down anyway
    if (MovementHelper.isFallingBlock(context.get(x, y + 3, z).getBlock()) &&
      (MovementHelper.canWalkThrough(context, x, y + 1, z) || !MovementHelper.isFallingBlock(srcUp2.getBlock()))) {
      // it would fall on us and possibly suffocate us
      return COST_INF
    }
    const srcDown = context.get(x, y - 1, z)
    if (MovementHelper.isClimbable(srcDown.getBlock())) {
      return COST_INF
    }
    // we can jump from soul sand, but not from a bottom slab
    const jumpingFromBottomSlab = MovementHelper.isBottomSlab(srcDown)
    const jumpingToBottomSlab = MovementHelper.isBottomSlab(toPlace)
    if (jumpingFromBottomSlab && !jumpingToBottomSlab && !MovementHelper.isWater(context.get(x, y, z))) {
      return COST_INF // the only thing we can ascend onto from a bottom slab is another bottom slab
    }
    let walk: number
    if (jumpingToBottomSlab) {
      if (jumpingFromBottomSlab) {
        walk = Math.max(JUMP_ONE_BLOCK_COST, WALK_ONE_BLOCK_COST) // we hit space immediately on entering this action
        walk += context.jumpPenalty
      } else {
        walk = WALK_ONE_BLOCK_COST // we don't hit space we just walk into the slab
      }
    } else {
      // jumpingFromBottomSlab must be false
      if (toPlace.getBlock().name === 'soul_sand') {
        walk = WALK_ONE_OVER_SOUL_SAND_COST
      } else if (toPlace.getBlock().name === 'magma_block') {
        if (context.frostWalker === 0) {
          walk = SNEAK_ONE_BLOCK_COST
        } else {
          walk = WALK_ONE_BLOCK_COST
        }
      } else {
        walk = Math.max(JUMP_ONE_BLOCK_COST, WALK_ONE_BLOCK_COST)
      }
      walk += context.jumpPenalty
    }

    let totalCost = walk + additionalPlacementCost
    // start with srcUp2 since we already have its state
    // includeFalling isn't needed because of the falling check above -- if srcUp3 is falling we will have already exited with COST_INF if we'd actually have to break it
    totalCost += MovementHelper.getMiningDurationTicks(context, x, y + 2, z, srcUp2, false)
    if (totalCost >= COST_INF) {
      return COST_INF
    }
    totalCost += MovementHelper.getMiningDurationTicks(context, destX, y + 1, destZ, false)
    if (totalCost >= COST_INF) {
      return COST_INF
    }
    totalCost += MovementHelper.getMiningDurationTicks(context, destX, y + 2, destZ, true)
    totalCost += context.waterPathPenalty(x, y, z, destX, y + 1, destZ)
    return totalCost
  }

  override updateState (state: MovementState): MovementState {
    if (this.ctx.playerFeet().y < this.src.y) {
      // this check should run even when in preparing state (breaking blocks)
      return state.setStatus(MovementStatus.UNREACHABLE)
    }
    super.updateState(state)
    if (state.getStatus() !== MovementStatus.RUNNING) {
      return state
    }

    if (this.ctx.playerFeet().equals(this.dest) ||
      this.ctx.playerFeet().equals(this.dest.offset(this.getDirection().below()))) {
      return state.setStatus(MovementStatus.SUCCESS)
    }

    if (!MovementHelper.openDoors(this.ctx, state, this.src.above(), this.dest)) {
      return state
    }

    const positionToPlace = this.positionToPlace!
    const jumpingOnto = BlockStateInterface.get(this.ctx, positionToPlace)
    if (!MovementHelper.canWalkOn(this.ctx, positionToPlace, jumpingOnto)) {
      this.ticksWithoutPlacement++
      if (MovementHelper.attemptToPlaceABlock(state, this.baritone, this.dest.below(), false, true) === PlaceResult.READY_TO_PLACE) {
        state.setInput(Input.SNEAK, true)
        if (this.ctx.player().isCrouching()) {
          state.setInput(Input.CLICK_RIGHT, true)
        }
      }
      if (this.ticksWithoutPlacement > 10) {
        // After 10 ticks without placement, we might be standing in the way, move back
        state.setInput(Input.MOVE_BACK, true)
      }

      return state
    }
    MovementHelper.moveTowards(this.ctx, state, this.dest)

    state.setInput(Input.SNEAK,
      this.baritone.settings().allowWalkOnMagmaBlocks.value &&
      jumpingOnto.getBlock().name === 'magma_block' &&
      !MovementHelper.hasFrostWalker(this.ctx))

    if (MovementHelper.isBottomSlab(jumpingOnto) &&
      !MovementHelper.isBottomSlab(BlockStateInterface.get(this.ctx, this.src.below()))) {
      return state // don't jump while walking from a non double slab into a bottom slab
    }

    if (this.baritone.settings().assumeStep.value || this.ctx.playerFeet().equals(this.src.above())) {
      // no need to hit space if we're already jumping
      return state
    }

    const xAxis = Math.abs(this.src.getX() - this.dest.getX()) // either 0 or 1
    const zAxis = Math.abs(this.src.getZ() - this.dest.getZ()) // either 0 or 1
    const pos = this.ctx.player().position()
    const flatDistToNext = xAxis * Math.abs((this.dest.getX() + 0.5) - pos.x) +
      zAxis * Math.abs((this.dest.getZ() + 0.5) - pos.z)
    const sideDist = zAxis * Math.abs((this.dest.getX() + 0.5) - pos.x) +
      xAxis * Math.abs((this.dest.getZ() + 0.5) - pos.z)

    const lateralMotion = xAxis * this.ctx.player().getDeltaMovement().z +
      zAxis * this.ctx.player().getDeltaMovement().x
    if (Math.abs(lateralMotion) > 0.1) {
      return state
    }

    if (this.headBonkClear()) {
      return state.setInput(Input.JUMP, true)
    }

    if (flatDistToNext > 1.2 || sideDist > 0.2) {
      return state
    }

    // Once we are pointing the right way and moving, start jumping
    return state.setInput(Input.JUMP, true)
  }

  headBonkClear (): boolean {
    const startUp = this.src.above(2)
    for (let i = 0; i < 4; i++) {
      const check = startUp.relative(Direction.from2DDataValue(i))
      if (!MovementHelper.canWalkThrough(this.ctx, check)) {
        // We might bonk our head
        return false
      }
    }
    return true
  }

  protected override safeToCancelState (state: MovementState): boolean {
    // if we had to place, don't allow pause
    return state.getStatus() !== MovementStatus.RUNNING || this.ticksWithoutPlacement === 0
  }
}
