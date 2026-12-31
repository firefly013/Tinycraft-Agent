// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/event/events/type/ICancellable.java

/**
 * @author Brady
 * @since 10/11/2018
 */
export interface ICancellable {
  /** Cancels this event */
  cancel(): void

  /** @return Whether or not this event has been cancelled */
  isCancelled(): boolean
}
