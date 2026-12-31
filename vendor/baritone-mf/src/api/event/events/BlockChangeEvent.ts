// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/event/events/BlockChangeEvent.java

import { BlockPos } from '../../utils/BlockPos'
import { Pair } from '../../utils/Pair'
import type { BlockState } from '../../../utils/BlockState'

export interface ChunkPosLike {
  readonly x: number
  readonly z: number
}

/**
 * @author Brady
 */
export class BlockChangeEvent {
  private readonly chunk: ChunkPosLike
  private readonly blocks: readonly Pair<BlockPos, BlockState>[]

  constructor(pos: ChunkPosLike, blocks: readonly Pair<BlockPos, BlockState>[]) {
    this.chunk = pos
    this.blocks = blocks
  }

  getChunkPos(): ChunkPosLike {
    return this.chunk
  }

  getBlocks(): readonly Pair<BlockPos, BlockState>[] {
    return this.blocks
  }
}
