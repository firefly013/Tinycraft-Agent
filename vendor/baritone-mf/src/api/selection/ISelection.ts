// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/selection/ISelection.java

import type { BetterBlockPos } from '../utils/BetterBlockPos'
import type { Vec3i } from '../Settings'
import type { AABB } from '../utils/AABB'
import type { Direction } from '../utils/Direction'

/**
 * A selection is an immutable object representing the current selection. The selection is commonly used for certain
 * types of build commands, however it can be used for anything.
 */
export interface ISelection {
  /**
   * @return The first corner of this selection. This is meant to preserve the user's original first corner.
   */
  pos1(): BetterBlockPos

  /**
   * @return The second corner of this selection. This is meant to preserve the user's original second corner.
   */
  pos2(): BetterBlockPos

  /**
   * @return The {@link BetterBlockPos} with the lowest x, y, and z position in the selection.
   */
  min(): BetterBlockPos

  /**
   * @return The opposite corner from the {@link #min()}.
   */
  max(): BetterBlockPos

  /**
   * @return The size of this ISelection.
   */
  size(): Vec3i

  /**
   * @return An {@link AABB} encompassing all blocks in this selection.
   */
  aabb(): AABB

  /**
   * Returns a new {@link ISelection} expanded in the specified direction by the specified number of blocks.
   */
  expand(direction: Direction, blocks: number): ISelection

  /**
   * Returns a new {@link ISelection} contracted in the specified direction by the specified number of blocks.
   *
   * Note that, for example, if the direction specified is UP, the bottom of the selection will be shifted up. If it
   * is DOWN, the top of the selection will be shifted down.
   */
  contract(direction: Direction, blocks: number): ISelection

  /**
   * Returns a new {@link ISelection} shifted in the specified direction by the specified number of blocks. This moves
   * the whole selection.
   */
  shift(direction: Direction, blocks: number): ISelection
}
