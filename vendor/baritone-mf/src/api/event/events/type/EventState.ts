// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/event/events/type/EventState.java

/**
 * @author Brady
 * @since 8/2/2018
 */
export enum EventState {
  /** Before the dispatching of what the event is targetting */
  PRE = 'PRE',

  /** After the dispatching of what the event is targetting */
  POST = 'POST'
}
