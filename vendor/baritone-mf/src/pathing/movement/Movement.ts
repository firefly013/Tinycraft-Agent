// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/movement/Movement.java

import type { IBaritone } from '../../api/IBaritone'
import type { IPlayerContext } from '../../api/utils/IPlayerContext'
import type { IMovement } from '../../api/pathing/movement/IMovement'
import { MovementStatus } from '../../api/pathing/movement/MovementStatus'
import { MovementState, MovementTarget } from './MovementState'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import { BlockPos } from '../../api/utils/BlockPos'
import { Rotation } from '../../api/utils/Rotation'
import { RotationUtils } from '../../utils/RotationUtils'
import { VecUtils } from '../../utils/VecUtils'
import { BlockStateInterface } from '../../utils/BlockStateInterface'
import { AABB } from '../../api/utils/AABB'
import { Input } from '../../api/utils/input/Input'
import { MovementHelper } from './MovementHelper'
import type { CalculationContext } from './CalculationContext'
import { HORIZONTALS_BUT_ALSO_DOWN_____SO_EVERY_DIRECTION_EXCEPT_UP } from './MovementHelper'

/** Set with value-equality BetterBlockPos membership (Java HashSet uses BetterBlockPos.equals/hashCode). */
export class ValidPositions extends Set<BetterBlockPos> {
  override has (value: BetterBlockPos): boolean {
    if (super.has(value)) return true
    for (const pos of this) {
      if (pos.equals(value)) return true
    }
    return false
  }

  override add (value: BetterBlockPos): this {
    if (!this.has(value)) {
      super.add(value)
    }
    return this
  }
}

export function validPositionSet (...positions: BetterBlockPos[]): Set<BetterBlockPos> {
  const set = new ValidPositions()
  for (const pos of positions) set.add(pos)
  return set
}

export abstract class Movement implements IMovement {
  static readonly HORIZONTALS_BUT_ALSO_DOWN_____SO_EVERY_DIRECTION_EXCEPT_UP = HORIZONTALS_BUT_ALSO_DOWN_____SO_EVERY_DIRECTION_EXCEPT_UP

  protected readonly baritone: IBaritone
  protected readonly ctx: IPlayerContext

  private currentState: MovementState = new MovementState().setStatus(MovementStatus.PREPPING)

  protected readonly src: BetterBlockPos

  protected readonly dest: BetterBlockPos

  /**
   * The positions that need to be broken before this movement can ensue
   */
  protected readonly positionsToBreak: BetterBlockPos[]

  /**
   * The position where we need to place a block before this movement can ensue
   */
  protected readonly positionToPlace: BetterBlockPos | null

  private cost: number | null = null

  toBreakCached: BlockPos[] | null = null
  toPlaceCached: BlockPos[] | null = null
  toWalkIntoCached: BlockPos[] | null = null

  private validPositionsCached: Set<BetterBlockPos> | null = null

  private calculatedWhileLoadedFlag: boolean | null = null

  /** The Moves enum entry name that created this movement (set by Moves#apply0). */
  movesName: string | null = null

  protected constructor (
    baritone: IBaritone,
    src: BetterBlockPos,
    dest: BetterBlockPos,
    toBreak: BetterBlockPos[],
    toPlace: BetterBlockPos | null = null
  ) {
    this.baritone = baritone
    this.ctx = baritone.getPlayerContext()
    this.src = src
    this.dest = dest
    this.positionsToBreak = toBreak
    this.positionToPlace = toPlace
  }

  /** Upstream throws NullPointerException when called before calculateCost; preserved. */
  getCost (context?: CalculationContext): number {
    if (context !== undefined) {
      if (this.cost === null) {
        this.cost = this.calculateCost(context)
      }
      return this.cost
    }
    if (this.cost === null) {
      throw new Error('NullPointerException: movement cost accessed before calculation')
    }
    return this.cost
  }

  abstract calculateCost (context: CalculationContext): number

  recalculateCost (context: CalculationContext): number {
    this.cost = null
    return this.getCost(context)
  }

  override (cost: number): void {
    this.cost = cost
  }

  protected abstract calculateValidPositions (): Set<BetterBlockPos>

  getValidPositions (): Set<BetterBlockPos> {
    if (this.validPositionsCached === null) {
      this.validPositionsCached = this.calculateValidPositions()
      if (this.validPositionsCached === null || this.validPositionsCached === undefined) {
        throw new Error('NullPointerException: calculateValidPositions returned null')
      }
    }
    return this.validPositionsCached
  }

