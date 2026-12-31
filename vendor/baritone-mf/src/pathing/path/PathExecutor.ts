// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/path/PathExecutor.java

import { Vec3 } from 'vec3'
import type { IBaritone } from '../../api/IBaritone'
import type { IPlayerContext } from '../../api/utils/IPlayerContext'
import type { IPath } from '../../api/pathing/calc/IPath'
import type { IPathExecutor } from '../../api/pathing/path/IPathExecutor'
import { MovementStatus } from '../../api/pathing/movement/MovementStatus'
import { COST_INF } from '../../api/pathing/movement/ActionCosts'
import type { IMovement } from '../../api/pathing/movement/IMovement'
import { BlockPos } from '../../api/utils/BlockPos'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import { Input } from '../../api/utils/input/Input'
import { BlockStateInterface } from '../../utils/BlockStateInterface'
import { RotationUtils } from '../../utils/RotationUtils'
import { VecUtils } from '../../utils/VecUtils'
import { Movement } from '../movement/Movement'
import { MovementHelper } from '../movement/MovementHelper'
import { MovementState } from '../movement/MovementState'
import type { CalculationContext } from '../movement/CalculationContext'
import type { IPathFinder } from '../../api/pathing/calc/IPathFinder'
import { MovementAscend } from '../movement/movements/MovementAscend'
import { MovementDescend } from '../movement/movements/MovementDescend'
import { MovementDiagonal } from '../movement/movements/MovementDiagonal'
import { MovementFall } from '../movement/movements/MovementFall'
import { MovementParkour } from '../movement/movements/MovementParkour'
import { MovementTraverse } from '../movement/movements/MovementTraverse'
import { SprintJump } from './SprintJump'
import { SplicedPath } from './SplicedPath'
import { CutoffPath } from './CutoffPath'

/**
 * The in-progress search surface PathingBehavior exposes: upstream AbstractNodeCostSearch on the
 * main thread, WorkerSearch (the path worker adapter) in this port.
 */
export interface InProgressSearch extends IPathFinder {
  getStart(): BetterBlockPos
  cancel(): void
}

/**
 * Minimal surface PathExecutor needs from PathingBehavior.
 */
export interface PathingBehaviorLike {
  readonly baritone: IBaritone
  readonly ctx: IPlayerContext
  getInProgress(): InProgressSearch | null
  secretInternalGetCalculationContext(): CalculationContext
}

type Tuple<A, B> = readonly [A, B]

class BlockPosSet extends Set<BlockPos> {
  override has (value: BlockPos): boolean {
    if (super.has(value)) return true
    for (const pos of this) {
      if (pos.equals(value)) return true
    }
    return false
  }

  override add (value: BlockPos): this {
    if (!this.has(value)) {
      super.add(value)
    }
    return this
  }
}

function containsPos (set: Set<BetterBlockPos>, pos: BetterBlockPos): boolean {
  if (set.has(pos)) return true
  for (const candidate of set) {
    if (candidate.equals(pos)) return true
  }
  return false
}

function blockPosListEquals (a: BlockPos[], b: BlockPos[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (!a[i]!.equals(b[i]!)) return false
  }
  return true
}

/**
 * Behavior to execute a precomputed path
 *
 * @author leijurv
 */
export class PathExecutor implements IPathExecutor {
  private static readonly MAX_MAX_DIST_FROM_PATH = 3
  private static readonly MAX_DIST_FROM_PATH = 2

  /**
   * Default value is equal to 10 seconds. It's find to decrease it, but it must be at least 5.5s (110 ticks).
   * For more information, see issue #102.
   */
  private static readonly MAX_TICKS_AWAY = 200

  private readonly path: IPath
  private pathPosition: number
  private ticksAway = 0
  private ticksOnCurrent = 0
  private currentMovementOriginalCostEstimate: number | null = null
  private costEstimateIndex: number | null = null
  private isFailed = false
  private recalcBP = true
  private toBreakSet: Set<BlockPos> = new BlockPosSet()
  private toPlaceSet: Set<BlockPos> = new BlockPosSet()
  private toWalkIntoSet: Set<BlockPos> = new BlockPosSet()

  private readonly behavior: PathingBehaviorLike
  private readonly ctx: IPlayerContext

  private sprintNextTick = false
  private flight: SprintJump | null = null

  constructor (behavior: PathingBehaviorLike, path: IPath) {
    this.behavior = behavior
    this.ctx = behavior.ctx
    this.path = path
    this.pathPosition = 0
  }

