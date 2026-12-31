// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/pathfinder/ChunkGeneratorHell.java
import { Chunk } from './Chunk'
import { JavaRandom } from './JavaRandom'
import { NoiseGeneratorOctaves } from './NoiseGeneratorOctaves'

/**
 * The nether's terrain shape for a seed, as the native library ported it. This is upstream
 * Baritone's exact generator (babbaj/nether-pathfinder); it matches the reference Java bit-for-bit
 * but is a legacy scalar-noise layout, not a port of modern vanilla nether generation: it has no
 * multi-noise biomes, surface rules, features or structures, its lava sea is solid through y=32
 * (1.21.4 vanilla stops at y=31), and its roof/bedrock shape differs. With elytraPredictTerrain,
 * unloaded terrain is therefore only approximate.
 */
export class ChunkGeneratorHell {
  private constructor (
    private readonly lperlinNoise1: NoiseGeneratorOctaves,
    private readonly lperlinNoise2: NoiseGeneratorOctaves,
    private readonly perlinNoise1: NoiseGeneratorOctaves
  ) {}

  static fromSeed (seed: number | bigint): ChunkGeneratorHell {
    const rand = new JavaRandom(seed)
    // constructed in this order: they share the one random
    const a = new NoiseGeneratorOctaves(rand, 16)
    const b = new NoiseGeneratorOctaves(rand, 16)
    const c = new NoiseGeneratorOctaves(rand, 8)
    return new ChunkGeneratorHell(a, b, c)
  }

  /** Fills {@code chunk} with the terrain of chunk (x, z). Only sets blocks, never clears them. */
  generateChunk (x: number, z: number, chunk: Chunk): void
  generateChunk (x: number, z: number): Chunk
  generateChunk (x: number, z: number, chunk?: Chunk): Chunk | void {
    if (chunk !== undefined) {
      this.prepareHeights(x, z, chunk)
      return
    }
    const made = new Chunk()
    this.prepareHeights(x, z, made)
    return made
  }

  private static readonly X_SIZE = 5
  private static readonly Y_SIZE = 17
  private static readonly Z_SIZE = 5

  private getHeights (xOffset: number, yOffset: number, zOffset: number): Float64Array {
    const buffer = new Float64Array(ChunkGeneratorHell.X_SIZE * ChunkGeneratorHell.Y_SIZE * ChunkGeneratorHell.Z_SIZE)
    // The three noise fields do not depend on each other; in this single-threaded port they are
    // computed in turn, with the same inputs and arithmetic as the native library's three threads.
    const ar = this.lperlinNoise1.generateNoiseOctaves(xOffset, yOffset, zOffset, ChunkGeneratorHell.X_SIZE, ChunkGeneratorHell.Y_SIZE, ChunkGeneratorHell.Z_SIZE, 684.412, 2053.236, 684.412)
    const br = this.lperlinNoise2.generateNoiseOctaves(xOffset, yOffset, zOffset, ChunkGeneratorHell.X_SIZE, ChunkGeneratorHell.Y_SIZE, ChunkGeneratorHell.Z_SIZE, 684.412, 2053.236, 684.412)
    const pnr = this.perlinNoise1.generateNoiseOctaves(xOffset, yOffset, zOffset, ChunkGeneratorHell.X_SIZE, ChunkGeneratorHell.Y_SIZE, ChunkGeneratorHell.Z_SIZE, 8.555150000000001, 34.2206, 8.555150000000001)

    let i = 0
    const adouble = new Float64Array(ChunkGeneratorHell.Y_SIZE)
    for (let j = 0; j < ChunkGeneratorHell.Y_SIZE; ++j) {
      adouble[j] = Math.cos(j * Math.PI * 6.0 / ChunkGeneratorHell.Y_SIZE) * 2.0
      let d2 = j
      if (j > ChunkGeneratorHell.Y_SIZE / 2) {
        d2 = ChunkGeneratorHell.Y_SIZE - 1 - j
      }
      if (d2 < 4.0) {
        d2 = 4.0 - d2
        adouble[j] = adouble[j]! - d2 * d2 * d2 * 10.0
      }
    }

    for (let l = 0; l < ChunkGeneratorHell.X_SIZE; ++l) {
      for (let i1 = 0; i1 < ChunkGeneratorHell.Z_SIZE; ++i1) {
        for (let k = 0; k < ChunkGeneratorHell.Y_SIZE; ++k) {
          const d4 = adouble[k]!
          const d5 = ar[i]! / 512.0
          const d6 = br[i]! / 512.0
          const d7 = (pnr[i]! / 10.0 + 1.0) / 2.0
          let d8: number
          if (d7 < 0.0) {
            d8 = d5
          } else if (d7 > 1.0) {
            d8 = d6
          } else {
            d8 = d5 + (d6 - d5) * d7
          }
          d8 = d8 - d4
          if (k > ChunkGeneratorHell.Y_SIZE - 4) {
            const d9 = Math.fround((k - (ChunkGeneratorHell.Y_SIZE - 4)) / 3.0)
            d8 = d8 * (1.0 - d9) + -10.0 * d9
          }
          buffer[i] = d8
          ++i
        }
      }
    }
    return buffer
  }

  private prepareHeights (x: number, z: number, primer: Chunk): void {
    const buffer = this.getHeights(x * 4, 0, z * 4)
    const j = 64 / 2 + 1 // 64 = sea level

    for (let j1 = 0; j1 < 4; ++j1) {
      for (let k1 = 0; k1 < 4; ++k1) {
        for (let l1 = 0; l1 < 16; ++l1) {
          let d1 = buffer[((j1 + 0) * 5 + k1 + 0) * 17 + l1 + 0]!
          let d2 = buffer[((j1 + 0) * 5 + k1 + 1) * 17 + l1 + 0]!
          let d3 = buffer[((j1 + 1) * 5 + k1 + 0) * 17 + l1 + 0]!
          let d4 = buffer[((j1 + 1) * 5 + k1 + 1) * 17 + l1 + 0]!
          const d5 = (buffer[((j1 + 0) * 5 + k1 + 0) * 17 + l1 + 1]! - d1) * 0.125
          const d6 = (buffer[((j1 + 0) * 5 + k1 + 1) * 17 + l1 + 1]! - d2) * 0.125
          const d7 = (buffer[((j1 + 1) * 5 + k1 + 0) * 17 + l1 + 1]! - d3) * 0.125
          const d8 = (buffer[((j1 + 1) * 5 + k1 + 1) * 17 + l1 + 1]! - d4) * 0.125

          for (let i2 = 0; i2 < 8; ++i2) {
            let d10 = d1
            let d11 = d2
            const d12 = (d3 - d1) * 0.25
            const d13 = (d4 - d2) * 0.25

            for (let j2 = 0; j2 < 4; ++j2) {
              let d15 = d10
              const d16 = (d11 - d10) * 0.25

              for (let k2 = 0; k2 < 4; ++k2) {
                let solid = false
                if (l1 * 8 + i2 < j) {
                  solid = true // lava
                }
                if (d15 > 0.0) {
                  solid = true // netherrack
                }
                if (solid) {
                  primer.setBlock(j2 + j1 * 4, i2 + l1 * 8, k2 + k1 * 4, true)
                }
                d15 += d16
              }
              d10 += d12
              d11 += d13
            }
            d1 += d5
            d2 += d6
            d3 += d7
            d4 += d8
          }
        }
      }
    }
  }
}
