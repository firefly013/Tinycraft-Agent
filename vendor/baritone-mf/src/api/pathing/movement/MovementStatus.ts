// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/movement/MovementStatus.java

export class MovementStatus {
  static readonly PREPPING = new MovementStatus('PREPPING', false)
  static readonly WAITING = new MovementStatus('WAITING', false)
  static readonly RUNNING = new MovementStatus('RUNNING', false)
  static readonly SUCCESS = new MovementStatus('SUCCESS', true)
  static readonly UNREACHABLE = new MovementStatus('UNREACHABLE', true)
  static readonly FAILED = new MovementStatus('FAILED', true)
  static readonly CANCELED = new MovementStatus('CANCELED', true)

  private static readonly VALUES: readonly MovementStatus[] = [
    MovementStatus.PREPPING,
    MovementStatus.WAITING,
    MovementStatus.RUNNING,
    MovementStatus.SUCCESS,
    MovementStatus.UNREACHABLE,
    MovementStatus.FAILED,
    MovementStatus.CANCELED
  ]

  readonly name: string
  private readonly complete: boolean

  private constructor (name: string, complete: boolean) {
    this.name = name
    this.complete = complete
  }

  isComplete (): boolean {
    return this.complete
  }

  toString (): string {
    return this.name
  }

  static values (): readonly MovementStatus[] {
    return MovementStatus.VALUES
  }
}