  /**
   * Tick this executor
   *
   * @return True if a movement just finished (and the player is therefore in a "stable" state, like,
   * not sneaking out over lava), false otherwise
   */
  onTick (): boolean {
    if (this.flight !== null && this.fly()) {
      return false // mid air is not a stable state, no matter what the movement we left behind thinks
    }
    if (this.pathPosition === this.path.length() - 1) {
      this.pathPosition++
    }
    if (this.pathPosition >= this.path.length()) {
      return true // stop bugging me, I'm done
    }
    const movement = this.path.movements()[this.pathPosition] as Movement
    const whereAmI = this.ctx.playerFeet()
    if (!containsPos(movement.getValidPositions(), whereAmI)) {
      for (let i = 0; i < this.pathPosition && i < this.path.length(); i++) { // this happens for example when you lag out and get teleported back a couple blocks
        if (containsPos((this.path.movements()[i] as Movement).getValidPositions(), whereAmI)) {
          const previousPos = this.pathPosition
          this.pathPosition = i
          for (let j = this.pathPosition; j <= previousPos; j++) {
            this.path.movements()[j]!.reset()
          }
          this.onChangeInPathPosition()
          this.onTick()
          return false
        }
      }
      for (let i = this.pathPosition + 3; i < this.path.length() - 1; i++) { // dont check pathPosition+1. the movement tells us when it's done (e.g. sneak placing)
        // also don't check pathPosition+2 because reasons
        if (containsPos((this.path.movements()[i] as Movement).getValidPositions(), whereAmI)) {
          if (i - this.pathPosition > 2) {
            this.logDebug(`Skipping forward ${i - this.pathPosition} steps, to ${i}`)
          }
          // System.out.println("Double skip sundae");
          this.pathPosition = i - 1
          this.onChangeInPathPosition()
          this.onTick()
          return false
        }
      }
    }
    const status = this.closestPathPos(this.path)
    if (this.possiblyOffPath(status, PathExecutor.MAX_DIST_FROM_PATH)) {
      this.ticksAway++
      console.log(`FAR AWAY FROM PATH FOR ${this.ticksAway} TICKS. Current distance: ${status[0]}. Threshold: ${PathExecutor.MAX_DIST_FROM_PATH}`)
      if (this.ticksAway > PathExecutor.MAX_TICKS_AWAY) {
        this.logDebug('Too far away from path for too long, cancelling path')
        this.cancel()
        return false
      }
    } else {
      this.ticksAway = 0
    }
    if (this.possiblyOffPath(status, PathExecutor.MAX_MAX_DIST_FROM_PATH)) { // ok, stop right away, we're way too far.
      this.logDebug('too far from path')
      this.cancel()
      return false
    }
    // long start = System.nanoTime() / 1000000L;
    const settings = this.behavior.baritone.settings()
    const bsi = new BlockStateInterface(this.ctx.world(), this.ctx.worldData(), {
      useTheRealWorld: !settings.pathThroughCachedOnly.value,
      worldBorder: this.ctx.world().getWorldBorder?.()
    })
    for (let i = this.pathPosition - 10; i < this.pathPosition + 10; i++) {
      if (i < 0 || i >= this.path.movements().length) {
        continue
      }
      const m = this.path.movements()[i] as Movement
      const prevBreak = m.toBreak(bsi)
      const prevPlace = m.toPlace(bsi)
      const prevWalkInto = m.toWalkInto(bsi)
      m.resetBlockCache()
      if (!blockPosListEquals(prevBreak, m.toBreak(bsi))) {
        this.recalcBP = true
      }
      if (!blockPosListEquals(prevPlace, m.toPlace(bsi))) {
        this.recalcBP = true
      }
      if (!blockPosListEquals(prevWalkInto, m.toWalkInto(bsi))) {
        this.recalcBP = true
      }
    }
    if (this.recalcBP) {
      const newBreak = new BlockPosSet()
      const newPlace = new BlockPosSet()
      const newWalkInto = new BlockPosSet()
      for (let i = this.pathPosition; i < this.path.movements().length; i++) {
        const m = this.path.movements()[i] as Movement
        for (const pos of m.toBreak(bsi)) {
          newBreak.add(pos)
        }
        for (const pos of m.toPlace(bsi)) {
          newPlace.add(pos)
        }
        for (const pos of m.toWalkInto(bsi)) {
          newWalkInto.add(pos)
        }
      }
      this.toBreakSet = newBreak
      this.toPlaceSet = newPlace
      this.toWalkIntoSet = newWalkInto
      this.recalcBP = false
    }
    if (this.pathPosition < this.path.movements().length - 1) {
      const next = this.path.movements()[this.pathPosition + 1]!
      if (!bsi.worldContainsLoadedChunk(next.getDest().x, next.getDest().z)) {
        this.logDebug('Pausing since destination is at edge of loaded chunks')
        this.clearKeys()
        return true
      }
    }
    const canCancel = movement.safeToCancel()
    if (this.costEstimateIndex === null || this.costEstimateIndex !== this.pathPosition) {
      this.costEstimateIndex = this.pathPosition
      // do this only once, when the movement starts, and deliberately get the cost as cached when this path was calculated, not the cost as it is right now
      this.currentMovementOriginalCostEstimate = movement.getCost()
      for (let i = 1; i < settings.costVerificationLookahead.value && this.pathPosition + i < this.path.length() - 1; i++) {
        if ((this.path.movements()[this.pathPosition + i] as Movement).calculateCost(this.behavior.secretInternalGetCalculationContext()) >= COST_INF && canCancel) {
          this.logDebug('Something has changed in the world and a future movement has become impossible. Cancelling.')
          this.cancel()
          return true
        }
      }
    }
    const currentCost = movement.recalculateCost(this.behavior.secretInternalGetCalculationContext())
    if (currentCost >= COST_INF && canCancel) {
      this.logDebug('Something has changed in the world and this movement has become impossible. Cancelling.')
      this.cancel()
      return true
    }
    if (!movement.calculatedWhileLoaded() && currentCost - this.currentMovementOriginalCostEstimate! > settings.maxCostIncrease.value && canCancel) {
      // don't do this if the movement was calculated while loaded
      // that means that this isn't a cache error, it's just part of the path interfering with a later part
      this.logDebug(`Original cost ${this.currentMovementOriginalCostEstimate} current cost ${currentCost}. Cancelling.`)
      this.cancel()
      return true
    }
    if (this.shouldPause()) {
      this.logDebug('Pausing since current best path is a backtrack')
      this.clearKeys()
      return true
    }
    const movementStatus = movement.update()
    if (movementStatus === MovementStatus.UNREACHABLE || movementStatus === MovementStatus.FAILED) {
      this.logDebug(`Movement returns status ${movementStatus}`)
      this.cancel()
      return true
    }
    if (movementStatus === MovementStatus.SUCCESS) {
      // System.out.println("Movement done, next path");
      this.pathPosition++
      this.onChangeInPathPosition()
      this.onTick()
      return true
    } else {
      this.sprintNextTick = this.shouldSprintNextTick()
      if (!this.sprintNextTick) {
        this.ctx.player().setSprinting(false) // letting go of control doesn't make you stop sprinting actually
      }
      this.ticksOnCurrent++
      if (this.ticksOnCurrent > this.currentMovementOriginalCostEstimate! + settings.movementTimeoutTicks.value) {
        // only cancel if the total time has exceeded the initial estimate
        // as you break the blocks required, the remaining cost goes down, to the point where
        // ticksOnCurrent is greater than recalculateCost + 100
        // this is why we cache cost at the beginning, and don't recalculate for this comparison every tick
        this.logDebug(`This movement has taken too long (${this.ticksOnCurrent} ticks, expected ${this.currentMovementOriginalCostEstimate}). Cancelling.`)
        this.cancel()
        return true
      }
    }
    return canCancel && this.flight === null // movement is in progress, but if it reports cancellable, PathingBehavior is good to cut onto the next path
  }

