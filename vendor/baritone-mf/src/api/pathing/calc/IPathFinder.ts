// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/calc/IPathFinder.java

import type { Goal } from '../goals/Goal'
import type { IPath } from './IPath'
import type { PathCalculationResult } from '../../utils/PathCalculationResult'

export interface IPathFinder {
  getGoal(): Goal
  calculate(primaryTimeout: number, failureTimeout: number): PathCalculationResult
  isFinished(): boolean
  pathToMostRecentNodeConsidered(): IPath | null
  bestPathSoFar(): IPath | null
}
