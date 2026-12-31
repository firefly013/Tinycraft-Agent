// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/Rotation.java

/**
 * @author Brady
 * @since 9/25/2018
 */
export class Rotation {
  /** The yaw angle of this Rotation */
  private readonly yaw: number

  /** The pitch angle of this Rotation */
  private readonly pitch: number

  constructor(yaw: number, pitch: number) {
    this.yaw = yaw
    this.pitch = pitch
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) {
      throw new Error(`${yaw} ${pitch}`)
    }
  }

  /**
   * @return The yaw of this rotation
   */
  getYaw(): number {
    return this.yaw
  }

  /**
   * @return The pitch of this rotation
   */
  getPitch(): number {
    return this.pitch
  }

  /**
   * Adds the yaw/pitch of the specified rotations to this
   * rotation's yaw/pitch, and returns the result.
   */
  add(other: Rotation): Rotation {
    return new Rotation(this.yaw + other.yaw, this.pitch + other.pitch)
  }

  /**
   * Subtracts the yaw/pitch of the specified rotations from this
   * rotation's yaw/pitch, and returns the result.
   */
  subtract(other: Rotation): Rotation {
    return new Rotation(this.yaw - other.yaw, this.pitch - other.pitch)
  }

  /**
   * @return A copy of this rotation with the pitch clamped
   */
  clamp(): Rotation {
    return new Rotation(this.yaw, Rotation.clampPitch(this.pitch))
  }

  /**
   * @return A copy of this rotation with the yaw normalized
   */
  normalize(): Rotation {
    return new Rotation(Rotation.normalizeYaw(this.yaw), this.pitch)
  }

  /**
   * @return A copy of this rotation with the pitch clamped and the yaw normalized
   */
  normalizeAndClamp(): Rotation {
    return new Rotation(Rotation.normalizeYaw(this.yaw), Rotation.clampPitch(this.pitch))
  }

  withYaw(yaw: number): Rotation {
    return new Rotation(yaw, this.pitch)
  }

  withPitch(pitch: number): Rotation {
    return new Rotation(this.yaw, pitch)
  }

  /**
   * Is really close to
   *
   * @param other another rotation
   * @return are they really close
   */
  isReallyCloseTo(other: Rotation): boolean {
    return this.yawIsReallyClose(other) && Math.abs(this.pitch - other.pitch) < 0.01
  }

  yawIsReallyClose(other: Rotation): boolean {
    const yawDiff = Math.abs(Rotation.normalizeYaw(this.yaw) - Rotation.normalizeYaw(other.yaw)) // you cant fool me
    return yawDiff < 0.01 || yawDiff > 359.99
  }

  equals(o: Rotation): boolean {
    if (this === o) {
      return true
    }
    if (!(o instanceof Rotation)) {
      return false
    }
    return this.yaw === o.yaw && this.pitch === o.pitch
  }

  /**
   * Clamps the specified pitch value between -90 and 90.
   *
   * @param pitch The input pitch
   * @return The clamped pitch
   */
  static clampPitch(pitch: number): number {
    return Math.max(-90, Math.min(90, pitch))
  }

  /**
   * Normalizes the specified yaw value between -180 and 180.
   *
   * @param yaw The input yaw
   * @return The normalized yaw
   */
  static normalizeYaw(yaw: number): number {
    let newYaw = yaw % 360
    if (newYaw < -180) {
      newYaw += 360
    }
    if (newYaw > 180) {
      newYaw -= 360
    }
    return newYaw
  }

  /**
   * Gets the distance between a starting yaw and an offset yaw.
   * Distance can be negative if the offset yaw is behind of the starting yaw.
   *
   * @param yaw The initial yaw
   * @param offsetYaw The offset yaw
   * @return The distance between the yaws
   */
  static yawDistanceFromOffset(yaw: number, offsetYaw: number): number {
    if (
      (yaw > 0) !== (offsetYaw > 0) &&
      (yaw > 90 || yaw < -90) !== (offsetYaw > 90 || offsetYaw < -90)
    ) {
      if (yaw < 0) {
        return 360 + (yaw - offsetYaw)
      } else {
        return 360 - (yaw - offsetYaw)
      }
    } else {
      return yaw - offsetYaw
    }
  }

  toString(): string {
    return `Yaw: ${this.yaw}, Pitch: ${this.pitch}`
  }
}