  private closestPathPos (path: IPath): Tuple<number, BlockPos | null> {
    let best = -1
    let bestPos: BlockPos | null = null
    for (const movement of path.movements()) {
      for (const pos of (movement as Movement).getValidPositions()) {
        const dist = VecUtils.entityDistanceToCenter(this.ctx.player(), pos)
        if (dist < best || best === -1) {
          best = dist
          bestPos = pos
        }
      }
    }
    return [best, bestPos]
  }

  private shouldPause (): boolean {
    const current = this.behavior.getInProgress()
    if (current === null) {
      return false
    }
    if (!this.ctx.player().onGround()) {
      return false
    }
    if (!MovementHelper.canWalkOn(this.ctx, this.ctx.playerFeet().below())) {
      // we're in some kind of sketchy situation, maybe parkouring
      return false
    }
    if (!MovementHelper.canWalkThrough(this.ctx, this.ctx.playerFeet()) || !MovementHelper.canWalkThrough(this.ctx, this.ctx.playerFeet().above())) {
      // suffocating?
      return false
    }
    if (!this.path.movements()[this.pathPosition]!.safeToCancel()) {
      return false
    }
    const currentBest = current.bestPathSoFar()
    if (currentBest === null) {
      return false
    }
    const positions = currentBest.positions()
    if (positions.length < 3) {
      return false // not long enough yet to justify pausing, its far from certain we'll actually take this route
    }
    // the first block of the next path will always overlap
    // no need to pause our very last movement when it would have otherwise cleanly exited with MovementStatus SUCCESS
    const feet = this.ctx.playerFeet()
    return positions.slice(1).some(pos => pos.equals(feet))
  }

