// Injectable pre-break guard shared by A* search and block-break execution.
//
// A guard answers whether the block at `pos` may be broken under the current world view.
// Search passes the search context's world snapshot; execution passes the real live world and
// re-evaluates on every actual dig attempt (decision at action time).
//
// The worker thread cannot receive a function through workerData. A workerSetupModule imported
// by the path worker can call registerBreakGuard (shared through a Symbol.for key so separate
// module copies in the same thread, e.g. the worker bundle and a user module, see the same
// registration), and receive the worker's live world mirror through the `world` argument.

import type { BlockPos } from '../api/utils/BlockPos'
import type { BlockState } from '../utils/BlockState'

export interface BreakGuardWorld {
  /**
   * Monotonically increasing revision of this world view's block contents. It increments whenever
   * block states visible through the view may have changed: chunk load/unload, block update,
   * cached-chunk update/eviction or dimension reset. Within one revision getBlockState/isLoaded
   * answers are stable, so a guard may cache world reads/results keyed by this revision.
   */
  readonly revision: number
  /** Block state at world coordinates in this guard's view, or null when the chunk is not loaded. */
  getBlockState(x: number, y: number, z: number): BlockState | null
  isLoaded(x: number, z: number): boolean
}

export interface BreakGuardBlockInfo {
  readonly name: string
  readonly stateId: number
  readonly state: BlockState
}

/**
 * Returns true when the block may be broken, false to treat it as protected/unbreakable.
 */
export type BreakGuard = (
  pos: BlockPos,
  blockInfo: BreakGuardBlockInfo,
  world: BreakGuardWorld
) => boolean

const REGISTRY_KEY = Symbol.for('baritone-mf.breakGuard')

function host (): Record<symbol, unknown> {
  return globalThis as unknown as Record<symbol, unknown>
}

/** Register (or clear with null) the process/thread-wide break guard. */
export function registerBreakGuard (guard: BreakGuard | null): void {
  if (guard === null) {
    delete host()[REGISTRY_KEY]
    return
  }
  if (typeof guard !== 'function') {
    throw new Error('Break guard must be a function or null')
  }
  host()[REGISTRY_KEY] = guard
}

export function getRegisteredBreakGuard (): BreakGuard | null {
  const value = host()[REGISTRY_KEY]
  if (value === undefined || value === null) {
    return null
  }
  if (typeof value !== 'function') {
    throw new Error('Global break guard registry is not a function')
  }
  return value as BreakGuard
}
