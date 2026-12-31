// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/movement/movements/MovementDiagonal.java

import type { IBaritone } from '../../../api/IBaritone'
import { MovementStatus } from '../../../api/pathing/movement/MovementStatus'
import { BetterBlockPos } from '../../../api/utils/BetterBlockPos'
import { BlockPos } from '../../../api/utils/BlockPos'
import { Direction } from '../../../api/utils/Direction'
import { Input } from '../../../api/utils/input/Input'
import { BlockStateInterface } from '../../../utils/BlockStateInterface'
import { Movement, validPositionSet } from '../Movement'
import { MovementHelper } from '../MovementHelper'
import type { MovementState } from '../MovementState'
import type { CalculationContext } from '../CalculationContext'
import { MutableMoveResult } from '../../../utils/pathing/MutableMoveResult'
import {
  COST_INF,
  CENTER_AFTER_FALL_COST,
  FALL_N_BLOCKS_COST,
  JUMP_ONE_BLOCK_COST,
  SPRINT_MULTIPLIER,
  WALK_ONE_BLOCK_COST,
  WALK_ONE_OVER_SOUL_SAND_COST,
  SNEAK_ONE_BLOCK_COST
} from '../../../api/pathing/movement/ActionCosts'
import type { BlockState } from '../../../utils/BlockState'

const SQRT_2 = Math.sqrt(2)

export class MovementDiagonal extends Movement {
  constructor (baritone: IBaritone, start: BetterBlockPos, dir1: Direction, dir2: Direction, dy: number) {
    const pos1 = start.relative(dir1)
    const pos2 = start.relative(dir2)
    const end = pos1.relative(dir2).above(dy)
    super(baritone, start, end, [pos1, pos1.above(), pos2, pos2.above(), end, end.above()])
  }

  protected override safeToCancelState (_state: MovementState): boolean {
    // too simple. backfill does not work after cornering with this
    const player = this.ctx.player()
    const offset = 0.25
    const x = player.position().x
    const y = player.position().y - 1
    const z = player.position().z
    // standard
    if (this.ctx.playerFeet().equals(this.src)) {
      return true
    }
    // both corners are walkable
    if (MovementHelper.canWalkOn(this.ctx, new BlockPos(this.src.x, this.src.y - 1, this.dest.z)) &&
      MovementHelper.canWalkOn(this.ctx, new BlockPos(this.dest.x, this.src.y - 1, this.src.z))) {
      return true
    }
    // we are in a likely unwalkable corner, check for a supporting block
    if (this.ctx.playerFeet().equals(new BetterBlockPos(this.src.x, this.src.y, this.dest.z)) ||
      this.ctx.playerFeet().equals(new BetterBlockPos(this.dest.x, this.src.y, this.src.z))) {
      return MovementHelper.canWalkOn(this.ctx, new BetterBlockPos(x + offset, y, z + offset)) ||
        MovementHelper.canWalkOn(this.ctx, new BetterBlockPos(x + offset, y, z - offset)) ||
        MovementHelper.canWalkOn(this.ctx, new BetterBlockPos(x - offset, y, z + offset)) ||
        MovementHelper.canWalkOn(this.ctx, new BetterBlockPos(x - offset, y, z - offset))
    }
    return true
  }

  override calculateCost (context: CalculationContext): number {
    const result = new MutableMoveResult()
    MovementDiagonal.cost(context, this.src.x, this.src.y, this.src.z, this.dest.x, this.dest.z, result)
    if (result.y !== this.dest.y) {
      return COST_INF // doesn't apply to us, this position is incorrect
    }
    return result.cost
  }

  protected override calculateValidPositions (): Set<BetterBlockPos> {
    const diagA = new BetterBlockPos(this.src.x, this.src.y, this.dest.z)
    const diagB = new BetterBlockPos(this.dest.x, this.src.y, this.src.z)
    if (this.dest.y < this.src.y) {
      return validPositionSet(this.src, this.dest.above(), diagA, diagB, this.dest, diagA.below(), diagB.below())
    }
    if (this.dest.y > this.src.y) {
      return validPositionSet(this.src, this.src.above(), diagA, diagB, this.dest, diagA.above(), diagB.above())
    }
    return validPositionSet(this.src, this.dest, diagA, diagB)
  }