  private possiblyOffPath (status: Tuple<number, BlockPos | null>, leniency: number): boolean {
    const distanceFromPath = status[0]
    if (distanceFromPath > leniency) {
      // when we're midair in the middle of a fall, we're very far from both the beginning and the end, but we aren't actually off path
      if (this.path.movements()[this.pathPosition] instanceof MovementFall) {
        const fallDest = this.path.positions()[this.pathPosition + 1]! // .get(pathPosition) is the block we fell off of
        return VecUtils.entityFlatDistanceToCenter(this.ctx.player(), fallDest) >= leniency // ignore Y by using flat distance
      } else {
        return true
      }
    } else {
      return false
    }
  }

  /**
   * Regardless of current path position, snap to the current player feet if possible
   *
   * @return Whether or not it was possible to snap to the current player feet
   */
  snipsnapifpossible (): boolean {
    if (!this.ctx.player().onGround() && this.ctx.world().getBlockState(this.ctx.playerFeet()).getFluidState().isEmpty()) {
      // if we're falling in the air, and not in water, don't splice
      return false
    } else {
      // we are either onGround or in liquid
      if (this.ctx.player().getDeltaMovement().y < -0.1) {
        // if we are strictly moving downwards (not stationary)
        // we could be falling through water, which could be unsafe to splice
        return false // so don't
      }
    }
    const feet = this.ctx.playerFeet()
    const index = this.path.positions().findIndex(pos => pos.equals(feet))
    if (index === -1) {
      return false
    }
    this.pathPosition = index // jump directly to current position
    this.clearKeys()
    return true
  }