  protected playerInValidPosition (): boolean {
    return this.getValidPositions().has(this.ctx.playerFeet()) ||
      this.getValidPositions().has(this.baritone.getPathingBehavior().pathStart())
  }

  /**
   * Handles the execution of the latest Movement State, and offers a Status to the calling class.
   */
  update (): MovementStatus {
    this.ctx.player().getAbilities().flying = false
    this.currentState = this.updateState(this.currentState)
    const feet = this.ctx.playerFeet()
    const onSlab = this.ctx.player().onGround() &&
      (MovementHelper.isSlab(BlockStateInterface.get(this.ctx, feet).getBlock()) ||
        MovementHelper.isSlab(BlockStateInterface.get(this.ctx, feet.below()).getBlock()))
    if (MovementHelper.isLiquid(this.ctx, this.ctx.playerFeet()) || this.ctx.player().isInWater()) {
      if (this.shouldSwim()) {
        this.currentState.setInput(Input.SPRINT, true)
        this.ctx.player().setSprinting(true)
        if (this.currentState.getStatus() === MovementStatus.RUNNING && this.ctx.player().isSwimming() && !this.ctx.player().onGround()) {
          this.holdWaterline()
          this.preTurnIntoTheBend()
        } else if (!this.ctx.player().isSwimming() && this.ctx.player().onGround() && !onSlab &&
          this.ctx.player().position().y < this.dest.y + 0.6) {
          this.currentState.setInput(Input.JUMP, true)
        }
      } else {
        if (this.baritone.settings().allowSwimming.value && this.ctx.player().isSwimming()) {
          this.currentState.setInput(Input.SPRINT, false)
          this.ctx.player().setSprinting(false)
        }
        if (!onSlab && this.ctx.player().position().y < this.dest.y + 0.6) {
          this.currentState.setInput(Input.JUMP, true)
        }
      }
    }
    if (this.currentState.getStatus() === MovementStatus.PREPPING &&
      this.baritone.settings().allowWalkOnMagmaBlocks.value &&
      MovementHelper.steppingOnBlocks(this.ctx).some(block =>
        this.ctx.world().getBlockState(block).getBlock().name === 'magma_block') &&
      !MovementHelper.hasFrostWalker(this.ctx)) {
      this.currentState.setInput(Input.SNEAK, true)
    }
    if (this.ctx.player().isInWall()) {
      const selected = this.ctx.getSelectedBlock()
      if (selected !== null) {
        MovementHelper.switchToBestToolFor(this.ctx, BlockStateInterface.get(this.ctx, selected))
      }
      this.currentState.setInput(Input.CLICK_LEFT, true)
    }

    const rotation = this.currentState.getTarget().getRotation()
    if (rotation !== null) {
      this.baritone.getLookBehavior().updateTarget(rotation, this.currentState.getTarget().hasToForceRotations())
    }
    this.baritone.getInputOverrideHandler().clearAllKeys()
    this.currentState.getInputStates().forEach((forced, input) => {
      this.baritone.getInputOverrideHandler().setInputForceState(input, forced)
    })
    this.currentState.getInputStates().clear()

    if (this.currentState.getStatus().isComplete()) {
      this.baritone.getInputOverrideHandler().clearAllKeys()
    }

    return this.currentState.getStatus()
  }

  // Where the feet sit below the water surface while swimming along it (see upstream comment).
  private static readonly WATERLINE_DEPTH = 0.15
  private static readonly DEST_CLEARANCE = 0.3
  private static readonly SURFACE_AT_AIR = 100
  private static readonly SWIM_JUMP_BOOST = 0.04
  private static readonly SWIM_PULL = 0.06
  private static readonly SWIM_PULL_STEEP = 0.085
  private static readonly SWIM_STEEP_LOOK = -0.2
  private static readonly WATER_DRAG_Y = 0.8
  private static readonly WATERLINE_GAIN = 0.3
  private static readonly WATERLINE_DAMPING = 0.9
  private static readonly WATER_COAST_TICKS = 5

