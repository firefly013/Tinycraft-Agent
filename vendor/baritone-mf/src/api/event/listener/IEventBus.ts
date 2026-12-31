// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/event/listener/IEventBus.java

import type { IGameEventListener } from './IGameEventListener'

/**
 * A type of {@link IGameEventListener} that can have additional listeners
 * registered so that they receive the events that are dispatched to this
 * listener.
 *
 * @author Brady
 * @since 11/14/2018
 */
export interface IEventBus extends IGameEventListener {
  /**
   * Registers the specified {@link IGameEventListener} to this event bus
   *
   * @param listener The listener
   */
  registerEventListener(listener: IGameEventListener): void
}
