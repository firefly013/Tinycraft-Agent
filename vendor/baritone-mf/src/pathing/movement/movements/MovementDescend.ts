// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/movement/movements/MovementDescend.java

import { Vec3 } from 'vec3'
import type { IBaritone } from '../../../api/IBaritone'
import { MovementStatus } from '../../../api/pathing/movement/MovementStatus'
import { BetterBlockPos } from '../../../api/utils/BetterBlockPos'
import { BlockPos } from '../../../api/utils/BlockPos'
import { RotationUtils } from '../../../utils/RotationUtils'
import { Input } from '../../../api/utils/input/Input'
import { BlockStateInterface } from '../../../utils/BlockStateInterface'
import { Movement, validPositionSet } from '../Movement'
import { MovementHelper } from '../MovementHelper'
import { MovementState, MovementTarget } from '../MovementState'
import type { CalculationContext } from '../CalculationContext'
import { MutableMoveResult } from '../../../utils/pathing/MutableMoveResult'
import {
  COST_INF,
  CENTER_AFTER_FALL_COST,
  FALL_N_BLOCKS_COST,
  WALK_OFF_BLOCK_COST,
  WALK_ONE_BLOCK_COST,
  WALK_ONE_OVER_SOUL_SAND_COST,
  LADDER_DOWN_ONE_COST
} from '../../../api/pathing/movement/ActionCosts'
import type { BlockState } from '../../../utils/BlockState'

export class MovementDescend extends Movement {
  private numTicks = 0
  private forceSafeModeFlag = false

  constructor (baritone: IBaritone, start: BetterBlockPos, end: BetterBlockPos) {
    super(baritone, start, end, [end.above(2), end.above(), end], end.below())
  }

  override reset (): void {
    super.reset()
    this.numTicks = 0
    this.forceSafeModeFlag = false
  }

  /**
   * Called by PathExecutor if needing safeMode can only be detected with knowledge about the next movement
   */
  forceSafeMode (): void {
    this.forceSafeModeFlag = true
  }

  override calculateCost (context: CalculationContext): number {
    const result = new MutableMoveResult()
    MovementDescend.cost(context, this.src.x, this.src.y, this.src.z, this.dest.x, this.dest.z, result)
    if (result.y !== this.dest.y) {
      return COST_INF // doesn't apply to us, this position is a fall not a descend
    }
    return result.cost
  }

  protected override calculateValidPositions (): Set<BetterBlockPos> {
    return validPositionSet(this.src, this.dest.above(), this.dest)
  }

  static cost (
    context: CalculationContext, x: number, y: number, z: number,
    destX: number, destZ: number, res: MutableMoveResult
  ): void {
    let totalCost = 0
    const destDown = context.get(destX, y - 1, destZ)
    totalCost += MovementHelper.getMiningDurationTicks(context, destX, y - 1, destZ, destDown, false)
    if (totalCost >= COST_INF) {
      return
    }
    totalCost += MovementHelper.getMiningDurationTicks(context, destX, y, destZ, false)
    if (totalCost >= COST_INF) {
      return
    }
    totalCost += MovementHelper.getMiningDurationTicks(context, destX, y + 1, destZ, true) // only the top block in the 3 we need to mine needs to consider the falling blocks above
    if (totalCost >= COST_INF) {
      return
    }

    const fromDown = context.get(x, y - 1, z).getBlock()
    if (MovementHelper.isClimbable(fromDown)) {
      return
    }

    const below = context.get(destX, y - 2, destZ)
    if (!MovementHelper.canWalkOn(context, destX, y - 2, destZ, below)) {
      MovementDescend.dynamicFallCost(context, x, y, z, destX, destZ, totalCost, below, res)
      return
    }

    if (destDown.getBlock().name === 'ladder' || destDown.getBlock().name === 'vine') {
      return
    }
    if (MovementHelper.canUseFrostWalker(context, destDown)) { // no need to check assumeWalkOnWater
      return // the water will freeze when we try to walk into it
    }

    // we walk half the block plus 0.3 to get to the edge, then we walk the other 0.2 while simultaneously falling (math.max because of how it's in parallel)
    let walk = WALK_OFF_BLOCK_COST
    if (fromDown.name === 'soul_sand') {
      // use this ratio to apply the soul sand speed penalty to our 0.8 block distance
      walk *= WALK_ONE_OVER_SOUL_SAND_COST / WALK_ONE_BLOCK_COST
    }
    totalCost += walk + Math.max(FALL_N_BLOCKS_COST[1]!, CENTER_AFTER_FALL_COST)
    res.x = destX
    res.y = y - 1
    res.z = destZ
    res.cost = totalCost + context.waterPathPenalty(x, y, z, destX, y - 1, destZ)
  }

