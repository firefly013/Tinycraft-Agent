// Ported from Baritone (LGPL-3.0): src/main/java/baritone/selection/SelectionManager.java
// (SelectionRenderer is a client-only renderer and is intentionally omitted in this headless port.)

import type { IBaritone } from '../api/IBaritone'
import type { ISelection } from '../api/selection/ISelection'
import type { ISelectionManager } from '../api/selection/ISelectionManager'
import { BetterBlockPos } from '../api/utils/BetterBlockPos'
import type { Direction } from '../api/utils/Direction'
import { Selection } from './Selection'

export class SelectionManager implements ISelectionManager {
  private readonly selections: ISelection[] = []
  private selectionsArr: ISelection[] = []

  constructor (_baritone?: IBaritone) {
    // Upstream registers SelectionRenderer here; rendering is client-only.
  }

  private resetSelectionsArr (): void {
    this.selectionsArr = [...this.selections]
  }

  addSelection (selection: ISelection): ISelection
  addSelection (pos1: BetterBlockPos, pos2: BetterBlockPos): ISelection
  addSelection (first: ISelection | BetterBlockPos, second?: BetterBlockPos): ISelection {
    const selection = second === undefined
      ? first as ISelection
      : new Selection(first as BetterBlockPos, second)
    this.selections.push(selection)
    this.resetSelectionsArr()
    return selection
  }

  removeSelection (selection: ISelection): ISelection {
    const index = this.selections.indexOf(selection)
    if (index !== -1) {
      this.selections.splice(index, 1)
    }
    this.resetSelectionsArr()
    return selection
  }

  removeAllSelections (): ISelection[] {
    const removed = this.getSelections()
    this.selections.length = 0
    this.resetSelectionsArr()
    return removed
  }

  getSelections (): ISelection[] {
    return this.selectionsArr
  }

  getOnlySelection (): ISelection | null {
    if (this.selections.length === 1) {
      return this.selections[0]!
    }
    return null
  }

  getLastSelection (): ISelection | null {
    return this.selections.length > 0 ? this.selections[this.selections.length - 1]! : null
  }

  expand (selection: ISelection, direction: Direction, blocks: number): ISelection | null {
    return this.replaceSelection(selection, current => current.expand(direction, blocks))
  }

  contract (selection: ISelection, direction: Direction, blocks: number): ISelection | null {
    return this.replaceSelection(selection, current => current.contract(direction, blocks))
  }

  shift (selection: ISelection, direction: Direction, blocks: number): ISelection | null {
    return this.replaceSelection(selection, current => current.shift(direction, blocks))
  }

  private replaceSelection (
    selection: ISelection,
    replacement: (current: ISelection) => ISelection
  ): ISelection | null {
    const index = this.selections.indexOf(selection)
    if (index === -1) {
      return null
    }
    const next = replacement(selection)
    this.selections[index] = next
    this.resetSelectionsArr()
    return next
  }
}
