import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import { clip } from '../../src/utils/BlockClip'
import { BlockState } from '../../src/utils/BlockState'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { Direction } from '../../src/api/utils/Direction'
import { BlockHitResult, HitResultType, MissHitResult, type HitResult } from '../../src/api/utils/HitResult'
import type { ClipOptions, WorldLike } from '../../src/api/utils/WorldLike'

class MapWorld implements WorldLike {
  readonly minY = -64
  readonly height = 384

  constructor (private readonly states: Map<string, BlockState>) {}

  getState (): BlockState | null {
    return null
  }

  hasChunk (): boolean {
    return true
  }

  getBlockState (pos: BlockPos): BlockState {
    return this.states.get(`${pos.x},${pos.y},${pos.z}`) ?? BlockState.fromName('air')
  }

  getMinY (): number { return this.minY }
  getMaxY (): number { return this.minY + this.height - 1 }
  getHeight (): number { return this.height }
  isLoaded (): boolean { return true }
  clip (start: Vec3, end: Vec3, options: ClipOptions): HitResult {
    return clip(this, start, end, options)
  }
}

function worldWith (blocks: Array<[number, number, number, BlockState]>): MapWorld {
  const map = new Map<string, BlockState>()
  for (const [x, y, z, state] of blocks) {
    map.set(`${x},${y},${z}`, state)
  }
  return new MapWorld(map)
}

const STONE = BlockState.fromName('stone')
const NONE: ClipOptions = { block: 'outline', fluid: 'none' }

function expectBlockHit (result: HitResult, pos: [number, number, number], direction: Direction, location: [number, number, number], inside = false): void {
  expect(result.getType()).toBe(HitResultType.BLOCK)
  expect(result).toBeInstanceOf(BlockHitResult)
  const hit = result as BlockHitResult
  expect(hit.getBlockPos().equals(new BlockPos(...pos))).toBe(true)
  expect(hit.getDirection()).toBe(direction)
  expect(hit.getLocation().x).toBeCloseTo(location[0], 9)
  expect(hit.getLocation().y).toBeCloseTo(location[1], 9)
  expect(hit.getLocation().z).toBeCloseTo(location[2], 9)
  expect(hit.isInside()).toBe(inside)
  expect(hit.isMiss()).toBe(false)
}

function expectMiss (result: HitResult): void {
  expect(result.getType()).toBe(HitResultType.MISS)
  expect(result).toBeInstanceOf(MissHitResult)
}

