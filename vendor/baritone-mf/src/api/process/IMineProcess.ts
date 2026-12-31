// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/process/IMineProcess.java
//
// TS adaptations: Java varargs overloads for Block and BlockOptionalMeta are collapsed into
// union varargs; Optional/List<Block> command datatypes have no Java analogue here.

import type { BlockDef } from '../../utils/BlockState'
import type { BlockOptionalMeta } from '../utils/BlockOptionalMeta'
import type { BlockOptionalMetaLookup } from '../utils/BlockOptionalMetaLookup'
import type { IBaritoneProcess } from './IBaritoneProcess'

/**
 * @author Brady
 * @since 9/23/2018
 */
export interface IMineProcess extends IBaritoneProcess {
  /**
   * Begin to search for and mine the specified blocks until
   * the number of specified items to get from the blocks that
   * are mined.
   *
   * @param quantity The total number of items to get
   * @param blocks   The blocks to mine
   */
  mineByName(quantity: number, ...blocks: string[]): void

  /**
   * Begin to search for and mine the specified blocks.
   *
   * @param blocks The blocks to mine
   */
  mineByName(...blocks: string[]): void

  /**
   * Begin to search for and mine the specified blocks until
   * the number of specified items to get from the blocks that
   * are mined. This is based on the first target block to mine.
   *
   * @param quantity The number of items to get from blocks mined
   * @param filter   The blocks to mine
   */
  mine(quantity: number, filter: BlockOptionalMetaLookup): void

  /**
   * Begin to search for and mine the specified blocks.
   *
   * @param filter The blocks to mine
   */
  mine(filter: BlockOptionalMetaLookup): void

  /**
   * Begin to search for and mine the specified blocks.
   *
   * @param quantity The total number of items to get
   * @param boms     The blocks to mine
   */
  mine(quantity: number, ...boms: Array<BlockOptionalMeta | BlockDef>): void

  /**
   * Begin to search for and mine the specified blocks.
   *
   * @param boms The blocks to mine
   */
  mine(...boms: Array<BlockOptionalMeta | BlockDef>): void

  /**
   * Cancels the current mining task
   */
  cancel(): void
}