  private shouldSwim (): boolean {
    if (!this.baritone.settings().allowSwimming.value ||
      !this.ctx.player().isInWater() ||
      !this.baritone.settings().allowSprint.value ||
      this.ctx.player().getFoodData().getFoodLevel() <= 6) {
      return false
    }
    if (this.currentState.getStatus() === MovementStatus.PREPPING) {
      return false
    }
    if (!this.ctx.player().onGround()) {
      return true
    }
    const air = this.ctx.player().getAirSupply()
    if (this.ctx.player().isUnderWater()) {
      return air >= Movement.SURFACE_AT_AIR
    }
    return this.ctx.player().isSwimming() || air >= this.ctx.player().getMaxAirSupply()
  }

  private holdWaterline (): void {
    const feetY = this.ctx.player().position().y
    const surfaceY = feetY + this.ctx.player().getFluidHeight('water')
    const targetY = Math.max(surfaceY - Movement.WATERLINE_DEPTH, this.dest.y + Movement.DEST_CLEARANCE)
    const wanted = Movement.WATERLINE_GAIN * (targetY - feetY) -
      Movement.WATERLINE_DAMPING * this.ctx.player().getDeltaMovement().y
    let pitch = Movement.pitchForSwimVelocity(wanted)
    if (pitch === this.ctx.playerRotations().getPitch()) {
      pitch += 0.0001
    }
    const swimPitch = pitch
    const rotation = this.currentState.getTarget().getRotation()
    if (rotation !== null) {
      this.currentState.setTarget(new MovementTarget(rotation.withPitch(swimPitch), false))
    }
    this.currentState.setInput(Input.JUMP, true)
  }

  private preTurnIntoTheBend (): void {
    if (!MovementHelper.isWater(BlockStateInterface.get(this.ctx, this.dest))) {
      return
    }
    if (this.dest.x === this.src.x && this.dest.z === this.src.z) {
      return
    }
    const current = this.baritone.getPathingBehavior().getCurrent()
    if (current === null) {
      return
    }
    const positions = current.getPath().positions()
    const pos = current.getPosition()
    if (pos + 2 >= positions.length) {
      return
    }
    const next = positions[pos + 2]!
    const ax = this.dest.x - this.src.x
    const az = this.dest.z - this.src.z
    const bx = next.x - this.dest.x
    const bz = next.z - this.dest.z
    if (bx === 0 && bz === 0) {
      return
    }
    if (ax * bx + az * bz >= 0.99 * Math.hypot(ax, az) * Math.hypot(bx, bz)) {
      return
    }
    const delta = this.ctx.player().getDeltaMovement()
    const speed = Math.hypot(delta.x, delta.z)
    const p = this.ctx.player().position()
    const dist = Math.hypot(this.dest.x + 0.5 - p.x, this.dest.z + 0.5 - p.z)
    if (dist < speed * Movement.WATER_COAST_TICKS) {
      const yaw = RotationUtils.calcRotationFromVec3d(
        this.ctx.playerHead(),
        VecUtils.getBlockPosCenter(next),
        this.ctx.playerRotations()
      ).getYaw()
      const rotation = this.currentState.getTarget().getRotation()
      if (rotation !== null) {
        this.currentState.setTarget(new MovementTarget(new Rotation(yaw, rotation.getPitch()), false))
      }
    }
  }

  private static pitchForSwimVelocity (velocity: number): number {
    let look = Movement.lookForSwimVelocity(velocity, Movement.SWIM_PULL)
    if (look < Movement.SWIM_STEEP_LOOK) {
      look = Math.min(Movement.SWIM_STEEP_LOOK, Movement.lookForSwimVelocity(velocity, Movement.SWIM_PULL_STEEP))
    }
    look = Math.max(-1, Math.min(1, look))
    return -Math.asin(look) * (180 / Math.PI)
  }

  private static lookForSwimVelocity (velocity: number, pull: number): number {
    const carry = Movement.WATER_DRAG_Y * (1 - pull)
    return (velocity * (1 - carry) - carry * Movement.SWIM_JUMP_BOOST) / (Movement.WATER_DRAG_Y * pull)
  }

