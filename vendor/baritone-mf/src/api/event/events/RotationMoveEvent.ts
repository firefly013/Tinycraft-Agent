// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/event/events/RotationMoveEvent.java

import { Rotation } from '../../utils/Rotation'

export enum RotationMoveEventType {
  /** Called when the player's motion is updated. */
  MOTION_UPDATE = 'MOTION_UPDATE',

  /** Called when the player jumps. */
  JUMP = 'JUMP'
}

/**
 * @author Brady
 * @since 8/21/2018
 */
export class RotationMoveEvent {
  static readonly Type = RotationMoveEventType

  /** The type of event */
  private readonly type: RotationMoveEventType

  private readonly original: Rotation

  /** The yaw rotation */
  private yaw: number

  /** The pitch rotation */
  private pitch: number

  constructor(type: RotationMoveEventType, yaw: number, pitch: number) {
    this.type = type
    this.original = new Rotation(yaw, pitch)
    this.yaw = yaw
    this.pitch = pitch
  }

  getOriginal(): Rotation {
    return this.original
  }

  /** Set the yaw movement rotation */
  setYaw(yaw: number): void {
    this.yaw = yaw
  }

  /** @return The yaw rotation */
  getYaw(): number {
    return this.yaw
  }

  /** Set the pitch movement rotation */
  setPitch(pitch: number): void {
    this.pitch = pitch
  }

  /** @return The pitch rotation */
  getPitch(): number {
    return this.pitch
  }

  /** @return The type of the event */
  getType(): RotationMoveEventType {
    return this.type
  }
}

export namespace RotationMoveEvent {
  export type Type = RotationMoveEventType
}
