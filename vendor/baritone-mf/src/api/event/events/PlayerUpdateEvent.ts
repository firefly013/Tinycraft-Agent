// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/event/events/PlayerUpdateEvent.java

import { EventState } from './type/EventState'

/**
 * @author Brady
 * @since 8/21/2018
 */
export class PlayerUpdateEvent {
  /** The state of the event */
  private readonly state: EventState

  constructor(state: EventState) {
    this.state = state
  }

  /** @return The state of the event */
  getState(): EventState {
    return this.state
  }
}