  static cost (
    context: CalculationContext, x: number, y: number, z: number,
    destX: number, destZ: number, res: MutableMoveResult
  ): void {
    const settings = context.settings
    const destIntoUpper = context.get(destX, y + 1, destZ)
    if (!MovementHelper.canWalkThrough(context, destX, y + 1, destZ, destIntoUpper)) {
      return
    }
    const destInto = context.get(destX, y, destZ)
    let fromDown: BlockState
    let ascend = false
    let destWalkOn: BlockState
    let descend = false
    let frostWalker = false
    let sneaking = false
    if (!MovementHelper.canWalkThrough(context, destX, y, destZ, destInto)) {
      ascend = true
      if (!context.allowDiagonalAscend || !MovementHelper.canWalkThrough(context, x, y + 2, z) ||
        !MovementHelper.canWalkOn(context, destX, y, destZ, destInto) ||
        !MovementHelper.canWalkThrough(context, destX, y + 2, destZ)) {
        return
      }
      destWalkOn = destInto
      fromDown = context.get(x, y - 1, z)
    } else {
      destWalkOn = context.get(destX, y - 1, destZ)
      fromDown = context.get(x, y - 1, z)
      const standingOnABlock = MovementHelper.mustBeSolidToWalkOn(context, x, y - 1, z, fromDown)
      frostWalker = standingOnABlock && MovementHelper.canUseFrostWalker(context, destWalkOn)
      if (!frostWalker && !MovementHelper.canWalkOn(context, destX, y - 1, destZ, destWalkOn)) {
        descend = true
        if (!context.allowDiagonalDescend || !MovementHelper.canWalkOn(context, destX, y - 2, destZ) ||
          !MovementHelper.canWalkThrough(context, destX, y - 1, destZ, destWalkOn)) {
          return
        }
      }
      frostWalker &&= !context.assumeWalkOnWater // do this after checking for descends because jesus can't prevent the water from freezing, it just prevents us from relying on the water freezing
    }
    const startState = context.get(x, y, z)
    if (MovementDiagonal.isBlockingDoor(startState, x, z, destX, destZ) ||
      MovementDiagonal.isBlockingDoor(ascend ? destIntoUpper : destInto, destX, destZ, x, z)) {
      return // Easier to just traverse instead
    }
    let multiplier = WALK_ONE_BLOCK_COST
    // For either possible soul sand, that affects half of our walking
    if (destWalkOn.getBlock().name === 'soul_sand') {
      multiplier += (WALK_ONE_OVER_SOUL_SAND_COST - WALK_ONE_BLOCK_COST) / 2
    } else if (context.allowWalkOnMagmaBlocks && destWalkOn.getBlock().name === 'magma_block') {
      if (context.frostWalker === 0) {
        sneaking = true
      }
      multiplier += sneaking ? (SNEAK_ONE_BLOCK_COST - WALK_ONE_BLOCK_COST) / 2 : 0
    } else if (frostWalker) {
      // frostwalker lets us walk on water without the penalty
    } else if (destWalkOn.getBlock().name === 'water') {
      multiplier += context.walkOnWaterOnePenalty * SQRT_2
    }
    const fromDownBlock = fromDown.getBlock()
    if (MovementHelper.isClimbable(fromDownBlock)) {
      return
    }
    if (fromDownBlock.name === 'soul_sand') {
      multiplier += (WALK_ONE_OVER_SOUL_SAND_COST - WALK_ONE_BLOCK_COST) / 2
    } else if (context.allowWalkOnMagmaBlocks && fromDownBlock.name === 'magma_block') {
      if (context.frostWalker === 0) {
        sneaking = true
      }
      multiplier += sneaking ? (SNEAK_ONE_BLOCK_COST - WALK_ONE_BLOCK_COST) / 2 : 0
    }
    const cuttingOver1 = context.get(x, y - 1, destZ)
    if ((!context.allowWalkOnMagmaBlocks && cuttingOver1.getBlock().name === 'magma_block') ||
      MovementHelper.isLava(cuttingOver1)) {
      return
    }
    const cuttingOver2 = context.get(destX, y - 1, z)
    if ((!context.allowWalkOnMagmaBlocks && cuttingOver2.getBlock().name === 'magma_block') ||
      MovementHelper.isLava(cuttingOver2)) {
      return
    }
    let water = false
    const startIn = startState.getBlock()
    if (MovementHelper.isWater(startState) || MovementHelper.isWater(destInto)) {
      if (ascend) {
        return
      }
      // Ignore previous multiplier
      // Whatever we were walking on (possibly soul sand) doesn't matter as we're actually floating on water
      // Not even touching the blocks below
      multiplier = context.waterWalkSpeed
      water = true
    }
    const pb0 = context.get(x, y, destZ)
    const pb2 = context.get(destX, y, z)
    if (ascend) {
      const ATop = MovementHelper.canWalkThrough(context, x, y + 2, destZ)
      const AMid = MovementHelper.canWalkThrough(context, x, y + 1, destZ)
      let ALow = MovementHelper.canWalkThrough(context, x, y, destZ, pb0)
      const BTop = MovementHelper.canWalkThrough(context, destX, y + 2, z)
      const BMid = MovementHelper.canWalkThrough(context, destX, y + 1, z)
      let BLow = MovementHelper.canWalkThrough(context, destX, y, z, pb2)
      ALow &&= !MovementDiagonal.isBlockingDoor(pb0, x, destZ, destX, z)
      BLow &&= !MovementDiagonal.isBlockingDoor(pb2, destX, z, x, destZ)
      const pb1Ascend = context.get(x, y + 1, destZ)
      const pb3Ascend = context.get(destX, y + 1, z)
      if ((!(ATop && AMid && ALow) && !(BTop && BMid && BLow)) // no option
        || MovementHelper.avoidWalkingInto(pb0, settings) // bad
        || MovementHelper.avoidWalkingInto(pb2, settings) // bad
        || MovementHelper.avoidWalkingInto(pb1Ascend, settings) // bad
        || MovementHelper.avoidWalkingInto(pb3Ascend, settings) // bad
        || (ATop && AMid && MovementHelper.canWalkOn(context, x, y, destZ, pb0)) // we could just ascend
        || (BTop && BMid && MovementHelper.canWalkOn(context, destX, y, z, pb2)) // we could just ascend
        || (!ATop && AMid && ALow) // head bonk A
        || (!BTop && BMid && BLow)) { // head bonk B
        return
      }
      res.cost = multiplier * SQRT_2 + JUMP_ONE_BLOCK_COST + context.jumpPenalty +
        context.waterPathPenalty(x, y, z, destX, y + 1, destZ)
      res.x = destX
      res.z = destZ
      res.y = y + 1
      return
    }
    let optionA = MovementHelper.getMiningDurationTicks(context, x, y, destZ, pb0, false)
    let optionB = MovementHelper.getMiningDurationTicks(context, destX, y, z, pb2, false)
    optionA += MovementDiagonal.isBlockingDoor(pb0, x, destZ, destX, z) ? 1 : 0
    optionB += MovementDiagonal.isBlockingDoor(pb2, destX, z, x, destZ) ? 1 : 0
    if (optionA !== 0 && optionB !== 0) {
      return
    }
    const pb1 = context.get(x, y + 1, destZ)
    optionA += MovementHelper.getMiningDurationTicks(context, x, y + 1, destZ, pb1, true)
    if (optionA !== 0 && optionB !== 0) {
      return
    }
    const pb3 = context.get(destX, y + 1, z)
    if (optionA === 0 &&
      ((MovementHelper.avoidWalkingInto(pb2, settings) && pb2.getBlock().name !== 'water') ||
        MovementHelper.avoidWalkingInto(pb3, settings))) {
      return
    }
    optionB += MovementHelper.getMiningDurationTicks(context, destX, y + 1, z, pb3, true)
    if (optionA !== 0 && optionB !== 0) {
      return
    }
    if (optionB === 0 &&
      ((MovementHelper.avoidWalkingInto(pb0, settings) && pb0.getBlock().name !== 'water') ||
        MovementHelper.avoidWalkingInto(pb1, settings))) {
      return
    }
    if (optionA !== 0 || optionB !== 0) {
      multiplier *= SQRT_2 - 0.001 // TODO tune
      if (MovementHelper.isClimbable(startIn)) {
        // edging around doesn't work if doing so would climb a ladder or vine instead of moving sideways
        return
      }
    } else {
      // only can sprint if not edging around
      if (context.canSprint && !water && !sneaking) {
        // If we aren't edging around anything, and we aren't in water
        // We can sprint =D
        // Don't check for soul sand, since we can sprint on that too
        multiplier *= SPRINT_MULTIPLIER
      }
    }
    res.cost = multiplier * SQRT_2
    if (descend) {
      res.cost += Math.max(FALL_N_BLOCKS_COST[1]!, CENTER_AFTER_FALL_COST)
      res.y = y - 1
    } else {
      res.y = y
    }
    res.x = destX
    res.z = destZ
    res.cost += context.waterPathPenalty(x, y, z, res.x, res.y, res.z)
  }