  static dynamicFallCost (
    context: CalculationContext, x: number, y: number, z: number,
    destX: number, destZ: number, frontBreak: number, below: BlockState, res: MutableMoveResult
  ): boolean {
    if (frontBreak !== 0 && MovementHelper.isFallingBlock(context.get(destX, y + 2, destZ).getBlock())) {
      // if frontBreak is 0 we can actually get through this without updating the falling block and making it actually fall
      // but if frontBreak is nonzero, we're breaking blocks in front, so don't let anything fall through this column,
      // and potentially replace the water we're going to fall into
      return false
    }
    if (!MovementHelper.canWalkThrough(context, destX, y - 2, destZ, below)) {
      return false
    }
    let costSoFar = 0
    let effectiveStartHeight = y
    for (let fallHeight = 3; ; fallHeight++) {
      const newY = y - fallHeight
      if (newY < context.minY) {
        // when pathing in the end, where you could plausibly fall into the void
        // this check prevents it from getting the block at y=(below whatever the minimum height is) and crashing
        return false
      }
      const reachedMinimum = fallHeight >= context.minFallHeight
      const ontoBlock = context.get(destX, newY, destZ)
      const unprotectedFallHeight = fallHeight - (y - effectiveStartHeight)
      const tentativeCost = WALK_OFF_BLOCK_COST + FALL_N_BLOCKS_COST[unprotectedFallHeight]! + frontBreak + costSoFar
      if (reachedMinimum && MovementHelper.isWater(ontoBlock) && !MovementHelper.isWaterloggedSolidTop(ontoBlock)) {
        // Water landings obey the same fall-height bound as solid landings: the water surface is
        // the top of block newY, so a fall of `unprotectedFallHeight - 1` blocks is allowed.
        if (unprotectedFallHeight > context.maxFallHeightNoWater + 1) {
          return false
        }
        if (!MovementHelper.canWalkThrough(context, destX, newY, destZ, ontoBlock)) {
          return false
        }
        if (context.assumeWalkOnWater) {
          return false // TODO fix
        }
        if (MovementHelper.isFlowing(destX, newY, destZ, ontoBlock, context.bsi)) {
          return false // TODO flowing check required here?
        }
        if (!MovementHelper.canWalkOn(context, destX, newY - 1, destZ)) {
          // we could punch right through the water into something else
          return false
        }
        // found a fall into water
        res.x = destX
        res.y = newY
        res.z = destZ
        res.cost = tentativeCost + context.waterPathPenalty(x, y, z, destX, newY, destZ)
        return false
      }
      if (reachedMinimum && context.allowFallIntoLava && MovementHelper.isLava(ontoBlock)) {
        // found a fall into lava
        res.x = destX
        res.y = newY
        res.z = destZ
        res.cost = tentativeCost + context.waterPathPenalty(x, y, z, destX, newY, destZ)
        return false
      }
      if (unprotectedFallHeight <= 11 && MovementHelper.isClimbable(ontoBlock.getBlock())) {
        // if fall height is greater than or equal to 11, we don't actually grab on to vines or ladders. the more you know
        // this effectively "resets" our falling speed
        costSoFar += FALL_N_BLOCKS_COST[unprotectedFallHeight - 1]!
        costSoFar += LADDER_DOWN_ONE_COST
        effectiveStartHeight = newY
        continue
      }
      if (MovementHelper.canWalkThrough(context, destX, newY, destZ, ontoBlock)) {
        continue
      }
      if (!MovementHelper.canWalkOn(context, destX, newY, destZ, ontoBlock)) {
        return false
      }
      if (MovementHelper.isBottomSlab(ontoBlock)) {
        return false // falling onto a half slab is really glitchy, and can cause more fall damage than we'd expect
      }
      if (reachedMinimum && unprotectedFallHeight <= context.maxFallHeightNoWater + 1) {
        // fallHeight = 4 means onto.up() is 3 blocks down, which is the max
        res.x = destX
        res.y = newY + 1
        res.z = destZ
        res.cost = tentativeCost + context.waterPathPenalty(x, y, z, destX, newY + 1, destZ)
        return false
      }
      if (reachedMinimum && context.hasWaterBucket && unprotectedFallHeight <= context.maxFallHeightBucket + 1) {
        if (MovementHelper.isLiquidBlockContainerAcceptingWater(ontoBlock)) {
          return false // the water would go into this block instead of on top of it
        }
        res.x = destX
        res.y = newY + 1 // this is the block we're falling onto, so dest is +1
        res.z = destZ
        res.cost = tentativeCost + context.placeBucketCost() +
          context.waterPathPenalty(x, y, z, destX, newY + 1, destZ)
        return true
      } else {
        return false
      }
    }
  }

