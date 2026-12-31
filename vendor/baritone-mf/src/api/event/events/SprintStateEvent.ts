// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/event/events/SprintStateEvent.java

/**
 * @author Brady
 * @since 1/18/2019
 */
export class SprintStateEvent {
  private state: boolean | null = null

  setState(state: boolean): void {
    this.state = state
  }

  getState(): boolean | null {
    return this.state
  }
}
