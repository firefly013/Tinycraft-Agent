// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/event/events/ChatEvent.java

import { Cancellable } from './type/Cancellable'

/**
 * @author Brady
 * @since 8/1/2018
 */
export class ChatEvent extends Cancellable {
  /** The message being sent */
  private readonly message: string

  constructor(message: string) {
    super()
    this.message = message
  }

  /** @return The message being sent */
  getMessage(): string {
    return this.message
  }
}
