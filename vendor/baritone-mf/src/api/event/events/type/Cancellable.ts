// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/event/events/type/Cancellable.java

import type { ICancellable } from './ICancellable'

/**
 * @author Brady
 * @since 8/1/2018
 */
export class Cancellable implements ICancellable {
  /** Whether or not this event has been cancelled */
  private cancelled = false

  cancel(): void {
    this.cancelled = true
  }

  isCancelled(): boolean {
    return this.cancelled
  }
}