  override updateState (state: MovementState): MovementState {
    super.updateState(state)
    if (state.getStatus() !== MovementStatus.RUNNING) {
      return state
    }

    if (this.ctx.playerFeet().equals(this.dest)) {
      return state.setStatus(MovementStatus.SUCCESS)
    } else if (!this.playerInValidPosition() &&
      !(MovementHelper.isLiquid(this.ctx, this.src) && this.getValidPositions().has(this.ctx.playerFeet().above()))) {
      return state.setStatus(MovementStatus.UNREACHABLE)
    }

    if (!MovementDiagonal.isBlockingDoor(
      BlockStateInterface.get(this.ctx, new BetterBlockPos(this.src.x, this.src.y, this.dest.z)),
      this.src.x, this.dest.z, this.dest.x, this.src.z
    ) && (!MovementHelper.openDoors(this.ctx, state, this.src, new BetterBlockPos(this.src.x, this.src.y, this.dest.z)) ||
      !MovementHelper.openDoors(this.ctx, state, new BetterBlockPos(this.src.x, this.dest.y, this.dest.z), this.dest))) {
      return state
    }
    if (!MovementDiagonal.isBlockingDoor(
      BlockStateInterface.get(this.ctx, new BetterBlockPos(this.dest.x, this.src.y, this.src.z)),
      this.dest.x, this.src.z, this.src.x, this.dest.z
    ) && (!MovementHelper.openDoors(this.ctx, state, this.src, new BetterBlockPos(this.dest.x, this.src.y, this.src.z)) ||
      !MovementHelper.openDoors(this.ctx, state, new BetterBlockPos(this.dest.x, this.dest.y, this.src.z), this.dest))) {
      return state
    }

    if (this.dest.y > this.src.y && this.ctx.player().position().y < this.src.y + 0.1 && this.ctx.player().horizontalCollision) {
      state.setInput(Input.JUMP, true)
    }
    if (this.sprint()) {
      state.setInput(Input.SPRINT, true)
    }
    state.setInput(Input.SNEAK,
      this.baritone.settings().allowWalkOnMagmaBlocks.value &&
      MovementHelper.steppingOnBlocks(this.ctx).some(block =>
        this.ctx.world().getBlockState(block).getBlock().name === 'magma_block') &&
      !MovementHelper.hasFrostWalker(this.ctx))
    MovementHelper.moveTowards(this.ctx, state, this.dest)
    return state
  }

