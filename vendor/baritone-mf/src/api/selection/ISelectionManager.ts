// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/selection/ISelectionManager.java

import type { BetterBlockPos } from '../utils/BetterBlockPos'
import type { Direction } from '../utils/Direction'
import type { ISelection } from './ISelection'

/**
 * The selection manager handles setting Baritone's selections. You can set the selection here, as well as retrieving
 * the current selection.
 */
export interface ISelectionManager {
  /**
   * Adds a new selection. The added selection is returned.
   */
  addSelection(selection: ISelection): ISelection

  /**
   * Adds a new {@link ISelection} constructed from the given block positions. The new selection is returned.
   */
  addSelection(pos1: BetterBlockPos, pos2: BetterBlockPos): ISelection

  /**
   * Removes the selection from the current selections.
   * @return The removed selection.
   */
  removeSelection(selection: ISelection): ISelection

  /**
   * Removes all selections.
   * @return The selections that were removed, sorted from oldest to newest.
   */
  removeAllSelections(): ISelection[]

  /**
   * @return The current selections, sorted from oldest to newest.
   */
  getSelections(): ISelection[]

  /**
   * For anything expecting only one selection, this method is provided. However, to enforce multi-selection support,
   * this method will only return a selection if there is ONLY one.
   * @return The only selection, or null if there isn't only one.
   */
  getOnlySelection(): ISelection | null

  /**
   * This method will always return the last selection. ONLY use this if you want to, for example, modify the most
   * recent selection based on user input. ALWAYS use {@link #getOnlySelection()} or, ideally,
   * {@link #getSelections()} for retrieving the content of selections.
   * @return The last selection, or null if it doesn't exist.
   */
  getLastSelection(): ISelection | null

  /**
   * Replaces the specified {@link ISelection} with one expanded in the specified direction by the specified number of
   * blocks. Returns the new selection.
   */
  expand(selection: ISelection, direction: Direction, blocks: number): ISelection | null

  /**
   * Replaces the specified {@link ISelection} with one contracted in the specified direction by the specified number
   * of blocks. Returns the new selection.
   */
  contract(selection: ISelection, direction: Direction, blocks: number): ISelection | null

  /**
   * Replaces the specified {@link ISelection} with one shifted in the specified direction by the specified number of
   * blocks. Returns the new selection.
   */
  shift(selection: ISelection, direction: Direction, blocks: number): ISelection | null
}
