// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/movement/MovementState.java

import type { MovementStatus } from '../../api/pathing/movement/MovementStatus'
import type { Rotation } from '../../api/utils/Rotation'
import type { Input } from '../../api/utils/input/Input'

export class MovementTarget {
  /**
   * Yaw and pitch angles that must be matched
   */
  rotation: Rotation | null

  /**
   * Whether or not this target must force rotations.
   * true if we're trying to place or break blocks, false if we're trying to look at the movement location
   */
  private readonly forceRotations: boolean

  constructor (rotation: Rotation | null = null, forceRotations = false) {
    this.rotation = rotation
    this.forceRotations = forceRotations
  }

  getRotation (): Rotation | null {
    return this.rotation
  }

  hasToForceRotations (): boolean {
    return this.forceRotations
  }
}

export class MovementState {
  static readonly MovementTarget = MovementTarget

  private status: MovementStatus | undefined
  private target: MovementTarget = new MovementTarget()
  private readonly inputState = new Map<Input, boolean>()

  setStatus (status: MovementStatus): this {
    this.status = status
    return this
  }

  getStatus (): MovementStatus {
    return this.status as MovementStatus
  }

  getTarget (): MovementTarget {
    return this.target
  }

  setTarget (target: MovementTarget): this {
    this.target = target
    return this
  }

  setInput (input: Input, forced: boolean): this {
    this.inputState.set(input, forced)
    return this
  }

  getInputStates (): Map<Input, boolean> {
    return this.inputState
  }
}
