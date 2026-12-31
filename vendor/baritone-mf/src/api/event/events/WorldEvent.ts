// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/event/events/WorldEvent.java

import { EventState } from './type/EventState'

/**
 * @author Brady
 * @since 8/4/2018
 */
export class WorldEvent {
  /** The new world that is being loaded. {@code null} if being unloaded. */
  private readonly world: unknown

  /** The state of the event */
  private readonly state: EventState

  constructor(world: unknown, state: EventState) {
    this.world = world
    this.state = state
  }

  /** @return The new world that is being loaded. {@code null} if being unloaded. */
  getWorld(): unknown {
    return this.world
  }

  /** @return The state of the event */
  getState(): EventState {
    return this.state
  }
}
