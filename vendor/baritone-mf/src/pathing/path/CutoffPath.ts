// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/path/CutoffPath.java

import { IPath } from '../../api/pathing/calc/IPath'
import type { Goal } from '../../api/pathing/goals/Goal'
import type { IMovement } from '../../api/pathing/movement/IMovement'
import type { BetterBlockPos } from '../../api/utils/BetterBlockPos'

/**
 * A path truncated to a sub-range of positions/movements. Extends IPath directly (upstream extends
 * PathBase) to avoid a runtime import cycle with PathBase, which constructs CutoffPath; cutoff
 * delegation forwards to the wrapped path.
 */
export class CutoffPath extends IPath {
  private readonly path: BetterBlockPos[]

  private readonly movementsList: IMovement[]

  private readonly numNodes: number

  private readonly goal: Goal

  private readonly prev: IPath

  constructor (prev: IPath, firstPositionToInclude: number, lastPositionToInclude?: number) {
    super()
    let from = firstPositionToInclude
    let to = lastPositionToInclude
    if (to === undefined) {
      from = 0
      to = firstPositionToInclude
    }
    this.prev = prev
    this.path = prev.positions().slice(from, to + 1)
    this.movementsList = prev.movements().slice(from, to)
    this.numNodes = prev.getNumNodesConsidered()
    this.goal = prev.getGoal()
    this.sanityCheck()
  }

  override cutoffAtLoadedChunks (bsi: unknown): IPath {
    return this.prev.cutoffAtLoadedChunks(bsi)
  }

  override staticCutoff (destination: Goal): IPath {
    return this.prev.staticCutoff(destination)
  }

  getGoal (): Goal {
    return this.goal
  }

  movements (): IMovement[] {
    return this.movementsList
  }

  positions (): BetterBlockPos[] {
    return this.path
  }

  getNumNodesConsidered (): number {
    return this.numNodes
  }
}
