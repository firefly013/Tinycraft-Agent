// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/pathfinder/NoiseGeneratorOctaves.java
import { JavaRandom } from './JavaRandom'
import { NoiseGeneratorImproved } from './NoiseGeneratorImproved'

export class NoiseGeneratorOctaves {
  private readonly generators: NoiseGeneratorImproved[]

  constructor (random: JavaRandom, octaves: number) {
    this.generators = new Array<NoiseGeneratorImproved>(octaves)
    for (let i = 0; i < octaves; i++) {
      this.generators[i] = new NoiseGeneratorImproved(random)
    }
  }

  private static lfloor (value: number): number {
    const i = Math.trunc(value)
    return value < i ? i - 1 : i
  }

  generateNoiseOctaves (xOffset: number, yOffset: number, zOffset: number, xSize: number, ySize: number, zSize: number, xScale: number, yScale: number, zScale: number): Float64Array {
    const noiseArray = new Float64Array(xSize * ySize * zSize)
    let d3 = 1.0
    for (let j = 0; j < this.generators.length; ++j) {
      let d0 = xOffset * d3 * xScale
      const d1 = yOffset * d3 * yScale
      let d2 = zOffset * d3 * zScale
      let k = NoiseGeneratorOctaves.lfloor(d0)
      let l = NoiseGeneratorOctaves.lfloor(d2)
      d0 = d0 - k
      d2 = d2 - l
      k = k % 16777216
      l = l % 16777216
      d0 = d0 + k
      d2 = d2 + l
      this.generators[j]!.populateNoiseArray(noiseArray, d0, d1, d2, xSize, ySize, zSize, xScale * d3, yScale * d3, zScale * d3, d3)
      d3 /= 2.0
    }
    return noiseArray
  }
}
