// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/event/events/BlockInteractEvent.java

import { BlockPos } from '../../utils/BlockPos'

export enum BlockInteractEventType {
  /** We're starting to break the target block. */
  START_BREAK = 'START_BREAK',

  /** We're right clicking on the target block. Either placing or interacting with. */
  USE = 'USE'
}

/**
 * Called when the local player interacts with a block, can be either {@link Type#START_BREAK} or {@link Type#USE}.
 *
 * @author Brady
 * @since 8/22/2018
 */
export class BlockInteractEvent {
  static readonly Type = BlockInteractEventType

  /** The position of the block interacted with */
  private readonly pos: BlockPos

  /** The type of interaction that occurred */
  private readonly type: BlockInteractEventType

  constructor(pos: BlockPos, type: BlockInteractEventType) {
    this.pos = pos
    this.type = type
  }

  /** @return The position of the block interacted with */
  getPos(): BlockPos {
    return this.pos
  }

  /** @return The type of interaction with the target block */
  getType(): BlockInteractEventType {
    return this.type
  }
}

export namespace BlockInteractEvent {
  export type Type = BlockInteractEventType
}
