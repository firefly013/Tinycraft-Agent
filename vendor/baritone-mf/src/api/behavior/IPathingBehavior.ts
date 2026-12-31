// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/behavior/IPathingBehavior.java

import { AbstractGameEventListener } from '../event/listener/AbstractGameEventListener'
import type { Goal } from '../pathing/goals/Goal'
import type { IPath } from '../pathing/calc/IPath'
import type { IPathExecutor } from '../pathing/path/IPathExecutor'
import type { IPathFinder } from '../pathing/calc/IPathFinder'
import type { IBehavior } from './IBehavior'
import type { BetterBlockPos } from '../utils/BetterBlockPos'
import type { PathFailureReason } from '../utils/PathCalculationResult'

/**
 * Abstract class (not interface) so the upstream default methods exist with the same names.
 * Upstream Optional<T> becomes T | null.
 */
export abstract class IPathingBehavior extends AbstractGameEventListener implements IBehavior {
  ticksRemainingInSegment (includeCurrentMovement: boolean = true): number | null {
    const current = this.getCurrent()
    if (current === null) {
      return null
    }
    const start = includeCurrentMovement ? current.getPosition() : current.getPosition() + 1
    return current.getPath().ticksRemainingFrom(start)
  }

  abstract estimatedTicksToGoal(): number | null

  abstract getGoal(): Goal | null

  abstract isPathing(): boolean

  hasPath (): boolean {
    return this.getCurrent() !== null
  }

  abstract cancelEverything(): boolean

  abstract forceCancel(): void

  getPath (): IPath | null {
    return this.getCurrent()?.getPath() ?? null
  }

  abstract getInProgress(): IPathFinder | null

  abstract getCurrent(): IPathExecutor | null

  abstract getNext(): IPathExecutor | null

  /**
   * Starting block of the current path (see PathingBehavior#pathStart). On the concrete
   * upstream class rather than IPathingBehavior, but processes call it through
   * IBaritone#getPathingBehavior().
   */
  abstract pathStart(): BetterBlockPos

  /** Last failed search reason (proven exhausted vs timeout); null when unavailable/success. */
  getLastCalcFailureReason (): PathFailureReason | null {
    return null
  }

  /** Whether the latest search tick ended in a retryable timeout. */
  calcTimedOutLastTick (): boolean {
    return false
  }
}
