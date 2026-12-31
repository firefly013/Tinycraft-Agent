// Ported from Baritone (LGPL-3.0): src/test/java/baritone/cache/CachedChunkHeightMapTest.java
import { describe, expect, it } from 'vitest'
import { BitSet, CachedChunk } from '../../src/cache/CachedChunk'
import { JavaRandom } from '../../src/process/elytra/pathfinder/JavaRandom'

/**
 * Port of CachedChunkHeightMapTest.java: the word-parallel height map must
 * match the slow bit-at-a-time reference for every height and random chunk.
 */
function slow (data: BitSet, height: number): number[] {
  const heightMap = new Array<number>(256).fill(0)
  for (let z = 0; z < 16; z++) {
    for (let x = 0; x < 16; x++) {
      for (let y = height; y >= 0; y--) {
        const i = CachedChunk.getPositionIndex(x, y, z)
        if (data.get(i) || data.get(i + 1)) {
          heightMap[(z << 4) | x] = y
          break
        }
      }
    }
  }
  return heightMap
}

function check (data: BitSet, height: number): void {
  const fast = new Int32Array(256)
  CachedChunk.calculateHeightMap(data, height, fast)
  expect(Array.from(fast)).toEqual(slow(data, height))
}

describe('CachedChunk height map', () => {
  it('matches the slow way', () => {
    const rand = new JavaRandom(5501)
    for (const height of [128, 256, 384]) {
      check(new BitSet(), height) // all air
      for (let trial = 0; trial < 200; trial++) {
        const data = new BitSet(CachedChunk.size(height))
        for (let x = 0; x < 16; x++) {
          for (let z = 0; z < 16; z++) {
            if (rand.nextInt(8) === 0) {
              continue // leave some columns empty
            }
            const top = rand.nextInt(height)
            for (let y = 0; y <= top; y++) {
              if (y !== top && rand.nextInt(3) === 0) {
                continue // caves
              }
              const i = CachedChunk.getPositionIndex(x, y, z)
              // any of water (01), avoid (10), solid (11), including the top block
              const type = 1 + rand.nextInt(3)
              data.set(i, (type & 1) !== 0)
              data.set(i + 1, (type & 2) !== 0)
            }
          }
        }
        check(data, height)
      }
      // the very top layer, where the trailing words matter
      const top = new BitSet(CachedChunk.size(height))
      top.set(CachedChunk.getPositionIndex(15, height - 1, 15) + 1)
      top.set(CachedChunk.getPositionIndex(0, height - 1, 0))
      check(top, height)
    }
  })
})
