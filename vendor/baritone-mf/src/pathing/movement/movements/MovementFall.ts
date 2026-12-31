// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/movement/movements/MovementFall.java

import { Vec3 as Vec3Class } from 'vec3'
import type { IBaritone } from '../../../api/IBaritone'
import { MovementStatus } from '../../../api/pathing/movement/MovementStatus'
import { BetterBlockPos } from '../../../api/utils/BetterBlockPos'
import { BlockPos } from '../../../api/utils/BlockPos'
import { Direction } from '../../../api/utils/Direction'
import { Rotation } from '../../../api/utils/Rotation'
import { RotationUtils } from '../../../utils/RotationUtils'
import { VecUtils } from '../../../utils/VecUtils'
import { Input } from '../../../api/utils/input/Input'
import { Movement, validPositionSet } from '../Movement'
import { MovementHelper } from '../MovementHelper'
import { MovementState, MovementTarget } from '../MovementState'
import { CalculationContext, worldIsUltraWarm } from '../CalculationContext'
import { MutableMoveResult } from '../../../utils/pathing/MutableMoveResult'
import { MovementDescend as MovementDescendCost } from './MovementDescend'
import { findSlotMatchingItem, isHotbarSlot } from '../InventoryHelper'
import { COST_INF } from '../../../api/pathing/movement/ActionCosts'

export class MovementFall extends Movement {
  constructor (baritone: IBaritone, src: BetterBlockPos, dest: BetterBlockPos) {
    super(baritone, src, dest, MovementFall.buildPositionsToBreak(src, dest))
  }

  override calculateCost (context: CalculationContext): number {
    const result = new MutableMoveResult()
    MovementDescendCost.cost(context, this.src.x, this.src.y, this.src.z, this.dest.x, this.dest.z, result)
    if (result.y !== this.dest.y) {
      return COST_INF // doesn't apply to us, this position is a descend not a fall
    }
    return result.cost
  }

  protected override calculateValidPositions (): Set<BetterBlockPos> {
    const positions: BetterBlockPos[] = [this.src]
    for (let y = this.src.y - this.dest.y; y >= 0; y--) {
      positions.push(this.dest.above(y))
    }
    return validPositionSet(...positions)
  }

  private willPlaceBucket (): boolean {
    if (!this.baritone.settings().allowWaterBucketFall.value) {
      return false
    }
    const context = new CalculationContext(this.baritone)
    const result = new MutableMoveResult()
    return MovementDescendCost.dynamicFallCost(
      context, this.src.x, this.src.y, this.src.z, this.dest.x, this.dest.z, 0,
      context.get(this.dest.x, this.src.y - 2, this.dest.z), result
    )
  }

  /** Whether this dry landing is valid under the current settings without using a bucket. */
  private canLandWithoutBucket (): boolean {
    const context = new CalculationContext(this.baritone)
    const result = new MutableMoveResult()
    const bucket = MovementDescendCost.dynamicFallCost(
      context, this.src.x, this.src.y, this.src.z, this.dest.x, this.dest.z, 0,
      context.get(this.dest.x, this.src.y - 2, this.dest.z), result
    )
    return !bucket &&
      result.cost < COST_INF &&
      result.x === this.dest.x &&
      result.y === this.dest.y &&
      result.z === this.dest.z
  }

