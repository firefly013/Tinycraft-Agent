// Adapted from Baritone (LGPL-3.0): src/test/java/baritone/process/elytra/pathfinder/Oracle.java
import { readFileSync } from 'node:fs'
import { Chunk } from '../../../../src/process/elytra/pathfinder/Chunk'
import { ChunkGeneratorHell } from '../../../../src/process/elytra/pathfinder/ChunkGeneratorHell'
import { NetherPathfinder } from '../../../../src/process/elytra/pathfinder/NetherPathfinder'

/** What the native library answered, written by java/oracle/oracle.cpp. */
export const SEED = 146008555100680

export interface Ray {
  from: [number, number, number]
  to: [number, number, number]
  hit: boolean
  where: [number, number, number]
}

export function fnv1a (data: Uint8Array): bigint {
  let h = 0xcbf29ce484222325n
  for (let i = 0; i < data.length; i++) {
    h ^= BigInt(data[i]! & 0xff)
    h = BigInt.asUintN(64, h * 0x100000001b3n)
  }
  return h
}

const chunkHashLines = readFileSync(new URL('./fixtures/chunk-hashes.txt', import.meta.url), 'ascii')
  .split(/\r?\n/)
  .filter(line => line.length > 0)
  .map(line => line.split(' '))

/** "x z hash" per line. */
export function chunkHashes (): string[][] {
  return chunkHashLines
}

const rayBytes = readFileSync(new URL('./fixtures/rays.bin', import.meta.url))
const rayView = new DataView(rayBytes.buffer, rayBytes.byteOffset, rayBytes.byteLength)
let cachedRays: Ray[] | null = null

export function rays (): Ray[] {
  if (cachedRays !== null) return cachedRays
  const count = rayView.getInt32(0, true)
  let offset = 4
  const out: Ray[] = new Array(count)
  for (let i = 0; i < count; i++) {
    const from: number[] = []
    for (let k = 0; k < 3; k++) {
      from.push(rayView.getFloat64(offset, true))
      offset += 8
    }
    const to: number[] = []
    for (let k = 0; k < 3; k++) {
      to.push(rayView.getFloat64(offset, true))
      offset += 8
    }
    const hit = rayView.getUint8(offset) !== 0
    offset += 1
    const where: number[] = []
    for (let k = 0; k < 3; k++) {
      where.push(rayView.getFloat64(offset, true))
      offset += 8
    }
    out[i] = {
      from: from as [number, number, number],
      to: to as [number, number, number],
      hit,
      where: where as [number, number, number]
    }
  }
  cachedRays = out
  return out
}

/** A context over the generated chunks x, z in 0..side-1, inserted as if the game had given them. */
export function generatedWorld (side: number): NetherPathfinder {
  const ctx = new NetherPathfinder(SEED, null, NetherPathfinder.Dimension.NETHER, 128)
  const generator = ChunkGeneratorHell.fromSeed(SEED)
  for (let x = 0; x < side; x++) {
    for (let z = 0; z < side; z++) {
      copy(generator.generateChunk(x, z), ctx.allocateAndInsertChunk(x, z))
    }
  }
  return ctx
}

/** Sets in `to` every block that is set in `from`. */
function copy (from: Chunk, to: Chunk): void {
  for (let section = 0; section < Chunk.SECTIONS; section++) {
    if (from.section(section << 4) === null) {
      continue
    }
    for (let y = section << 4; y < (section + 1) << 4; y++) {
      for (let x = 0; x < 16; x++) {
        for (let z = 0; z < 16; z++) {
          if (from.isSolid(x, y, z)) {
            to.setBlock(x, y, z, true)
          }
        }
      }
    }
  }
}
