// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/movement/movements/MovementParkour.java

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
import { MutableMoveResult } from '../../../utils/pathing/MutableMoveResult'
import {
  COST_INF,
  WALK_ONE_BLOCK_COST,
  SPRINT_ONE_BLOCK_COST
} from '../../../api/pathing/movement/ActionCosts'
import type { Settings } from '../../../api/Settings'
import { getInventoryBehavior } from '../InventoryHelper'
import type { BlockState } from '../../../utils/BlockState'

const EMPTY: BetterBlockPos[] = []

export class MovementParkour extends Movement {
  private readonly direction: Direction
  private readonly dist: number
  private readonly ascend: boolean

  private constructor (baritone: IBaritone, src: BetterBlockPos, dist: number, dir: Direction, ascend: boolean) {
    super(
      baritone,
      src,
      src.relative(dir, dist).above(ascend ? 1 : 0),
      EMPTY,
      src.relative(dir, dist).below(ascend ? 0 : 1)
    )
    this.direction = dir
    this.dist = dist
    this.ascend = ascend
  }

  /**
   * Reconstructs the exact parkour movement from a worker path step (no world access).
   * dist/ascend come from the worker-authoritative src/dest; direction from the Moves entry.
   */
  static recreate (baritone: IBaritone, src: BetterBlockPos, dist: number, direction: Direction, ascend: boolean): MovementParkour {
    return new MovementParkour(baritone, src, dist, direction, ascend)
  }

  static cost (context: CalculationContext, src: BetterBlockPos, direction: Direction): MovementParkour
  static cost (context: CalculationContext, x: number, y: number, z: number, dir: Direction, res: MutableMoveResult): void
  static cost (
    context: CalculationContext,
    a: BetterBlockPos | number,
    b?: Direction | number,
    c?: number,
    d?: Direction | MutableMoveResult,
    e?: MutableMoveResult
  ): MovementParkour | void {
    if (typeof a === 'number') {
      MovementParkour.costInternal(context, a, b as number, c as number, d as Direction, e as MutableMoveResult)
      return
    }
    const src = a
    const direction = b as Direction
    const res = new MutableMoveResult()
    MovementParkour.costInternal(context, src.x, src.y, src.z, direction, res)
    const dist = Math.abs(res.x - src.x) + Math.abs(res.z - src.z)
    return new MovementParkour(context.getBaritone(), src, dist, direction, res.y > src.y)
  }

