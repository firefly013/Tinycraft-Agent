// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/process/IFarmProcess.java

import type { BlockPos } from '../utils/BlockPos'
import type { IBaritoneProcess } from './IBaritoneProcess'

export interface IFarmProcess extends IBaritoneProcess {
  /**
   * Begin to search for crops to farm with in specified aria
   * from specified location.
   *
   * @param range The distance from center to farm from
   * @param pos   The center position to base the range from
   */
  farm(range: number, pos: BlockPos | null): void

  /**
   * Begin to search for nearby crops to farm.
   * Upstream default `farm()` calls `farm(0, null)`.
   */
  farm(): void

  /**
   * Begin to search for crops to farm with in specified aria
   * from the position the command was executed.
   *
   * @param range The distance to search for crops to farm
   */
  farm(range: number): void
}
