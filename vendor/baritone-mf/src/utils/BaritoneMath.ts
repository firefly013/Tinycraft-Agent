// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/BaritoneMath.java

/**
 * @author Brady
 */
export class BaritoneMath {
  private static readonly FLOOR_DOUBLE_D = 1_073_741_824.0
  private static readonly FLOOR_DOUBLE_I = 1_073_741_824

  private constructor () {}

  static fastFloor (v: number): number {
    return (Math.trunc(v + BaritoneMath.FLOOR_DOUBLE_D) | 0) - BaritoneMath.FLOOR_DOUBLE_I
  }

  static fastCeil (v: number): number {
    return BaritoneMath.FLOOR_DOUBLE_I - (Math.trunc(BaritoneMath.FLOOR_DOUBLE_D - v) | 0)
  }
}
