// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/process/IElytraProcess.java

import type { BlockPos } from '../utils/BlockPos'
import type { BetterBlockPos } from '../utils/BetterBlockPos'
import type { Goal } from '../pathing/goals/Goal'
import type { IBaritoneProcess } from './IBaritoneProcess'

export interface IElytraProcess extends IBaritoneProcess {
  repackChunks(): void

  /**
   * @return Where it is currently flying to, null if not active
   */
  currentDestination(): BlockPos | null

  /**
   * @return Current active path, empty if not active or no path has been calculated yet
   */
  getPath(): BetterBlockPos[]

  pathTo(destination: BlockPos): void

  pathTo(destination: Goal | null): void

  /**
   * Resets the state of the process but will maintain the same destination and will try to keep flying
   */
  resetState(): void

  /**
   * @return true if the pathfinder is loaded and elytra is actually usable
   */
  isLoaded(): boolean

  /*
   * FOR INTERNAL USE ONLY. MAY BE REMOVED AT ANY TIME.
   */
  isSafeToCancel(): boolean
}