describe('BlockClip', () => {
  it('returns a miss through air, with the end point as the miss location', () => {
    const world = worldWith([])
    const start = new Vec3(0.5, 0.5, 0.5)
    const end = new Vec3(3.5, 0.5, 0.5)
    const result = clip(world, start, end, NONE)
    expectMiss(result)
    const location = (result as MissHitResult).getLocation()
    expect(location?.x).toBe(3.5)
    expect(location?.y).toBe(0.5)
    expect(location?.z).toBe(0.5)
  })

  it('misses when start equals end even if inside a solid block', () => {
    const world = worldWith([[0, 0, 0, STONE]])
    const point = new Vec3(0.5, 0.5, 0.5)
    expectMiss(clip(world, point, point, NONE))
  })

  it('misses when the ray vector is shorter than the 1e-7 lengthSqr threshold', () => {
    const world = worldWith([[0, 0, 0, STONE]])
    const start = new Vec3(0.5, 0.5, 0.5)
    const end = new Vec3(0.5 + 1e-5, 0.5, 0.5)
    expectMiss(clip(world, start, end, NONE))
  })

  it('reports an inside hit at start + 0.001 * delta when the ray starts inside a block shape', () => {
    const world = worldWith([[0, 0, 0, STONE]])
    const start = new Vec3(0.5, 0.5, 0.5)
    const end = new Vec3(2, 0.5, 0.5)
    const result = clip(world, start, end, NONE)
    expectBlockHit(result, [0, 0, 0], Direction.EAST, [0.5015, 0.5, 0.5], true)
  })

  it('treats a ray starting exactly on a block boundary heading into the block as inside', () => {
    const world = worldWith([[0, 0, 0, STONE]])
    const start = new Vec3(0, 0.5, 0.5)
    const end = new Vec3(2, 0.5, 0.5)
    const result = clip(world, start, end, NONE)
    // traversal begins at the block before start (floor(0 - eps) = -1) and then enters block 0
    expectBlockHit(result, [0, 0, 0], Direction.EAST, [0.002, 0.5, 0.5], true)
  })

  it('hits the west face when travelling east', () => {
    const world = worldWith([[0, 0, 0, STONE]])
    const result = clip(world, new Vec3(-2, 0.5, 0.5), new Vec3(2, 0.5, 0.5), NONE)
    expectBlockHit(result, [0, 0, 0], Direction.WEST, [0, 0.5, 0.5])
  })

  it('hits the east face when travelling west', () => {
    const world = worldWith([[0, 0, 0, STONE]])
    const result = clip(world, new Vec3(2, 0.5, 0.5), new Vec3(-2, 0.5, 0.5), NONE)
    expectBlockHit(result, [0, 0, 0], Direction.EAST, [1, 0.5, 0.5])
  })

  it('hits the north face when travelling south (+z)', () => {
    const world = worldWith([[0, 0, 0, STONE]])
    const result = clip(world, new Vec3(0.5, 0.5, -2), new Vec3(0.5, 0.5, 2), NONE)
    expectBlockHit(result, [0, 0, 0], Direction.NORTH, [0.5, 0.5, 0])
  })

  it('hits the south face when travelling north (-z)', () => {
    const world = worldWith([[0, 0, 0, STONE]])
    const result = clip(world, new Vec3(0.5, 0.5, 2), new Vec3(0.5, 0.5, -2), NONE)
    expectBlockHit(result, [0, 0, 0], Direction.SOUTH, [0.5, 0.5, 1])
  })

  it('hits the up face when travelling down', () => {
    const world = worldWith([[0, 0, 0, STONE]])
    const result = clip(world, new Vec3(0.5, 2.5, 0.5), new Vec3(0.5, -0.5, 0.5), NONE)
    expectBlockHit(result, [0, 0, 0], Direction.UP, [0.5, 1, 0.5])
  })

  it('hits the down face when travelling up', () => {
    const world = worldWith([[0, 0, 0, STONE]])
    const result = clip(world, new Vec3(0.5, -1.5, 0.5), new Vec3(0.5, 2, 0.5), NONE)
    expectBlockHit(result, [0, 0, 0], Direction.DOWN, [0.5, 0, 0.5])
  })

  it('returns the nearest block when several blocks lie along the ray', () => {
    const world = worldWith([
      [0, 0, 0, STONE],
      [2, 0, 0, STONE],
      [4, 0, 0, STONE]
    ])
    const result = clip(world, new Vec3(-2, 0.5, 0.5), new Vec3(6, 0.5, 0.5), NONE)
    expectBlockHit(result, [0, 0, 0], Direction.WEST, [0, 0.5, 0.5])
  })

  it('uses the non-full shapes of slabs for collision', () => {
    const world = worldWith([[0, 0, 0, BlockState.fromName('oak_slab', { type: 'bottom' })]])
    const horizontalHit = clip(world, new Vec3(-1, 0.25, 0.5), new Vec3(2, 0.25, 0.5), NONE)
    expectBlockHit(horizontalHit, [0, 0, 0], Direction.WEST, [0, 0.25, 0.5])
    // above the slab
    expectMiss(clip(world, new Vec3(-1, 0.75, 0.5), new Vec3(2, 0.75, 0.5), NONE))
    // vertically down onto the slab top
    const topHit = clip(world, new Vec3(0.5, 2, 0.5), new Vec3(0.5, 0.2, 0.5), NONE)
    expectBlockHit(topHit, [0, 0, 0], Direction.UP, [0.5, 0.5, 0.5])
  })

  it('hits stairs boxes individually', () => {
    // default oak_stairs (facing north, bottom): lower full half plus upper back quarter
    const stairs = BlockState.fromName('oak_stairs')
    const world = worldWith([[0, 0, 0, stairs]])
    const lowerHit = clip(world, new Vec3(-1, 0.25, 0.5), new Vec3(2, 0.25, 0.5), NONE)
    expectBlockHit(lowerHit, [0, 0, 0], Direction.WEST, [0, 0.25, 0.5])
    // above the lower half and in front of the upper back quarter (z > 0.5)
    expectMiss(clip(world, new Vec3(-1, 0.75, 0.75), new Vec3(2, 0.75, 0.75), NONE))
    // through the upper back quarter
    const upperHit = clip(world, new Vec3(-1, 0.75, 0.25), new Vec3(2, 0.75, 0.25), NONE)
    expectBlockHit(upperHit, [0, 0, 0], Direction.WEST, [0, 0.75, 0.25])
  })


  it('hits wheat outline shapes at every age from above and from the side while collider queries miss', () => {
    const wheat7 = BlockState.fromName('wheat', { age: 7 })
    const wheatWorld = worldWith([[0, 0, 0, wheat7]])
    // Outline ray from above hits the top face at y = 1.
    const topHit = clip(wheatWorld, new Vec3(0.5, 2, 0.5), new Vec3(0.5, -0.5, 0.5), NONE)
    expectBlockHit(topHit, [0, 0, 0], Direction.UP, [0.5, 1, 0.5])
    // Outline ray from the side hits the west face at y = 0.5.
    const sideHit = clip(wheatWorld, new Vec3(-2, 0.5, 0.5), new Vec3(2, 0.5, 0.5), NONE)
    expectBlockHit(sideHit, [0, 0, 0], Direction.WEST, [0, 0.5, 0.5])
    // The same rays with collider semantics miss because crops have no collision shape.
    const COLLIDER: ClipOptions = { block: 'collider', fluid: 'none' }
    expectMiss(clip(wheatWorld, new Vec3(0.5, 2, 0.5), new Vec3(0.5, -0.5, 0.5), COLLIDER))
    expectMiss(clip(wheatWorld, new Vec3(-2, 0.5, 0.5), new Vec3(2, 0.5, 0.5), COLLIDER))

    // Age 0 is only 2/16 high: rays above it miss even in outline mode, rays through it hit.
    const wheat0 = BlockState.fromName('wheat', { age: 0 })
    const youngWorld = worldWith([[0, 0, 0, wheat0]])
    expectBlockHit(
      clip(youngWorld, new Vec3(-2, 0.06, 0.5), new Vec3(2, 0.06, 0.5), NONE),
      [0, 0, 0], Direction.WEST, [0, 0.06, 0.5]
    )
    expectBlockHit(
      clip(youngWorld, new Vec3(0.5, 2, 0.5), new Vec3(0.5, -0.5, 0.5), NONE),
      [0, 0, 0], Direction.UP, [0.5, 0.125, 0.5]
    )
    expectMiss(clip(youngWorld, new Vec3(-2, 0.2, 0.5), new Vec3(2, 0.2, 0.5), NONE))
    expectMiss(clip(youngWorld, new Vec3(-2, 0.06, 0.5), new Vec3(2, 0.06, 0.5), COLLIDER))
  })

  it('hits flower, torch, sign and redstone dust outline shapes that have no collision shape', () => {
    const cases: Array<[BlockState, Vec3, Vec3, Direction, [number, number, number]]> = [
      // poppy box [0.0625,0,0.0625]..[0.4375,0.625,0.4375]
      [BlockState.fromName('poppy'), new Vec3(-1, 0.3, 0.25), new Vec3(2, 0.3, 0.25), Direction.WEST, [0.0625, 0.3, 0.25]],
      // torch box [0.375,0,0.375]..[0.625,0.625,0.625]
      [BlockState.fromName('torch'), new Vec3(-1, 0.3, 0.5), new Vec3(2, 0.3, 0.5), Direction.WEST, [0.375, 0.3, 0.5]],
      // oak_sign box [0.25,0,0.25]..[0.75,1,0.75]
      [BlockState.fromName('oak_sign'), new Vec3(-1, 0.5, 0.5), new Vec3(2, 0.5, 0.5), Direction.WEST, [0.25, 0.5, 0.5]],
      // redstone wire base box [0.1875,0,0.1875]..[0.8125,0.0625,0.8125]
      [BlockState.fromName('redstone_wire'), new Vec3(-1, 0.03, 0.5), new Vec3(2, 0.03, 0.5), Direction.WEST, [0.1875, 0.03, 0.5]]
    ]
    for (const [state, start, end, direction, location] of cases) {
      const world = worldWith([[0, 0, 0, state]])
      expect(state.getShapes()).toEqual([])
      expectBlockHit(clip(world, start, end, NONE), [0, 0, 0], direction, location)
      expectMiss(clip(world, start, end, { block: 'collider', fluid: 'none' }))
    }
  })

  it('uses outline shapes distinct from collision shapes for non-plant blocks (cactus)', () => {
    // Cactus outline is 1 block tall; its collision shape is 15/16 tall.
    const cactus = BlockState.fromName('cactus')
    const world = worldWith([[0, 0, 0, cactus]])
    const rayStart = new Vec3(-2, 0.97, 0.5)
    const rayEnd = new Vec3(2, 0.97, 0.5)
    expectBlockHit(
      clip(world, rayStart, rayEnd, NONE),
      [0, 0, 0], Direction.WEST, [0.0625, 0.97, 0.5]
    )
    expectMiss(clip(world, rayStart, rayEnd, { block: 'collider', fluid: 'none' }))
    // Below 15/16 both shapes agree.
    expectBlockHit(
      clip(world, new Vec3(-2, 0.5, 0.5), new Vec3(2, 0.5, 0.5), { block: 'collider', fluid: 'none' }),
      [0, 0, 0], Direction.WEST, [0.0625, 0.5, 0.5]
    )
  })

  it('ignores fluids when fluid is none', () => {
    const water = BlockState.fromName('water')
    const world = worldWith([[0, 0, 0, water]])
    expectMiss(clip(world, new Vec3(-2, 0.5, 0.5), new Vec3(2, 0.5, 0.5), NONE))
  })

  it('clips fluid source shapes only for fluid source and any for all non-empty fluids', () => {
    const source = BlockState.fromName('water')
    const sourceWorld = worldWith([[0, 0, 0, source]])
    const sourceHit = clip(sourceWorld, new Vec3(-2, 0.5, 0.5), new Vec3(2, 0.5, 0.5), { block: 'outline', fluid: 'source' })
    expectBlockHit(sourceHit, [0, 0, 0], Direction.WEST, [0, 0.5, 0.5])

    const flowing = BlockState.fromName('water', { level: 1 })
    const flowingWorld = worldWith([[0, 0, 0, flowing]])
    expectMiss(clip(flowingWorld, new Vec3(-2, 0.5, 0.5), new Vec3(2, 0.5, 0.5), { block: 'outline', fluid: 'source' }))
    const anyHit = clip(flowingWorld, new Vec3(-2, 0.5, 0.5), new Vec3(2, 0.5, 0.5), { block: 'outline', fluid: 'any' })
    expectBlockHit(anyHit, [0, 0, 0], Direction.WEST, [0, 0.5, 0.5])
    // flowing level 1 has height 7/9; a ray at 0.8 passes above it
    expectMiss(clip(flowingWorld, new Vec3(-2, 0.8, 0.5), new Vec3(2, 0.8, 0.5), { block: 'outline', fluid: 'any' }))
  })

  it('does not count a hit exactly at the end of the ray (vanilla clip requires t < 1)', () => {
    const world = worldWith([[0, 0, 0, STONE]])
    const result = clip(world, new Vec3(-1, 0.5, 0.5), new Vec3(0, 0.5, 0.5), NONE)
    expectMiss(result)
  })

  it('ignores blocks when block is none', () => {
    const world = worldWith([[0, 0, 0, STONE]])
    expectMiss(clip(world, new Vec3(-2, 0.5, 0.5), new Vec3(2, 0.5, 0.5), { block: 'none', fluid: 'none' }))
  })
})
