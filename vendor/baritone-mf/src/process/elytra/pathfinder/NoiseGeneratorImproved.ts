// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/pathfinder/NoiseGeneratorImproved.java
import { JavaRandom } from './JavaRandom'

/** Minecraft's improved Perlin noise, as the native library ported it. */
export class NoiseGeneratorImproved {
  private static readonly GRAD_X = [1.0, -1.0, 1.0, -1.0, 1.0, -1.0, 1.0, -1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, -1.0, 0.0]
  private static readonly GRAD_Y = [1.0, 1.0, -1.0, -1.0, 0.0, 0.0, 0.0, 0.0, 1.0, -1.0, 1.0, -1.0, 1.0, -1.0, 1.0, -1.0]
  private static readonly GRAD_Z = [0.0, 0.0, 0.0, 0.0, 1.0, 1.0, -1.0, -1.0, 1.0, 1.0, -1.0, -1.0, 0.0, 1.0, 0.0, -1.0]

  private readonly permutations = new Uint8Array(512)
  private readonly xCoord: number
  private readonly yCoord: number
  private readonly zCoord: number

  constructor (random: JavaRandom) {
    this.xCoord = random.nextDouble() * 256.0
    this.yCoord = random.nextDouble() * 256.0
    this.zCoord = random.nextDouble() * 256.0
    for (let i = 0; i < 256; i++) {
      this.permutations[i] = i
    }
    for (let l = 0; l < 256; ++l) {
      const j = random.nextInt(256 - l) + l
      const k = this.permutations[l]!
      this.permutations[l] = this.permutations[j]!
      this.permutations[j] = k
      this.permutations[l + 256] = this.permutations[l]!
    }
  }

  private static lerp (a: number, b: number, c: number): number {
    return b + a * (c - b)
  }

  private static grad (hash: number, x: number, y: number, z: number): number {
    const i = hash & 15
    return NoiseGeneratorImproved.GRAD_X[i]! * x + NoiseGeneratorImproved.GRAD_Y[i]! * y + NoiseGeneratorImproved.GRAD_Z[i]! * z
  }

  populateNoiseArray (noiseArray: Float64Array, xOffset: number, yOffset: number, zOffset: number, xSize: number, ySize: number, zSize: number, xScale: number, yScale: number, zScale: number, noiseScale: number): void {
    if (ySize === 1) {
      throw new RangeError('ySize == 1 uses a code path the native library did not keep')
    }
    const p = this.permutations
    let i = 0
    const d0 = 1.0 / noiseScale
    let k = -1
    let d1 = 0.0
    let d2 = 0.0
    let d3 = 0.0
    let d4 = 0.0

    for (let l2 = 0; l2 < xSize; ++l2) {
      let d5 = xOffset + l2 * xScale + this.xCoord
      let i3 = Math.trunc(d5)
      if (d5 < i3) {
        --i3
      }
      const j3 = i3 & 255
      d5 = d5 - i3
      const d6 = d5 * d5 * d5 * (d5 * (d5 * 6.0 - 15.0) + 10.0)

      for (let k3 = 0; k3 < zSize; ++k3) {
        let d7 = zOffset + k3 * zScale + this.zCoord
        let l3 = Math.trunc(d7)
        if (d7 < l3) {
          --l3
        }
        const i4 = l3 & 255
        d7 = d7 - l3
        const d8 = d7 * d7 * d7 * (d7 * (d7 * 6.0 - 15.0) + 10.0)

        for (let j4 = 0; j4 < ySize; ++j4) {
          let d9 = yOffset + j4 * yScale + this.yCoord
          let k4 = Math.trunc(d9)
          if (d9 < k4) {
            --k4
          }
          const l4 = k4 & 255
          d9 = d9 - k4
          const d10 = d9 * d9 * d9 * (d9 * (d9 * 6.0 - 15.0) + 10.0)

          if (j4 === 0 || l4 !== k) {
            k = l4
            const l = p[j3]! + l4
            const i1 = p[l]! + i4
            const j1 = p[l + 1]! + i4
            const k1 = p[j3 + 1]! + l4
            const l1 = p[k1]! + i4
            const i2 = p[k1 + 1]! + i4
            d1 = NoiseGeneratorImproved.lerp(d6, NoiseGeneratorImproved.grad(p[i1]!, d5, d9, d7), NoiseGeneratorImproved.grad(p[l1]!, d5 - 1.0, d9, d7))
            d2 = NoiseGeneratorImproved.lerp(d6, NoiseGeneratorImproved.grad(p[j1]!, d5, d9 - 1.0, d7), NoiseGeneratorImproved.grad(p[i2]!, d5 - 1.0, d9 - 1.0, d7))
            d3 = NoiseGeneratorImproved.lerp(d6, NoiseGeneratorImproved.grad(p[i1 + 1]!, d5, d9, d7 - 1.0), NoiseGeneratorImproved.grad(p[l1 + 1]!, d5 - 1.0, d9, d7 - 1.0))
            d4 = NoiseGeneratorImproved.lerp(d6, NoiseGeneratorImproved.grad(p[j1 + 1]!, d5, d9 - 1.0, d7 - 1.0), NoiseGeneratorImproved.grad(p[i2 + 1]!, d5 - 1.0, d9 - 1.0, d7 - 1.0))
          }

          const d11 = NoiseGeneratorImproved.lerp(d10, d1, d2)
          const d12 = NoiseGeneratorImproved.lerp(d10, d3, d4)
          const d13 = NoiseGeneratorImproved.lerp(d8, d11, d12)
          noiseArray[i] = noiseArray[i]! + d13 * d0
          i++
        }
      }
    }
  }
}