  private static costInternal (
    context: CalculationContext, x: number, y: number, z: number, dir: Direction, res: MutableMoveResult
  ): void {
    if (!context.allowParkour) {
      return
    }
    if (!context.allowJumpAtBuildLimit && y >= context.maxY) {
      return
    }
    const settings = context.settings
    const xDiff = dir.getStepX()
    const zDiff = dir.getStepZ()
    if (!MovementHelper.fullyPassable(context, x + xDiff, y, z + zDiff)) {
      // most common case at the top -- the adjacent block isn't air
      return
    }
    const adj = context.get(x + xDiff, y - 1, z + zDiff)
    if (MovementHelper.canWalkOn(context, x + xDiff, y - 1, z + zDiff, adj)) { // don't parkour if we could just traverse (for now)
      // second most common case -- we could just traverse not parkour
      return
    }
    if (MovementHelper.avoidWalkingInto(adj, settings) && !MovementHelper.isWater(adj)) { // magma sucks
      return
    }
    if (!MovementHelper.fullyPassable(context, x + xDiff, y + 1, z + zDiff)) {
      return
    }
    if (!MovementHelper.fullyPassable(context, x + xDiff, y + 2, z + zDiff)) {
      return
    }
    if (!MovementHelper.fullyPassable(context, x, y + 2, z)) {
      return
    }
    const standingOn = context.get(x, y - 1, z)
    if (MovementHelper.isClimbable(standingOn.getBlock()) || MovementHelper.isStair(standingOn.getBlock()) ||
      MovementHelper.isBottomSlab(standingOn)) {
      return
    }
    // we can't jump from (frozen) water with assumeWalkOnWater because we can't be sure it will be frozen
    if (context.assumeWalkOnWater && !standingOn.getFluidState().isEmpty() &&
      !MovementHelper.isWaterloggedSolidTop(standingOn)) {
      return
    }
    if (!context.get(x, y, z).getFluidState().isEmpty()) {
      return // can't jump out of water
    }
    let maxJump: number
    if (context.allowWalkOnMagmaBlocks && context.frostWalker === 0 && standingOn.getBlock().name === 'magma_block') {
      maxJump = 2
    } else if (standingOn.getBlock().name === 'soul_sand') {
      maxJump = 2 // 1 block gap
    } else if (context.canSprint) {
      maxJump = 4
    } else {
      maxJump = 3
    }

    // check parkour jumps from smallest to largest for obstacles/walls and landing positions
    let verifiedMaxJump = 1 // i - 1 (when i = 2)
    for (let i = 2; i <= maxJump; i++) {
      const destX = x + xDiff * i
      const destZ = z + zDiff * i

      // check head/feet
      if (!MovementHelper.fullyPassable(context, destX, y + 1, destZ)) {
        break
      }
      if (!MovementHelper.fullyPassable(context, destX, y + 2, destZ)) {
        break
      }

      // check for ascend landing position
      const destInto = context.bsi.get0(destX, y, destZ)
      if (!MovementHelper.fullyPassable(context, destX, y, destZ, destInto)) {
        if (i <= 3 && context.allowParkourAscend && context.canSprint &&
          MovementHelper.canWalkOn(context, destX, y, destZ, destInto) &&
          MovementParkour.checkOvershootSafety(context.bsi, destX + xDiff, y + 1, destZ + zDiff, settings)) {
          res.x = destX
          res.y = y + 1
          res.z = destZ
          res.cost = i * SPRINT_ONE_BLOCK_COST + context.jumpPenalty +
            context.waterPathPenalty(x, y, z, res.x, res.y, res.z)
          return
        }
        break
      }

      // check for flat landing position
      const landingOn = context.bsi.get0(destX, y - 1, destZ)
      // farmland needs to be canWalkOn otherwise farm can never work at all, but we want to specifically disallow ending a jump on farmland haha
      // frostwalker works here because we can't jump from possibly unfrozen water
      if ((landingOn.getBlock().name !== 'farmland' && MovementHelper.canWalkOn(context, destX, y - 1, destZ, landingOn)) ||
        (Math.min(16, context.frostWalker + 2) >= i && MovementHelper.canUseFrostWalker(context, landingOn))) {
        if (MovementParkour.checkOvershootSafety(context.bsi, destX + xDiff, y, destZ + zDiff, settings)) {
          res.x = destX
          res.y = y
          res.z = destZ
          res.cost = MovementParkour.costFromJumpDistance(i) + context.jumpPenalty +
            context.waterPathPenalty(x, y, z, res.x, res.y, res.z)
          return
        }
        break
      }

      if (!MovementHelper.fullyPassable(context, destX, y + 3, destZ)) {
        break
      }

      verifiedMaxJump = i
    }

    // parkour place starts here
    if (!context.allowParkourPlace) {
      return
    }
    // check parkour jumps from largest to smallest for positions to place blocks
    for (let i = verifiedMaxJump; i > 1; i--) {
      const destX = x + i * xDiff
      const destZ = z + i * zDiff
      const toReplace = context.get(destX, y - 1, destZ)
      const placeCost = context.costOfPlacingAt(destX, y - 1, destZ, toReplace)
      if (placeCost >= COST_INF) {
        continue
      }
      if (!MovementHelper.isReplaceable(destX, y - 1, destZ, toReplace, context.bsi)) {
        continue
      }
      if (!MovementParkour.checkOvershootSafety(context.bsi, destX + xDiff, y, destZ + zDiff, settings)) {
        continue
      }
      for (let j = 0; j < 5; j++) {
        const againstDir = Movement.HORIZONTALS_BUT_ALSO_DOWN_____SO_EVERY_DIRECTION_EXCEPT_UP[j]!
        const againstX = destX + againstDir.getStepX()
        const againstY = y - 1 + againstDir.getStepY()
        const againstZ = destZ + againstDir.getStepZ()
        if (againstX === destX - xDiff && againstZ === destZ - zDiff) { // we can't turn around that fast
          continue
        }
        if (MovementHelper.canPlaceAgainst(context, againstX, againstY, againstZ)) {
          res.x = destX
          res.y = y
          res.z = destZ
          res.cost = MovementParkour.costFromJumpDistance(i) + placeCost + context.jumpPenalty +
            context.waterPathPenalty(x, y, z, res.x, res.y, res.z)
          return
        }
      }
    }
  }

  private static checkOvershootSafety (bsi: BlockStateInterface, x: number, y: number, z: number, settings: Settings): boolean {
    // we're going to walk into these two blocks after the landing of the parkour anyway, so make sure they aren't avoidWalkingInto
    return !MovementHelper.avoidWalkingInto(bsi.get0(x, y, z), settings) &&
      !MovementHelper.avoidWalkingInto(bsi.get0(x, y + 1, z), settings)
  }

