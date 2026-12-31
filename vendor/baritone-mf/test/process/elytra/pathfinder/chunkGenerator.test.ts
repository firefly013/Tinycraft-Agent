// Ported from Baritone (LGPL-3.0): src/test/java/baritone/process/elytra/pathfinder/ChunkGeneratorTest.java
import { describe, expect, it } from 'vitest'
import { ChunkGeneratorHell } from '../../../../src/process/elytra/pathfinder/ChunkGeneratorHell'
import * as Oracle from './oracle'

describe('ChunkGeneratorHell', () => {
  it('everyChunkMatchesTheNativeGeneratorBitForBit', () => {
    const expected = Oracle.chunkHashes()
    expect(expected.length).toBe(25 * 25)
    const generator = ChunkGeneratorHell.fromSeed(Oracle.SEED)
    let wrong = 0
    for (const line of expected) {
      const x = Number.parseInt(line[0]!, 10)
      const z = Number.parseInt(line[1]!, 10)
      const hash = BigInt('0x' + line[2]!)
      if (Oracle.fnv1a(generator.generateChunk(x, z).toBytes()) !== hash) wrong++
    }
    expect(wrong, 'chunks that differ from the native generator').toBe(0)
  })

  it('generationIsDeterministic', () => {
    const a = ChunkGeneratorHell.fromSeed(Oracle.SEED)
    const b = ChunkGeneratorHell.fromSeed(Oracle.SEED)
    expect(Oracle.fnv1a(a.generateChunk(100, -7).toBytes())).toBe(Oracle.fnv1a(b.generateChunk(100, -7).toBytes()))
  })

  // Golden FNV-1a hashes of Chunk#toBytes from the reference Java generator (compiled from
  // reference/baritone/src/main/java/baritone/process/elytra/pathfinder/ChunkGeneratorHell.java
  // with javac 21), covering the E2E seed 12345.
  it('seed12345ChunksMatchReferenceJavaGoldenHashes', () => {
    const generator = ChunkGeneratorHell.fromSeed(12345)
    const expected: Array<[number, number, string]> = [
      [0, 0, '62a861c7b3420e26'],
      [8, 0, '9e369114e2153baf'],
      [-1, 0, 'af364e2a45b4f052'],
      [0, -1, '192b88204592bdd6'],
      [-6, -6, '3b9d586f1c454449'],
      [9, 6, 'b30920e87bd7dd6c']
    ]
    for (const [x, z, hash] of expected) {
      expect(Oracle.fnv1a(generator.generateChunk(x, z).toBytes()), `chunk (${x},${z})`).toBe(BigInt('0x' + hash))
    }
  })

  // Same reference-Java source: signed and bigint 64-bit seed paths.
  it('signedAndBigIntSeedsMatchReferenceJavaGoldenHashes', () => {
    const old2b2t = ChunkGeneratorHell.fromSeed(-4100785268875389365n)
    expect(Oracle.fnv1a(old2b2t.generateChunk(0, 0).toBytes())).toBe(BigInt('0x51b8bf71613d264f'))
    const unsafeNumber = ChunkGeneratorHell.fromSeed(9007199254740993n)
    expect(Oracle.fnv1a(unsafeNumber.generateChunk(0, 0).toBytes())).toBe(BigInt('0xe1496204a7d151f0'))
  })
})