  private sprint (): boolean {
    if (MovementHelper.isLiquid(this.ctx, this.ctx.playerFeet()) && !this.baritone.settings().sprintInWater.value) {
      return false
    }
    for (let i = 0; i < 4; i++) {
      if (!MovementHelper.canWalkThrough(this.ctx, this.positionsToBreak[i]!)) {
        return false
      }
    }
    return true
  }

  protected override prepared (_state: MovementState): boolean {
    return true
  }

  override toBreak (bsi: BlockStateInterface): BlockPos[] {
    if (this.toBreakCached !== null) {
      return this.toBreakCached
    }
    const result: BlockPos[] = []
    for (let i = 4; i < 6; i++) {
      const pos = this.positionsToBreak[i]!
      if (!MovementHelper.canWalkThrough(bsi, pos.x, pos.y, pos.z, this.baritone.settings())) {
        result.push(pos)
      }
    }
    this.toBreakCached = result
    return result
  }

  override toWalkInto (bsi: BlockStateInterface): BlockPos[] {
    if (this.toWalkIntoCached === null) {
      this.toWalkIntoCached = []
    }
    const result: BlockPos[] = []
    for (let i = 0; i < 4; i++) {
      const pos = this.positionsToBreak[i]!
      if (!MovementHelper.canWalkThrough(bsi, pos.x, pos.y, pos.z, this.baritone.settings())) {
        result.push(pos)
      }
    }
    this.toWalkIntoCached = result
    return this.toWalkIntoCached
  }

  /**
   * We can always pass wooden doors in src or dest and we can also pass wooden doors in the A or B
   * columns, unless their hinge points towards the other column.
   */
  private static isBlockingDoor (state: BlockState, doorX: number, doorZ: number, otherX: number, otherZ: number): boolean {
    if (!MovementHelper.isDoor(state)) {
      return false
    }
    const facingName = String(state.getValue('facing'))
    const facing = Direction.byName(facingName)
    if (facing === null) throw new Error(`Unknown door facing ${facingName}`)
    const ox = facing.getStepX()
    const oz = facing.getStepZ()

    let nbrX: number
    let nbrZ: number
    if (state.getValue('hinge') === 'left') {
      nbrX = doorX - ox + oz
      nbrZ = doorZ - oz - ox
    } else {
      nbrX = doorX - ox - oz
      nbrZ = doorZ - oz + ox
    }

    return nbrX === otherX && nbrZ === otherZ
  }
}
