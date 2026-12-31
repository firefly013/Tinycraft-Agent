import { describe, expect, it } from 'vitest'
import { Settings } from '../../../src/api/Settings'
import { BlockPos } from '../../../src/api/utils/BlockPos'
import { BlockState } from '../../../src/utils/BlockState'
import { BlockChangeEvent } from '../../../src/api/event/events/BlockChangeEvent'
import { Pair } from '../../../src/api/utils/Pair'
import { MissHitResult, type HitResult } from '../../../src/api/utils/HitResult'
import { NETHER } from '../../../src/cache/DimensionInfo'
import { NetherPathfinderContext } from '../../../src/process/elytra/NetherPathfinderContext'
import type { ChunkSnapshot } from '../../../src/utils/WorldView'
import type { WorldLike } from '../../../src/api/utils/WorldLike'
import { createFakeElytraWorkerFactory, inlineElytraHandler } from './fakeElytraWorker'

const AIR = BlockState.fromName('air')
const STONE = BlockState.fromName('stone')

class FakeWorld implements WorldLike {
  readonly minY = 0
  readonly height = 256
  private readonly chunk: ChunkSnapshot
  private readonly overrides = new Map<string, BlockState>()

  constructor () {
    const states = new Uint16Array(this.height * 256).fill(AIR.stateId)
    this.chunk = { chunkX: 0, chunkZ: 0, minY: 0, height: this.height, states }
  }

  setBlock (x: number, y: number, z: number, state: BlockState): void {
    this.chunk.states[(y * 256) + ((z & 15) * 16) + (x & 15)] = state.stateId
  }

  overrideBlock (x: number, y: number, z: number, state: BlockState): void {
    this.overrides.set(`${x},${y},${z}`, state)
  }

  getState (x: number, y: number, z: number): BlockState | null {
    const o = this.overrides.get(`${x},${y},${z}`)
    if (o !== undefined) return o
    if ((x >> 4) !== 0 || (z >> 4) !== 0) return null
    if (y < 0 || y >= this.height) return null
    return BlockState.fromStateId(this.chunk.states[(y * 256) + ((z & 15) * 16) + (x & 15)]!)
  }

  hasChunk (cx: number, cz: number): boolean { return cx === 0 && cz === 0 }
  getBlockState (pos: BlockPos): BlockState { return this.getState(pos.x, pos.y, pos.z) ?? AIR }
  getMinY (): number { return 0 }
  getMaxY (): number { return 255 }
  getHeight (): number { return this.height }
  isLoaded (x: number, z: number): boolean { return this.hasChunk(x >> 4, z >> 4) }
  clip (): HitResult { return new MissHitResult() }
  getChunk (cx: number, cz: number): ChunkSnapshot | null { return cx === 0 && cz === 0 ? this.chunk : null }
}

describe('BlockStateOctreeInterface', () => {
  it('reads solids from the mirror chunk, defaults unknown chunks to solid and handles y bounds', async () => {
    const world = new FakeWorld()
    world.setBlock(5, 64, 5, STONE)
    const factory = createFakeElytraWorkerFactory(inlineElytraHandler)
    const context = new NetherPathfinderContext(146008555100680, null, world, {
      settings: new Settings(),
      dimension: NETHER,
      createWorker: factory.createWorker
    })
    context.queueForPacking(world.getChunk(0, 0)!)
    await context.whenWritesDrained()

    const boi = context.getBoi()
    expect(boi.get0(5, 64, 5)).toBe(true)
    expect(boi.get0(6, 64, 5)).toBe(false)
    // Lookups stay inside one chunk without another table fetch.
    expect(boi.get0(15, 64, 15)).toBe(false)
    // Out of the pathfinder's y range is never solid.
    expect(boi.get0(5, -1, 5)).toBe(false)
    expect(boi.get0(5, 384, 5)).toBe(false)
    // Missing chunk defaults to solid.
    expect(boi.get0(100, 64, 100)).toBe(true)
    expect(boi.get0(-20, 64, -20)).toBe(true)

    context.queueBlockUpdate(new BlockChangeEvent(
      { x: 0, z: 0 },
      [new Pair(new BlockPos(5, 64, 5), AIR)]
    ))
    await context.whenWritesDrained()
    expect(boi.get0(5, 64, 5)).toBe(false)

    // A block update outside the loaded chunk is ignored.
    context.queueBlockUpdate(new BlockChangeEvent(
      { x: 5, z: 5 },
      [new Pair(new BlockPos(80, 64, 80), STONE)]
    ))
    await context.whenWritesDrained()
    expect(boi.get0(80, 64, 80)).toBe(true) // still the default-solid missing chunk
    context.destroy()
  })

  it('handles first lookups in negative chunks and chunk switches without sentinel bitwise truncation', async () => {
    const world = new FakeWorld()
    const factory = createFakeElytraWorkerFactory(inlineElytraHandler)
    const context = new NetherPathfinderContext(146008555100680n, null, world, {
      settings: new Settings(),
      dimension: NETHER,
      createWorker: factory.createWorker
    })
    const snapshot = (chunkX: number, chunkZ: number, solidAt?: [number, number, number]): ChunkSnapshot => {
      const states = new Uint16Array(256 * 256).fill(AIR.stateId)
      if (solidAt !== undefined) {
        const [x, y, z] = solidAt
        states[(y * 256) + (z * 16) + x] = STONE.stateId
      }
      return { chunkX, chunkZ, minY: 0, height: 256, states }
    }
    context.queueForPacking(snapshot(-1, -1)) // all air
    context.queueForPacking(snapshot(-2, -3, [5, 64, 5])) // solid at world (-27, 64, -43)
    context.queueForPacking(snapshot(0, 0)) // all air
    context.queueForPacking(snapshot(1, 1)) // all air
    await context.whenWritesDrained()

    // First lookup ever is chunk (-1, -1): MAX_SAFE_INTEGER >> int32 == -1 made (-1 ^ -1) == 0,
    // which skipped getChunkOrDefault and dereferenced a null chunk.
    const boi = context.getBoi()
    expect(() => boi.get0(-1, 64, -1)).not.toThrow()
    expect(boi.get0(-1, 64, -1)).toBe(false)
    expect(boi.get0(-16, 64, -16)).toBe(false)

    // Switch from (-1,-1) to another negative solid chunk, then positive, then missing chunk.
    expect(boi.get0(-27, 64, -43)).toBe(true)
    expect(boi.get0(-28, 64, -43)).toBe(false)
    expect(boi.get0(20, 64, 20)).toBe(false)
    expect(boi.get0(-27, 64, -43)).toBe(true)
    expect(boi.get0(100, 64, 100)).toBe(true) // default-solid missing chunk (5,5)
    expect(boi.get0(-1, 64, -1)).toBe(false)

    // A fresh interface whose first lookup is a negative solid chunk and one whose first is (0,0).
    expect(context.getBoi().get0(-27, 64, -43)).toBe(true)
    expect(context.getBoi().get0(0, 64, 0)).toBe(false)
    expect(context.getBoi().get0(5, 64, 5)).toBe(false)
    context.destroy()
  })
})
