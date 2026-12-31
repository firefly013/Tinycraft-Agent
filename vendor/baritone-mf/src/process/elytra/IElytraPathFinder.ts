// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/IElytraPathFinder.java

import type { BlockPos } from '../../api/utils/BlockPos'
import type { UnpackedSegment } from './UnpackedSegment'

export interface IElytraPathFinder {
  pathFindAsync(src: BlockPos, dst: BlockPos): Promise<UnpackedSegment>
}