  private shouldSprintNextTick (): boolean {
    const settings = this.behavior.baritone.settings()
    const inputOverrideHandler = this.behavior.baritone.getInputOverrideHandler()
    const requested = inputOverrideHandler.isInputForcedDown(Input.SPRINT)

    // we'll take it from here, no need for minecraft to see we're holding down control and sprint for us
    inputOverrideHandler.setInputForceState(Input.SPRINT, false)

    // first and foremost, if allowSprint is off, or if we don't have enough hunger, don't try and sprint
    // same thing CalculationContext.canSprint works out. this used to build a whole context every tick to read it,
    // which means a chunk provider, a ToolSet, an inventory scan and two enchantment scans for one boolean
    if (!settings.allowSprint.value || this.ctx.player().getFoodData().getFoodLevel() <= 6) {
      return false
    }
    const current = this.path.movements()[this.pathPosition]!

    if (settings.sprintJumping.value && !inputOverrideHandler.isInputForcedDown(Input.SNEAK)
      && (this.flight = SprintJump.plan(this.ctx, this.path, this.pathPosition)) !== null) {
      this.steer(true)
      return true
    }

    // traverse requests sprinting, so we need to do this check first
    if (current instanceof MovementTraverse && this.pathPosition < this.path.length() - 3) {
      const next = this.path.movements()[this.pathPosition + 1]!
      if (next instanceof MovementAscend && this.sprintableAscend(this.ctx, current, next, this.path.movements()[this.pathPosition + 2]!)) {
        if (PathExecutor.skipNow(this.ctx, current)) {
          this.logDebug('Skipping traverse to straight ascend')
          this.pathPosition++
          this.onChangeInPathPosition()
          this.onTick()
          inputOverrideHandler.setInputForceState(Input.JUMP, true)
          return true
        } else {
          this.logDebug('Too far to the side to safely sprint ascend')
        }
      }
    }

    // if the movement requested sprinting, then we're done
    if (requested) {
      if (settings.headHitters.value) {
        this.headHitJump(current)
      }
      return true
    }

    // however, descend and ascend don't request sprinting, because they don't know the context of what movement comes after it
    if (current instanceof MovementDescend) {
      if (this.pathPosition < this.path.length() - 2) {
        // keep this out of onTick, even if that means a tick of delay before it has an effect
        const next = this.path.movements()[this.pathPosition + 1]!
        if (MovementHelper.canUseFrostWalker(this.ctx, next.getDest().below())) {
          // frostwalker only works if you cross the edge of the block on ground so in some cases we may not overshoot
          // Since MovementDescend can't know the next movement we have to tell it
          if (next instanceof MovementTraverse || next instanceof MovementParkour) {
            const inventoryBehavior = this.behavior.baritone.getInventoryBehavior?.()
            const couldPlaceInstead = settings.allowPlace.value &&
              (inventoryBehavior?.hasGenericThrowaway() ?? false) &&
              next instanceof MovementParkour // traverse doesn't react fast enough
            // this is true if the next movement does not ascend or descends and goes into the same cardinal direction (N-NE-E-SE-S-SW-W-NW) as the descend
            // in that case current.getDirection() is e.g. (0, -1, 1) and next.getDirection() is e.g. (0, 0, 3) so the cross product of (0, 0, 1) and (0, 0, 3) is taken, which is (0, 0, 0) because the vectors are colinear (don't form a plane)
            // since movements in exactly the opposite direction (e.g. descend (0, -1, 1) and traverse (0, 0, -1)) would also pass this check we also have to rule out that case
            // we can do that by adding the directions because traverse is always 1 long like descend and parkour can't jump through current.getSrc().down()
            const sameFlatDirection = !current.getDirection().above().offset(next.getDirection()).equals(BlockPos.ZERO) &&
              current.getDirection().above().cross(next.getDirection()).equals(BlockPos.ZERO) // here's why you learn maths in school
            if (sameFlatDirection && !couldPlaceInstead) {
              current.forceSafeMode()
            }
          }
        }
      }
      if (current.safeMode() && !current.skipToAscend()) {
        this.logDebug('Sprinting would be unsafe')
        return false
      }

      if (this.pathPosition < this.path.length() - 2) {
        const next = this.path.movements()[this.pathPosition + 1]!
        if (next instanceof MovementAscend && current.getDirection().above().equals(next.getDirection().below())) {
          // a descend then an ascend in the same direction
          this.pathPosition++
          this.onChangeInPathPosition()
          this.onTick()
          // okay to skip clearKeys and / or onChangeInPathPosition here since this isn't possible to repeat, since it's asymmetric
          this.logDebug('Skipping descend to straight ascend')
          return true
        }
        if (this.canSprintFromDescendInto(this.ctx, current, next)) {
          if (next instanceof MovementDescend && this.pathPosition < this.path.length() - 3) {
            const nextNext = this.path.movements()[this.pathPosition + 2]!
            if (nextNext instanceof MovementDescend && !this.canSprintFromDescendInto(this.ctx, next, nextNext)) {
              return false
            }
          }
          if (this.ctx.playerFeet().equals(current.getDest())) {
            this.pathPosition++
            this.onChangeInPathPosition()
            this.onTick()
          }
          return true
        }
        // logDebug("Turning off sprinting " + movement + " " + next + " " + movement.getDirection() + " " + next.getDirection().down() + " " + next.getDirection().down().equals(movement.getDirection()));
      }
    }
    if (current instanceof MovementAscend && this.pathPosition !== 0) {
      const prev = this.path.movements()[this.pathPosition - 1]!
      if (prev instanceof MovementDescend && prev.getDirection().above().equals(current.getDirection().below())) {
        const center = current.getSrc().above()
        // playerFeet adds 0.1251 to account for soul sand
        // farmland is 0.9375
        // 0.07 is to account for farmland
        if (this.ctx.player().position().y >= center.getY() - 0.07) {
          inputOverrideHandler.setInputForceState(Input.JUMP, false)
          return true
        }
      }
      if (this.pathPosition < this.path.length() - 2 && prev instanceof MovementTraverse && this.sprintableAscend(this.ctx, prev, current, this.path.movements()[this.pathPosition + 1]!)) {
        return true
      }
    }
    if (current instanceof MovementFall) {
      const data = this.overrideFall(current)
      if (data !== null) {
        const fallDest = new BetterBlockPos(data[1])
        if (!this.path.positions().some(pos => pos.equals(fallDest))) {
          throw new Error(
            `Fall override at ${current.getSrc()} ${fallDest} returned illegal destination ${data[1]}`
          )
        }
        if (this.ctx.playerFeet().equals(fallDest)) {
          this.pathPosition = this.path.positions().findIndex(pos => pos.equals(fallDest))
          this.onChangeInPathPosition()
          this.onTick()
          return true
        }
        this.clearKeys()
        // we are not ticking the movement, so we gotta do this ourselves
        const src = current.getSrc()
        const dest = current.getDest()
        const fakeState = new MovementState()
        if (!MovementHelper.openDoors(this.ctx, fakeState, src, new BetterBlockPos(dest.x, src.y, dest.z))) {
          const forceRotations = fakeState.getTarget().hasToForceRotations()
          const rotation = fakeState.getTarget().getRotation()
          if (rotation !== null) {
            this.behavior.baritone.getLookBehavior().updateTarget(rotation, forceRotations)
          }
          fakeState.getInputStates().forEach((forced, input) => {
            this.behavior.baritone.getInputOverrideHandler().setInputForceState(input, forced)
          })
          fakeState.getInputStates().clear()
          return true
        }
        this.behavior.baritone.getLookBehavior().updateTarget(
          RotationUtils.calcRotationFromVec3d(this.ctx.playerHead(), data[0], this.ctx.playerRotations()),
          false
        )
        this.behavior.baritone.getInputOverrideHandler().setInputForceState(Input.MOVE_FORWARD, true)
        return true
      }
    }
    return false
  }

