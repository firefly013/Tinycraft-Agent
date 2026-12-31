// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/PathCalculationResult.java

import type { IPath } from '../pathing/calc/IPath'

export enum PathCalculationResultType {
  SUCCESS_TO_GOAL = 'SUCCESS_TO_GOAL',
  SUCCESS_SEGMENT = 'SUCCESS_SEGMENT',
  FAILURE = 'FAILURE',
  CANCELLATION = 'CANCELLATION',
  EXCEPTION = 'EXCEPTION'
}

/**
 * Why a search did not produce a path:
 * - exhausted: the search space was exhausted (proven no path under the current world view)
 * - timeout: the search stopped on its primary/failure timeout without exhausting the graph;
 *   non-terminal and retryable
 * - exception: the search/worker failed with an error (engine exception, malformed result,
 *   worker promise rejection / worker error / exit). The error text is exposed through
 *   PathingBehavior#getLastCalcError().
 */
export type PathFailureReason = 'exhausted' | 'timeout' | 'exception'

export class PathCalculationResult {
  static readonly Type = PathCalculationResultType

  private readonly path: IPath | null
  private readonly type: PathCalculationResultType
  private readonly failureReason: PathFailureReason | null

  constructor (
    type: PathCalculationResultType,
    path: IPath | null = null,
    failureReason: PathFailureReason | null = null
  ) {
    if (type === null || type === undefined) {
      throw new Error('NullPointerException: type')
    }
    this.path = path
    this.type = type
    this.failureReason = failureReason
  }

  getPath (): IPath | null {
    return this.path
  }

  getType (): PathCalculationResultType {
    return this.type
  }

  /** Set when getType() === FAILURE; null for other result types. */
  getFailureReason (): PathFailureReason | null {
    return this.failureReason
  }
}
