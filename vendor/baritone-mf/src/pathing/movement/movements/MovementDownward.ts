// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/movement/movements/MovementDownward.java

import type { IBaritone } from '../../../api/IBaritone'
import { MovementStatus } from '../../../api/pathing/movement/MovementStatus'
import { BetterBlockPos } from '../../../api/utils/BetterBlockPos'
import { Movement, validPositionSet } from '../Movement'
import { MovementHelper } from '../MovementHelper'
import type { MovementState } from '../MovementState'
import type { CalculationContext } from '../CalculationContext'
import { COST_INF, FALL_N_BLOCKS_COST, LADDER_DOWN_ONE_COST } from '../../../api/pathing/movement/ActionCosts'
import { BlockState, type BlockDef } from '../../../utils/BlockState'

export class MovementDownward extends Movement {
  private numTicks = 0

  constructor (baritone: IBaritone, start: BetterBlockPos, end: BetterBlockPos) {
    super(baritone, start, end, [end])
  }

  override reset (): void {
    super.reset()
    this.numTicks = 0
  }

  override calculateCost (context: CalculationContext): number {
    return MovementDownward.cost(context, this.src.x, this.src.y, this.src.z)
  }

  protected override calculateValidPositions (): Set<BetterBlockPos> {
    return validPositionSet(this.src, this.dest)
  }

  static cost (context: CalculationContext, x: number, y: number, z: number): number {
    if (!context.allowDownward) {
      return COST_INF
    }
    if (!MovementHelper.canWalkOn(context, x, y - 2, z)) {
      return COST_INF
    }
    const down: BlockState = context.get(x, y - 1, z)
    const downBlock: BlockDef = down.getBlock()
    const waterPenalty = context.waterPathPenalty(x, y, z, x, y - 1, z)
    if (downBlock.name === 'ladder' || downBlock.name === 'vine') {
      return LADDER_DOWN_ONE_COST + waterPenalty
    } else {
      // we're standing on it, while it might be block falling, it'll be air by the time we get here in the movement
      return FALL_N_BLOCKS_COST[1]! + MovementHelper.getMiningDurationTicks(context, x, y - 1, z, down, false) + waterPenalty
    }
  }

  override updateState (state: MovementState): MovementState {
    super.updateState(state)
    if (state.getStatus() !== MovementStatus.RUNNING) {
      return state
    }

    if (this.ctx.playerFeet().equals(this.dest)) {
      return state.setStatus(MovementStatus.SUCCESS)
    } else if (!this.playerInValidPosition()) {
      return state.setStatus(MovementStatus.UNREACHABLE)
    }
    const diffX = this.ctx.player().position().x - (this.dest.getX() + 0.5)
    const diffZ = this.ctx.player().position().z - (this.dest.getZ() + 0.5)
    const ab = Math.sqrt(diffX * diffX + diffZ * diffZ)

    if (this.numTicks++ < 10 && ab < 0.2) {
      return state
    }
    MovementHelper.moveTowards(this.ctx, state, this.positionsToBreak[0]!)
    return state
  }
}
