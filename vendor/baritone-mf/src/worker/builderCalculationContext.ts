// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/BuilderProcess.java
//
// Worker-side mirror of BuilderCalculationContext. The path worker has no ISchematic instance
// or main-thread world snapshot at search time, so the main thread freezes the schematic's
// per-cell desired state ids into BuilderContextSnapshot; the cost overrides below are copied
// method-for-method from BuilderCalculationContext.

import { CalculationContext } from '../pathing/movement/CalculationContext'
import { COST_INF } from '../api/pathing/movement/ActionCosts'
import { BlockState } from '../utils/BlockState'
import { valid } from '../utils/BuilderStateMatch'
import type { IBaritone } from '../api/IBaritone'
import type { BuilderContextSnapshot } from './protocol'

export class WorkerBuilderCalculationContext extends CalculationContext {
  private readonly builder: BuilderContextSnapshot
  private readonly placeableStateIds: ReadonlySet<number>

  constructor (baritone: IBaritone, builder: BuilderContextSnapshot) {
    super(baritone, true)
    this.builder = builder
    this.placeableStateIds = new Set(builder.placeableStateIds)
  }

  getSchematic (x: number, y: number, z: number, _current: BlockState): BlockState | null {
    const localX = x - this.builder.origin[0]
    const localY = y - this.builder.origin[1]
    const localZ = z - this.builder.origin[2]
    if (
      localX < 0 || localX >= this.builder.widthX ||
      localY < 0 || localY >= this.builder.heightY ||
      localZ < 0 || localZ >= this.builder.lengthZ
    ) {
      return null
    }
    const stateId = this.builder.schematicStates[
      (localY * this.builder.lengthZ + localZ) * this.builder.widthX + localX
    ]!
    if (stateId < 0) {
      return null
    }
    return BlockState.fromStateId(stateId)
  }

  override costOfPlacingAt (x: number, y: number, z: number, current: BlockState): number {
    if (this.isPossiblyProtected(x, y, z) || !this.worldBorder.canPlaceAt(x, z)) {
      return COST_INF
    }
    const sch = this.getSchematic(x, y, z, current)
    if (sch !== null) {
      if (sch.isAir()) {
        return this.builder.placeBlockCost * this.builder.placeIncorrectBlockPenaltyMultiplier
      }
      if (this.placeableStateIds.has(sch.stateId)) {
        return 0
      }
      if (!this.builder.hasThrowaway) {
        return COST_INF
      }
      return this.builder.placeBlockCost * 1.5 * this.builder.placeIncorrectBlockPenaltyMultiplier
    }
    return this.builder.hasThrowaway ? this.builder.placeBlockCost : COST_INF
  }

  override breakCostMultiplierAt (x: number, y: number, z: number, current: BlockState): number {
    if ((!this.allowBreak && !this.allowBreakAnyway.includes(current.getBlock().name)) ||
      this.isPossiblyProtected(x, y, z)) {
      return COST_INF
    }
    const sch = this.getSchematic(x, y, z, current)
    if (sch !== null) {
      if (sch.isAir()) {
        return 1
      }
      if (valid(this.settings, this.bsi.get0(x, y, z), sch, false)) {
        return this.builder.breakCorrectBlockPenaltyMultiplier
      }
      return 1
    }
    return 1
  }
}
