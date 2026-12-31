// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/movement/IMovement.java

import type { BetterBlockPos } from '../../utils/BetterBlockPos'
import type { BlockPos } from '../../utils/BlockPos'
import type { MovementStatus } from './MovementStatus'

export interface IMovement {
  getCost(): number
  update(): MovementStatus
  reset(): void
  resetBlockCache(): void
  safeToCancel(): boolean
  calculatedWhileLoaded(): boolean
  getSrc(): BetterBlockPos
  getDest(): BetterBlockPos
  getDirection(): BlockPos
}
