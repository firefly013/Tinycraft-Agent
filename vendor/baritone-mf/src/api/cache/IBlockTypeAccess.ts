// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/cache/IBlockTypeAccess.java

import type { BlockPos } from '../utils/BlockPos'
import type { BlockState } from '../../utils/BlockState'

export interface IBlockTypeAccess {
  getBlock(x: number, y: number, z: number): BlockState | null
  getBlockPos(pos: BlockPos): BlockState | null
}