  /**
   * @return true if we're still in the air and this tick is handled
   */
  private fly (): boolean {
    const flight = this.flight!
    if (!this.ctx.player().onGround() && !this.ctx.player().isInWater() && !this.ctx.player().isInLava() && !this.ctx.player().onClimbable()
      && flight.ticks < SprintJump.MAX_TICKS && this.behavior.baritone.settings().sprintJumping.value) {
      this.steer(false)
      this.sprintNextTick = true
      return true
    }
    // we probably flew over a few movements, pick up at whichever one we came down in (diagonal side cells count).
    // anywhere else and the usual valid positions / off path recovery takes it from here
    const movements = this.path.movements()
    for (let i = this.pathPosition; i < Math.min(movements.length, this.pathPosition + flight.floors.length); i++) {
      if (containsPos((movements[i] as Movement).getValidPositions(), this.ctx.playerFeet())) {
        this.pathPosition = i
        break
      }
    }
    this.flight = null
    this.onChangeInPathPosition()
    return false
  }

  private steer (takeoff: boolean): void {
    // the movements steer at their own dest and drop W the moment our feet are a block up ("Wrong Y coordinate"),
    // which was the mid air stall, so while we're up here nobody else gets a say. space only on takeoff: letting go
    // in the air resets the vanilla 10 tick jump delay, holding it made a jump up a step (~9 ticks) wait on landing
    this.clearKeys()
    this.behavior.baritone.getLookBehavior().updateTarget(this.flight!.steer(this.ctx), false)
    const inputOverrideHandler = this.behavior.baritone.getInputOverrideHandler()
    inputOverrideHandler.setInputForceState(Input.MOVE_FORWARD, true)
    inputOverrideHandler.setInputForceState(Input.JUMP, takeoff)
  }

  /**
   * Sprint jump into a low ceiling (1x2 corridors, overhangs, etc.) for a bit of extra speed.
   * The sprint jump boost applies on the first ticks of the jump, before we bonk our head on the ceiling.
   * This runs after movement.update() has cleared and reasserted the forced inputs,
   * so a jump forced here lasts exactly one tick.
   */
  private headHitJump (current: IMovement): void {
    if (!this.canStartHeadHitting(current) || !this.underHeadBonkCeiling(current.getDirection(), this.ctx.playerFeet())
      || !this.clearOfLedgesAhead(current.getDirection())) {
      return
    }
    this.behavior.baritone.getInputOverrideHandler().setInputForceState(Input.JUMP, true)
  }

  private canStartHeadHitting (current: IMovement): boolean {
    if (!(current instanceof MovementTraverse || current instanceof MovementDiagonal) || current.getDirection().getY() !== 0) {
      return false // head hitting only applies to flat walking movements
    }
    if (current instanceof MovementDiagonal && !this.behavior.baritone.settings().headHittersDiagonal.value) {
      return false
    }
    if (!this.ctx.player().onGround() || MovementHelper.isLiquid(this.ctx, this.ctx.playerFeet())) {
      return false
    }
    if (!this.ctx.player().onGround() || MovementHelper.isLiquid(this.ctx, this.ctx.playerFeet()) || this.ctx.player().isInWater()) {
      return false // hopping in water or on a vine just sticks us to it instead
    }
    const movement = current as Movement
    if (movement.toBreakCached === null || movement.toBreakCached.length !== 0) {
      return false // breaking is like 5x slower when you're jumping
    }
    // not while sneaking either, e.g. walking on magma, a jump would break the sneak and the edge safety with it
    return !this.behavior.baritone.getInputOverrideHandler().isInputForcedDown(Input.SNEAK)
  }

  private underHeadBonkCeiling (dir: BlockPos, feet: BetterBlockPos): boolean {
    const ceiling = feet.above(2)
    if (MovementHelper.fullyPassable(this.ctx, ceiling) || !MovementHelper.isBlockNormalCube(this.ctx.world().getBlockState(ceiling))) {
      return false // not under a ceiling yet, or the thing overhead is something like a trapdoor that we can't reliably bonk against
    }
    // diagonals can enter through either face, so clear each axis separately
    return this.clearOfCeilingEntrance(feet, dir.getX(), 0) && this.clearOfCeilingEntrance(feet, 0, dir.getZ())
  }

