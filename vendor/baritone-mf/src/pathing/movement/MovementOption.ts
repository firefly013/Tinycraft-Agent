// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/movement/MovementOption.java

import type { Input } from '../../api/utils/input/Input'
import type { MovementState } from './MovementState'
import { Input as InputEnum } from '../../api/utils/input/Input'

const SPRINT_MULTIPLIER = 1.3

export class MovementOption {
  private constructor (
    readonly input1: Input | null,
    readonly input2: Input | null,
    readonly motionX: number,
    readonly motionZ: number
  ) {}

  setInputs (movementState: MovementState): void {
    if (this.input1 !== null) {
      movementState.setInput(this.input1, true)
    }
    if (this.input2 !== null) {
      movementState.setInput(this.input2, true)
    }
  }

  distanceToSq (otherX: number, otherZ: number): number {
    return Math.abs(this.motionX - otherX) + Math.abs(this.motionZ - otherZ)
  }

  static getOptions (motionX: number, motionZ: number, canSprint: boolean): MovementOption[] {
    const sprintX = canSprint ? motionX * SPRINT_MULTIPLIER : motionX
    const sprintZ = canSprint ? motionZ * SPRINT_MULTIPLIER : motionZ
    return [
      new MovementOption(InputEnum.MOVE_FORWARD, null, sprintX, sprintZ),
      new MovementOption(InputEnum.MOVE_BACK, null, -motionX, -motionZ),
      new MovementOption(InputEnum.MOVE_LEFT, null, -motionZ, motionX),
      new MovementOption(InputEnum.MOVE_RIGHT, null, motionZ, -motionX),
      new MovementOption(InputEnum.MOVE_FORWARD, InputEnum.MOVE_LEFT, sprintX - motionZ, sprintZ + motionX),
      new MovementOption(InputEnum.MOVE_FORWARD, InputEnum.MOVE_RIGHT, sprintX + motionZ, sprintZ - motionX),
      new MovementOption(InputEnum.MOVE_BACK, InputEnum.MOVE_LEFT, -motionX - motionZ, -motionZ + motionX),
      new MovementOption(InputEnum.MOVE_BACK, InputEnum.MOVE_RIGHT, -motionX + motionZ, -motionZ - motionX)
    ]
  }
}