  override updateState (state: MovementState): MovementState {
    super.updateState(state)
    if (state.getStatus() !== MovementStatus.RUNNING) {
      return state
    }

    const playerFeet = this.ctx.playerFeet()
    const fakeDest = new BlockPos(
      this.dest.getX() * 2 - this.src.getX(),
      this.dest.getY(),
      this.dest.getZ() * 2 - this.src.getZ()
    )
    if ((playerFeet.equals(this.dest) || playerFeet.equals(fakeDest)) &&
      (MovementHelper.isLiquid(this.ctx, this.dest) || this.ctx.player().position().y - this.dest.getY() < 0.5)) { // lilypads
      // Wait until we're actually on the ground before saying we're done because sometimes we continue to fall if the next action starts immediately
      return state.setStatus(MovementStatus.SUCCESS)
    }

    if (!MovementHelper.openDoors(this.ctx, state, this.src, this.dest.above())) {
      return state
    }

    if (this.safeMode()) {
      const destX = (this.src.getX() + 0.5) * 0.17 + (this.dest.getX() + 0.5) * 0.83
      const destZ = (this.src.getZ() + 0.5) * 0.17 + (this.dest.getZ() + 0.5) * 0.83
      state.setTarget(new MovementTarget(
        RotationUtils.calcRotationFromVec3d(
          this.ctx.playerHead(),
          new Vec3(destX, this.dest.getY(), destZ),
          this.ctx.playerRotations()
        ).withPitch(this.ctx.playerRotations().getPitch()),
        false
      )).setInput(Input.MOVE_FORWARD, true)
      return state
    }
    const pos = this.ctx.player().position()
    const diffX = pos.x - (this.dest.getX() + 0.5)
    const diffZ = pos.z - (this.dest.getZ() + 0.5)
    const ab = Math.sqrt(diffX * diffX + diffZ * diffZ)
    const x = pos.x - (this.src.getX() + 0.5)
    const z = pos.z - (this.src.getZ() + 0.5)
    const fromStart = Math.sqrt(x * x + z * z)

    state.setInput(Input.SNEAK,
      this.baritone.settings().allowWalkOnMagmaBlocks.value &&
      this.ctx.world().getBlockState(this.ctx.player().blockPosition().below()).getBlock().name === 'magma_block' &&
      !MovementHelper.hasFrostWalker(this.ctx))

    if (!playerFeet.equals(this.dest) || ab > 0.25) {
      if (this.numTicks++ < 20 && fromStart < 1.25) {
        MovementHelper.moveTowards(this.ctx, state, fakeDest)
      } else {
        MovementHelper.moveTowards(this.ctx, state, this.dest)
      }
    }
    return state
  }

  safeMode (): boolean {
    if (this.forceSafeModeFlag) {
      return true
    }
    // (dest - src) + dest is offset 1 more in the same direction
    // so it's the block we'd need to worry about running into if we decide to sprint straight through this descend
    const into = this.dest.subtract(this.src.below()).offset(this.dest)
    if (this.skipToAscend()) {
      // if dest extends into can't walk through, but the two above are can walk through, then we can overshoot and glitch in that weird way
      return true
    }
    for (let y = 0; y <= 2; y++) { // we could hit any of the three blocks
      if (MovementHelper.avoidWalkingInto(BlockStateInterface.get(this.ctx, into.above(y)), this.baritone.settings())) {
        return true
      }
    }
    return false
  }

  skipToAscend (): boolean {
    const into = this.dest.subtract(this.src.below()).offset(this.dest)
    return !MovementHelper.canWalkThrough(this.ctx, new BetterBlockPos(into)) &&
      MovementHelper.canWalkThrough(this.ctx, new BetterBlockPos(into).above()) &&
      MovementHelper.canWalkThrough(this.ctx, new BetterBlockPos(into).above(2))
  }
}