  private clearOfCeilingEntrance (feet: BetterBlockPos, dx: number, dz: number): boolean {
    if (dx === 0 && dz === 0) {
      return true
    }
    // make sure we're fully inside the corridor before we start jumping, same idea as skipNow
    const behind = feet.offset(-dx, 0, -dz).above(2)
    if (MovementHelper.fullyPassable(this.ctx, behind)) {
      const pos = this.ctx.player().position()
      const flatDist = Math.abs(dx * (behind.getX() + 0.5 - pos.x)) + Math.abs(dz * (behind.getZ() + 0.5 - pos.z))
      return flatDist >= 0.8 // just entered, wait until we're clear of the entrance face
    }
    return true
  }

  private clearOfLedgesAhead (dir: BlockPos): boolean {
    // momentum from the head bonk can carry us an extra block or two, so don't headhit unless the next two blocks
    // in this direction are also part of the path, that way momentum can never send us off it
    for (let i = 1; i <= 2; i++) {
      if (this.pathPosition + i > this.path.length() - 2 || !this.path.movements()[this.pathPosition + i]!.getDirection().equals(dir)) {
        return false // the path turns or ends within two blocks, don't add any momentum
      }
      const next = this.path.movements()[this.pathPosition + i] as Movement
      if (next.toPlaceCached !== null && next.toPlaceCached.length !== 0) {
        return false // the movement is going to place its own support, and momentum can arrive before those blocks do
      }
      const floor = next.getDest().below()
      if (MovementHelper.isLiquid(this.ctx, floor) || !MovementHelper.canWalkOn(this.ctx, floor)) {
        return false // no real support under the destination yet: liquid (frostwalker ice hasn't frozen yet) or passable (ladders/vines have no floor at all), and momentum can't wait for it to appear
      }
    }
    return true
  }

  private overrideFall (movement: MovementFall): Tuple<Vec3, BlockPos> | null {
    const dir = movement.getDirection()
    if (dir.getY() < -3) {
      return null
    }
    if (movement.toBreakCached!.length !== 0) {
      return null // it's breaking
    }
    const flatDir = new BlockPos(dir.getX(), 0, dir.getZ())
    let i = this.pathPosition + 1
    outer:
    for (; i < this.path.length() - 1 && i < this.pathPosition + 3; i++) {
      const next = this.path.movements()[i]!
      if (!(next instanceof MovementTraverse)) {
        break
      }
      if (!flatDir.equals(next.getDirection())) {
        break
      }
      for (let y = next.getDest().y; y <= movement.getSrc().y + 1; y++) {
        const chk = new BlockPos(next.getDest().x, y, next.getDest().z)
        if (!MovementHelper.fullyPassable(this.ctx, chk)) {
          break outer
        }
      }
      if (!MovementHelper.canWalkOn(this.ctx, next.getDest().below())) {
        break
      }
    }
    i--
    if (i === this.pathPosition) {
      return null // no valid extension exists
    }
    const len = i - this.pathPosition - 0.4
    return [
      new Vec3(
        flatDir.getX() * len + movement.getDest().x + 0.5,
        movement.getDest().y,
        flatDir.getZ() * len + movement.getDest().z + 0.5
      ),
      movement.getDest().offset(flatDir.getX() * (i - this.pathPosition), 0, flatDir.getZ() * (i - this.pathPosition))
    ]
  }

  private static skipNow (ctx: IPlayerContext, current: IMovement): boolean {
    const dir = current.getDirection()
    const pos = ctx.player().position()
    const offTarget = Math.abs(dir.getX() * (current.getSrc().z + 0.5 - pos.z)) +
      Math.abs(dir.getZ() * (current.getSrc().x + 0.5 - pos.x))
    if (offTarget > 0.1) {
      return false
    }
    // we are centered
    const headBonk = current.getSrc().subtract(dir).above(2)
    if (MovementHelper.fullyPassable(ctx, headBonk)) {
      return true
    }
    // wait 0.3
    const flatDist = Math.abs(dir.getX() * (headBonk.getX() + 0.5 - pos.x)) +
      Math.abs(dir.getZ() * (headBonk.getZ() + 0.5 - pos.z))
    return flatDist > 0.8
  }

  private sprintableAscend (ctx: IPlayerContext, current: MovementTraverse, next: MovementAscend, nextnext: IMovement): boolean {
    const settings = this.behavior.baritone.settings()
    if (!settings.sprintAscends.value) {
      return false
    }
    if (!current.getDirection().equals(next.getDirection().below())) {
      return false
    }
    if (nextnext.getDirection().getX() !== next.getDirection().getX() || nextnext.getDirection().getZ() !== next.getDirection().getZ()) {
      return false
    }
    if (!MovementHelper.canWalkOn(ctx, current.getDest().below())) {
      return false
    }
    if (!MovementHelper.canWalkOn(ctx, next.getDest().below())) {
      return false
    }
    if (next.toBreakCached!.length !== 0) {
      return false // it's breaking
    }
    for (let x = 0; x < 2; x++) {
      for (let y = 0; y < 3; y++) {
        let chk: BlockPos = current.getSrc().above(y)
        if (x === 1) {
          chk = chk.offset(current.getDirection())
        }
        if (!MovementHelper.fullyPassable(ctx, chk)) {
          return false
        }
      }
    }
    if (MovementHelper.avoidWalkingInto(ctx.world().getBlockState(current.getSrc().above(3)), settings)) {
      return false
    }
    return !MovementHelper.avoidWalkingInto(ctx.world().getBlockState(next.getDest().above(2)), settings) // codacy smh my head
  }