  override updateState (state: MovementState): MovementState {
    super.updateState(state)
    if (state.getStatus() !== MovementStatus.RUNNING) {
      return state
    }

    const playerFeet = this.ctx.playerFeet()
    const toDest = RotationUtils.calcRotationFromVec3d(
      this.ctx.playerHead(),
      VecUtils.getBlockPosCenter(this.dest),
      this.ctx.playerRotations()
    )
    let targetRotation: Rotation | null = null
    const destState = this.ctx.world().getBlockState(this.dest)

    if (this.ctx.world().getBlockState(this.dest.below()).getBlock().name === 'magma_block' &&
      !MovementHelper.hasFrostWalker(this.ctx) &&
      MovementHelper.steppingOnBlocks(this.ctx).every(block => MovementHelper.canWalkThrough(this.ctx, block))) {
      state.setInput(Input.SNEAK, true)
    }

    const isWater = MovementHelper.isWater(destState)
    if (!isWater && !playerFeet.equals(this.dest)) {
      const needsBucket = this.willPlaceBucket()
      if (!needsBucket && !this.canLandWithoutBucket()) {
        // e.g. a planned bucket fall while allowWaterBucketFall was disabled: never fall without it
        return state.setStatus(MovementStatus.UNREACHABLE)
      }
      if (needsBucket) {
        const bucketSlot = findSlotMatchingItem(this.ctx.player(), 'water_bucket')
        if (!isHotbarSlot(bucketSlot) || worldIsUltraWarm(this.ctx)) {
          return state.setStatus(MovementStatus.UNREACHABLE)
        }

        if (this.ctx.player().position().y - this.dest.getY() < this.ctx.playerController().getBlockReachDistance() &&
          !this.ctx.player().onGround()) {
          this.ctx.player().getInventory().selected = bucketSlot

          targetRotation = new Rotation(toDest.getYaw(), 90.0)

          if (this.ctx.isLookingAt(this.dest) || this.ctx.isLookingAt(this.dest.below())) {
            state.setInput(Input.CLICK_RIGHT, true)
          }
        }
      }
    }

    if (!MovementHelper.openDoors(this.ctx, state, this.src, new BetterBlockPos(this.dest.x, this.src.y, this.dest.z))) {
      return state
    }

    if (targetRotation !== null) {
      state.setTarget(new MovementTarget(targetRotation, true))
    } else {
      state.setTarget(new MovementTarget(toDest, false))
    }
    if (playerFeet.equals(this.dest) && (this.ctx.player().position().y - playerFeet.getY() < 0.094 || isWater)) { // 0.094 because lilypads
      if (isWater) {
        const emptyBucketSlot = findSlotMatchingItem(this.ctx.player(), 'bucket')
        if (MovementHelper.isBucketPickup(destState) && MovementHelper.isFluidSource(destState) &&
          isHotbarSlot(emptyBucketSlot)) {
          this.ctx.player().getInventory().selected = emptyBucketSlot
          if (this.ctx.player().getDeltaMovement().y >= 0) {
            return state.setInput(Input.CLICK_RIGHT, true)
          } else {
            return state
          }
        } else {
          if (this.ctx.player().getDeltaMovement().y >= 0) {
            return state.setStatus(MovementStatus.SUCCESS)
          } // don't else return state; we need to stay centered because this water might be flowing under the surface
        }
      } else {
        return state.setStatus(MovementStatus.SUCCESS)
      }
    }
    const destCenter = VecUtils.getBlockPosCenter(this.dest) // we are moving to the 0.5 center not the edge (like if we were falling on a ladder)
    const delta = this.ctx.player().getDeltaMovement()
    const pos = this.ctx.player().position()
    if (Math.abs(pos.x + delta.x - destCenter.x) > 0.1 || Math.abs(pos.z + delta.z - destCenter.z) > 0.1) {
      if (!this.ctx.player().onGround() && Math.abs(delta.y) > 0.4) {
        state.setInput(Input.SNEAK, true)
      }
      state.setInput(Input.MOVE_FORWARD, true)
    }
    let avoid: BlockPos | null = this.avoidDirection()
    if (avoid === null) {
      avoid = this.src.subtract(this.dest)
    } else {
      const dist = Math.abs(avoid.x * (destCenter.x - avoid.x / 2.0 - pos.x)) +
        Math.abs(avoid.z * (destCenter.z - avoid.z / 2.0 - pos.z))
      if (dist < 0.6) {
        state.setInput(Input.MOVE_FORWARD, true)
      } else if (!this.ctx.player().onGround()) {
        state.setInput(Input.SNEAK, false)
      }
    }
    if (targetRotation === null) {
      const destCenterOffset = new Vec3Class(
        destCenter.x + 0.125 * avoid.x,
        destCenter.y,
        destCenter.z + 0.125 * avoid.z
      )
      state.setTarget(new MovementTarget(
        RotationUtils.calcRotationFromVec3d(this.ctx.playerHead(), destCenterOffset, this.ctx.playerRotations()),
        false
      ))
    }
    return state
  }

  private avoidDirection (): BlockPos | null {
    for (let i = 0; i < 15; i++) {
      const state = this.ctx.world().getBlockState(this.ctx.playerFeet().below(i))
      if (state.getBlock().name === 'ladder') {
        const facing = Direction.byName(String(state.getValue('facing')))
        return facing === null ? null : facing.getUnitVec3i()
      }
    }
    return null
  }

  protected override safeToCancelState (state: MovementState): boolean {
    // if we haven't started walking off the edge yet, or if we're in the process of breaking blocks before doing the fall
    // then it's safe to cancel this
    return this.ctx.playerFeet().equals(this.src) || state.getStatus() !== MovementStatus.RUNNING
  }

  private static buildPositionsToBreak (src: BetterBlockPos, dest: BetterBlockPos): BetterBlockPos[] {
    const diffX = src.getX() - dest.getX()
    const diffZ = src.getZ() - dest.getZ()
    const diffY = Math.abs(src.getY() - dest.getY())
    const toBreak: BetterBlockPos[] = new Array(diffY + 2)
    for (let i = 0; i < toBreak.length; i++) {
      toBreak[i] = new BetterBlockPos(src.getX() - diffX, src.getY() + 1 - i, src.getZ() - diffZ)
    }
    return toBreak
  }

  protected override prepared (state: MovementState): boolean {
    if (state.getStatus() === MovementStatus.WAITING) {
      return true
    }
    // only break if one of the first three needs to be broken
    // specifically ignore the last one which might be water
    for (let i = 0; i < 4 && i < this.positionsToBreak.length; i++) {
      if (!MovementHelper.canWalkThrough(this.ctx, this.positionsToBreak[i]!)) {
        return super.prepared(state)
      }
    }
    return true
  }
}