  private static costFromJumpDistance (dist: number): number {
    switch (dist) {
      case 2:
        return WALK_ONE_BLOCK_COST * 2 // IDK LOL
      case 3:
        return WALK_ONE_BLOCK_COST * 3
      case 4:
        return SPRINT_ONE_BLOCK_COST * 4
      default:
        throw new Error('IllegalStateException: LOL ' + dist)
    }
  }

  override calculateCost (context: CalculationContext): number {
    const res = new MutableMoveResult()
    MovementParkour.costInternal(context, this.src.x, this.src.y, this.src.z, this.direction, res)
    if (res.x !== this.dest.x || res.y !== this.dest.y || res.z !== this.dest.z) {
      return COST_INF
    }
    return res.cost
  }

  protected override calculateValidPositions (): Set<BetterBlockPos> {
    const positions: BetterBlockPos[] = []
    for (let i = 0; i <= this.dist; i++) {
      for (let y = 0; y < 2; y++) {
        positions.push(this.src.relative(this.direction, i).above(y))
      }
    }
    return validPositionSet(...positions)
  }

  protected override safeToCancelState (state: MovementState): boolean {
    // once this movement is instantiated, the state is default to PREPPING
    // but once it's ticked for the first time it changes to RUNNING
    // since we don't really know anything about momentum, it suffices to say Parkour can only be canceled on the 0th tick
    return state.getStatus() !== MovementStatus.RUNNING
  }

  override updateState (state: MovementState): MovementState {
    super.updateState(state)
    if (state.getStatus() !== MovementStatus.RUNNING) {
      return state
    }
    if (this.ctx.playerFeet().y < this.src.y) {
      // we have fallen
      this.baritone.logDebug('sorry')
      return state.setStatus(MovementStatus.UNREACHABLE)
    }
    if (!MovementHelper.openDoors(this.ctx, state, this.src, this.src.relative(this.direction))) {
      return state
    }
    if (this.dist >= 4 || this.ascend) {
      state.setInput(Input.SPRINT, true)
    }
    if (this.baritone.settings().allowWalkOnMagmaBlocks.value &&
      !MovementHelper.hasFrostWalker(this.ctx) &&
      this.ctx.world().getBlockState(this.ctx.playerFeet().below()).getBlock().name === 'magma_block') {
      state.setInput(Input.SNEAK, true)
    }

    MovementHelper.moveTowards(this.ctx, state, this.dest)
    if (this.ctx.playerFeet().equals(this.dest)) {
      const d = BlockStateInterface.getBlock(this.ctx, this.dest)
      if (d.name === 'vine' || d.name === 'ladder') {
        // it physically hurt me to add support for parkour jumping onto a vine
        // but i did it anyway
        return state.setStatus(MovementStatus.SUCCESS)
      }
      if (this.ctx.player().position().y - this.ctx.playerFeet().getY() < 0.094) { // lilypads
        state.setStatus(MovementStatus.SUCCESS)
      }
    } else if (!this.ctx.playerFeet().equals(this.src)) {
      if (this.ctx.playerFeet().equals(this.src.relative(this.direction)) ||
        this.ctx.player().position().y - this.src.y > 0.0001) {
        if (this.baritone.settings().allowPlace.value // see PR #3775
          && getInventoryBehavior(this.baritone).hasGenericThrowaway()
          && !MovementHelper.canWalkOn(this.ctx, this.dest.below())
          && !this.ctx.player().onGround()
          && MovementHelper.attemptToPlaceABlock(state, this.baritone, this.dest.below(), true, false) === PlaceResult.READY_TO_PLACE
        ) {
          // go in the opposite order to check DOWN before all horizontals -- down is preferable because you don't have to look to the side while in midair, which could mess up the trajectory
          state.setInput(Input.CLICK_RIGHT, true)
        }
        // prevent jumping too late by checking for ascend
        if (this.dist === 3 && !this.ascend) { // this is a 2 block gap, dest = src + direction * 3
          const xDiff = (this.src.x + 0.5) - this.ctx.player().position().x
          const zDiff = (this.src.z + 0.5) - this.ctx.player().position().z
          const distFromStart = Math.max(Math.abs(xDiff), Math.abs(zDiff))
          if (distFromStart < 0.7) {
            return state
          }
        }

        state.setInput(Input.JUMP, true)
      } else if (!this.ctx.playerFeet().equals(this.dest.relative(this.direction, -1))) {
        state.setInput(Input.SPRINT, false)
        if (this.ctx.playerFeet().equals(this.src.relative(this.direction, -1))) {
          MovementHelper.moveTowards(this.ctx, state, this.src)
        } else {
          MovementHelper.moveTowards(this.ctx, state, this.src.relative(this.direction, -1))
        }
      }
    }
    return state
  }
}