  private canSprintFromDescendInto (ctx: IPlayerContext, current: IMovement, next: IMovement): boolean {
    if (next instanceof MovementDescend && next.getDirection().equals(current.getDirection())) {
      return true
    }
    if (!MovementHelper.canWalkOn(ctx, current.getDest().offset(current.getDirection()))) {
      return false
    }
    if (next instanceof MovementTraverse && next.getDirection().equals(current.getDirection())) {
      return true
    }
    return next instanceof MovementDiagonal && this.behavior.baritone.settings().allowOvershootDiagonalDescend.value
  }

  private onChangeInPathPosition (): void {
    this.clearKeys()
    this.ticksOnCurrent = 0
  }

  private clearKeys (): void {
    // i'm just sick and tired of this snippet being everywhere lol
    this.behavior.baritone.getInputOverrideHandler().clearAllKeys()
  }

  private cancel (): void {
    this.clearKeys()
    this.behavior.baritone.getInputOverrideHandler().getBlockBreakHelper?.().stopBreakingBlock()
    this.pathPosition = this.path.length() + 3
    this.isFailed = true
  }

  private logDebug (message: string): void {
    this.behavior.baritone.logDebug(message)
  }

  getPosition (): number {
    return this.pathPosition
  }

  trySplice (next: PathExecutor | null): PathExecutor {
    if (next === null) {
      return this.cutIfTooLong()
    }
    const spliced = SplicedPath.trySplice(this.path, next.path, false)
    if (spliced !== null) {
      if (!spliced.getDest().equals(next.getPath().getDest())) {
        throw new Error(`Path has end ${spliced.getDest()} instead of ${next.getPath().getDest()} after splicing`)
      }
      const ret = new PathExecutor(this.behavior, spliced)
      ret.pathPosition = this.pathPosition
      ret.currentMovementOriginalCostEstimate = this.currentMovementOriginalCostEstimate
      ret.costEstimateIndex = this.costEstimateIndex
      ret.ticksOnCurrent = this.ticksOnCurrent
      ret.flight = this.flight // a new path showing up doesn't make us any less airborne
      return ret
    }
    return this.cutIfTooLong() // dont actually call cutIfTooLong every tick if we won't actually use it, use a method reference
  }

  private cutIfTooLong (): PathExecutor {
    const settings = this.behavior.baritone.settings()
    if (this.pathPosition > settings.maxPathHistoryLength.value) {
      let cutoffAmt = Math.max(0, settings.pathHistoryCutoffAmount.value)
      cutoffAmt = Math.min(cutoffAmt, this.pathPosition)
      if (this.costEstimateIndex !== null) {
        cutoffAmt = Math.min(cutoffAmt, this.costEstimateIndex)
      }
      const newPath = new CutoffPath(this.path, cutoffAmt, this.path.length() - 1)
      if (!newPath.getDest().equals(this.path.getDest())) {
        throw new Error(`Path has end ${newPath.getDest()} instead of ${this.path.getDest()} after trimming its start`)
      }
      this.logDebug(`Discarding earliest segment movements, length cut from ${this.path.length()} to ${newPath.length()}`)
      const ret = new PathExecutor(this.behavior, newPath)
      ret.pathPosition = this.pathPosition - cutoffAmt
      ret.currentMovementOriginalCostEstimate = this.currentMovementOriginalCostEstimate
      if (this.costEstimateIndex !== null) {
        ret.costEstimateIndex = this.costEstimateIndex - cutoffAmt
      }
      ret.ticksOnCurrent = this.ticksOnCurrent
      ret.flight = this.flight
      return ret
    }
    return this
  }

  getPath (): IPath {
    return this.path
  }

  failed (): boolean {
    return this.isFailed
  }

  finished (): boolean {
    return this.pathPosition >= this.path.length()
  }

  toBreak (): Set<BlockPos> {
    return this.toBreakSet
  }

  toPlace (): Set<BlockPos> {
    return this.toPlaceSet
  }

  toWalkInto (): Set<BlockPos> {
    return this.toWalkIntoSet
  }

  isSprinting (): boolean {
    return this.sprintNextTick
  }
}
