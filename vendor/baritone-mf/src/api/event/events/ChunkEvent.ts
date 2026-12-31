// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/event/events/ChunkEvent.java

import { EventState } from './type/EventState'

export enum ChunkEventType {
  /** When the chunk is constructed. */
  LOAD = 'LOAD',

  /** When the chunk is deconstructed. */
  UNLOAD = 'UNLOAD',

  /**
   * When the chunk is being populated with blocks, tile entities, etc.
   * And it's a full chunk
   */
  POPULATE_FULL = 'POPULATE_FULL',

  /**
   * When the chunk is being populated with blocks, tile entities, etc.
   * And it's a partial chunk
   */
  POPULATE_PARTIAL = 'POPULATE_PARTIAL'
}

function isPopulate(type: ChunkEventType): boolean {
  return type === ChunkEventType.POPULATE_FULL || type === ChunkEventType.POPULATE_PARTIAL
}

/**
 * @author Brady
 * @since 8/2/2018
 */
export class ChunkEvent {
  static readonly Type = ChunkEventType

  /** The state of the event */
  private readonly state: EventState

  /** The type of chunk event that occurred */
  private readonly type: ChunkEventType

  /** The Chunk X position. */
  private readonly x: number

  /** The Chunk Z position. */
  private readonly z: number

  constructor(state: EventState, type: ChunkEventType, x: number, z: number) {
    this.state = state
    this.type = type
    this.x = x
    this.z = z
  }

  getState(): EventState {
    return this.state
  }

  getType(): ChunkEventType {
    return this.type
  }

  getX(): number {
    return this.x
  }

  getZ(): number {
    return this.z
  }

  /** @return {@code true} if the event was fired after a chunk population */
  isPostPopulate(): boolean {
    return this.state === EventState.POST && isPopulate(this.type)
  }

  static isPopulate(type: ChunkEventType): boolean {
    return isPopulate(type)
  }
}

export namespace ChunkEvent {
  export type Type = ChunkEventType
}
