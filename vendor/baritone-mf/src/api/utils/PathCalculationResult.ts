// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/PathCalculationResult.java

import type { IPath } from '../pathing/calc/IPath'

export enum PathCalculationResultType {
  SUCCESS_TO_GOAL = 'SUCCESS_TO_GOAL',
  SUCCESS_SEGMENT = 'SUCCESS_SEGMENT',
  FAILURE = 'FAILURE',
  CANCELLATION = 'CANCELLATION',
  EXCEPTION = 'EXCEPTION'
}

export class PathCalculationResult {
  static readonly Type = PathCalculationResultType

  private readonly path: IPath | null
  private readonly type: PathCalculationResultType

  constructor (type: PathCalculationResultType, path: IPath | null = null) {
    if (type === null || type === undefined) {
      throw new Error('NullPointerException: type')
    }
    this.path = path
    this.type = type
  }

  getPath (): IPath | null {
    return this.path
  }

  getType (): PathCalculationResultType {
    return this.type
  }
}
