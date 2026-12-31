// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/interfaces/IGoalRenderPos.java

import type { BlockPos } from '../BlockPos'

export interface IGoalRenderPos {
  getGoalPos(): BlockPos
}
