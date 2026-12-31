// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/event/events/PacketEvent.java

import { EventState } from './type/EventState'

/**
 * @author Brady
 * @since 8/6/2018
 */
export class PacketEvent<T = unknown> {
  private readonly networkManager: unknown
  private readonly state: EventState
  private readonly packet: T

  constructor(networkManager: unknown, state: EventState, packet: T) {
    this.networkManager = networkManager
    this.state = state
    this.packet = packet
  }

  getNetworkManager(): unknown {
    return this.networkManager
  }

  getState(): EventState {
    return this.state
  }

  getPacket(): T {
    return this.packet
  }

  cast<U>(): U {
    return this.packet as unknown as U
  }
}