  protected prepared (state: MovementState): boolean {
    if (state.getStatus() === MovementStatus.WAITING) {
      return true
    }
    let somethingInTheWay = false
    for (const blockPos of this.positionsToBreak) {
      if (this.hasFallingBlockEntityAt(blockPos) &&
        this.baritone.settings().pauseMiningForFallingBlocks.value) {
        return false
      }
      if (!MovementHelper.canWalkThrough(this.ctx, blockPos)) { // can't break air, so don't try
        somethingInTheWay = true
        MovementHelper.switchToBestToolFor(this.ctx, BlockStateInterface.get(this.ctx, blockPos))
        const reachable = RotationUtils.reachable(this.ctx, blockPos, this.ctx.playerController().getBlockReachDistance())
        if (reachable !== null) {
          state.setTarget(new MovementTarget(reachable, true))
          if (this.ctx.isLookingAt(blockPos) || this.ctx.playerRotations().isReallyCloseTo(reachable)) {
            state.setInput(Input.CLICK_LEFT, true)
          }
          return false
        }
        state.setTarget(new MovementTarget(RotationUtils.calcRotationFromVec3d(
          this.ctx.playerHead(),
          VecUtils.getBlockPosCenter(blockPos),
          this.ctx.playerRotations()
        ), true))
        state.setInput(Input.CLICK_LEFT, true)
        return false
      }
    }
    if (somethingInTheWay) {
      state.setStatus(MovementStatus.UNREACHABLE)
      return true
    }
    return true
  }

  private hasFallingBlockEntityAt (blockPos: BetterBlockPos): boolean {
    const aabb = new AABB(blockPos.x, blockPos.y, blockPos.z, blockPos.x + 1, blockPos.y + 1.1, blockPos.z + 1)
    for (const entity of this.ctx.entities()) {
      if (entity.getName() === 'falling_block' && entity.getBoundingBox().intersects(aabb)) {
        return true
      }
    }
    return false
  }

  safeToCancel (): boolean {
    return this.safeToCancelState(this.currentState)
  }

  protected safeToCancelState (_currentState: MovementState): boolean {
    return true
  }

  getSrc (): BetterBlockPos {
    return this.src
  }

  getDest (): BetterBlockPos {
    return this.dest
  }

  reset (): void {
    this.currentState = new MovementState().setStatus(MovementStatus.PREPPING)
  }

  /**
   * Calculate latest movement state. Gets called once a tick.
   */
  updateState (state: MovementState): MovementState {
    if (!this.prepared(state)) {
      return state.setStatus(MovementStatus.PREPPING)
    } else if (state.getStatus() === MovementStatus.PREPPING) {
      state.setStatus(MovementStatus.WAITING)
    }

    if (state.getStatus() === MovementStatus.WAITING) {
      state.setStatus(MovementStatus.RUNNING)
    }

    return state
  }

  getDirection (): BlockPos {
    return this.getDest().subtract(this.getSrc())
  }

  checkLoadedChunk (context: CalculationContext): void {
    this.calculatedWhileLoadedFlag = context.bsi.worldContainsLoadedChunk(this.dest.x, this.dest.z)
  }

  /** Worker-path reconstruction: sets the flag captured by Path#postProcess on the worker snapshot. */
  setCalculatedWhileLoaded (loaded: boolean): void {
    this.calculatedWhileLoadedFlag = loaded
  }

  calculatedWhileLoaded (): boolean {
    if (this.calculatedWhileLoadedFlag === null) {
      throw new Error('NullPointerException: calculatedWhileLoaded checked before checkLoadedChunk')
    }
    return this.calculatedWhileLoadedFlag
  }

  resetBlockCache (): void {
    this.toBreakCached = null
    this.toPlaceCached = null
    this.toWalkIntoCached = null
  }

  toBreak (bsi: BlockStateInterface): BlockPos[] {
    if (this.toBreakCached !== null) {
      return this.toBreakCached
    }
    const result: BlockPos[] = []
    for (const positionToBreak of this.positionsToBreak) {
      if (!MovementHelper.canWalkThrough(bsi, positionToBreak.x, positionToBreak.y, positionToBreak.z, this.baritone.settings())) {
        result.push(positionToBreak)
      }
    }
    this.toBreakCached = result
    return result
  }

  toPlace (bsi: BlockStateInterface): BlockPos[] {
    if (this.toPlaceCached !== null) {
      return this.toPlaceCached
    }
    const result: BlockPos[] = []
    if (this.positionToPlace !== null &&
      !MovementHelper.canWalkOn(bsi, this.positionToPlace.x, this.positionToPlace.y, this.positionToPlace.z, this.baritone.settings())) {
      result.push(this.positionToPlace)
    }
    this.toPlaceCached = result
    return result
  }

  toWalkInto (_bsi: BlockStateInterface): BlockPos[] { // overridden by MovementDiagonal
    if (this.toWalkIntoCached === null) {
      this.toWalkIntoCached = []
    }
    return this.toWalkIntoCached
  }

  toBreakAll (): BlockPos[] {
    return this.positionsToBreak
  }
}
