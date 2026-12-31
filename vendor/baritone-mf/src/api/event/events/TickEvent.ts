// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/event/events/TickEvent.java

import { EventState } from './type/EventState'

export enum TickType {
  /**
   * When guarantees can be made about
   * the game state and in-game variables.
   */
  IN = 'IN',

  /**
   * No guarantees can be made about the game state.
   * This probably means we are at the main menu.
   */
  OUT = 'OUT'
}

/**
 * Called on and after each game tick and dispatched to all Baritone
 * instances.
 *
 * When {@link #state} is {@link EventState#PRE}, the event is being called just prior to when
 * the current in-game screen is ticked. When {@link #state} is {@link EventState#POST}, the
 * event is being called at the very end of the tick.
 */
export class TickEvent {
  static readonly Type = TickType

  private static overallTickCount = 0

  private readonly state: EventState
  private readonly type: TickType
  private readonly count: number

  constructor(state: EventState, type: TickType, count: number) {
    this.state = state
    this.type = type
    this.count = count
  }

  getCount(): number {
    return this.count
  }

  getType(): TickType {
    return this.type
  }

  getState(): EventState {
    return this.state
  }

  static createNextProvider(): (state: EventState, type: TickType) => TickEvent {
    const count = TickEvent.overallTickCount++
    return (state, type) => new TickEvent(state, type, count)
  }
}

export namespace TickEvent {
  export type Type = TickType
}
