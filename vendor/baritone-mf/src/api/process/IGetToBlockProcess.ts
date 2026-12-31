// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/process/IGetToBlockProcess.java
//
// TS adaptation: the upstream default getToBlock(Block) overload is declared alongside
// getToBlock(BlockOptionalMeta); implementations accept BlockDef and wrap it.

import type { IBaritoneProcess } from './IBaritoneProcess'
import type { BlockOptionalMeta } from '../utils/BlockOptionalMeta'
import type { BlockDef } from '../../utils/BlockState'

/**
 * but it rescans the world every once in a while so it doesn't get fooled by its cache
 */
export interface IGetToBlockProcess extends IBaritoneProcess {
  getToBlock(block: BlockOptionalMeta): void
  getToBlock(block: BlockDef): void

  blacklistClosest(): boolean
}
