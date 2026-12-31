// Mirrors vanilla 1.21.4 net.minecraft.util.Mth (floor plus the sine table used by elytra flight).

// net.minecraft.util.Mth's float sine lookup table: 65536 entries covering 2*PI.
const SIN_SCALE = Math.fround(10430.378)
const COS_OFFSET = Math.fround(16384.0)
let sinTable: Float32Array | undefined

function table (): Float32Array {
  if (sinTable === undefined) {
    sinTable = new Float32Array(65536)
    for (let i = 0; i < sinTable.length; i++) {
      sinTable[i] = Math.sin((i * Math.PI * 2.0) / 65536.0)
    }
  }
  return sinTable
}

export const Mth = {
  /** net.minecraft.util.Mth.sin(float) */
  sin (value: number): number {
    const scaled = Math.fround(Math.fround(value) * SIN_SCALE)
    return table()[Math.trunc(scaled) & 0xffff]!
  },

  /** net.minecraft.util.Mth.cos(float) */
  cos (value: number): number {
    const product = Math.fround(Math.fround(value) * SIN_SCALE)
    const scaled = Math.fround(product + COS_OFFSET)
    return table()[Math.trunc(scaled) & 0xffff]!
  },
  floor (value: number): number {
    // Same as net.minecraft.util.Mth.floor: (int) cast truncates toward zero, then step down
    // for negative fractional values.
    let i: number
    if (Number.isNaN(value)) {
      i = 0
    } else if (value <= -2147483648) {
      i = -2147483648
    } else if (value >= 2147483647) {
      i = 2147483647
    } else {
      i = Math.trunc(value)
    }
    return value < i ? i - 1 : i
  }
}
