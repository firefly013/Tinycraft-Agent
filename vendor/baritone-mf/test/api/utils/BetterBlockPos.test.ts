import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import { BlockPos } from '../../../src/api/utils/BlockPos'
import { BetterBlockPos } from '../../../src/api/utils/BetterBlockPos'
import { Direction } from '../../../src/api/utils/Direction'

describe('BetterBlockPosTest', () => {
  /**
   * Make sure BetterBlockPos behaves just like BlockPos
   */
  it('testSimple', () => {
    const pos = new BlockPos(1, 2, 3)
    const better = new BetterBlockPos(1, 2, 3)
    expect(pos.equals(better)).toBe(true)
    expect(better.equals(pos)).toBe(true)
    expect(pos.above().equals(better.above())).toBe(true)
    expect(pos.below().equals(better.below())).toBe(true)
    expect(pos.north().equals(better.north())).toBe(true)
    expect(pos.south().equals(better.south())).toBe(true)
    expect(pos.east().equals(better.east())).toBe(true)
    expect(pos.west().equals(better.west())).toBe(true)
    for (const dir of Direction.values()) {
      expect(pos.relative(dir).equals(better.relative(dir))).toBe(true)
      expect(pos.relative(dir, 0)).toBe(pos)
      expect(better.relative(dir, 0)).toBe(better)
      for (let i = -10; i < 10; i++) {
        expect(pos.relative(dir, i).equals(better.relative(dir, i))).toBe(true)
      }
      expect(better.relative(dir, 0)).toBe(better)
    }
    for (let i = -10; i < 10; i++) {
      expect(pos.above(i).equals(better.above(i))).toBe(true)
      expect(pos.below(i).equals(better.below(i))).toBe(true)
      expect(pos.north(i).equals(better.north(i))).toBe(true)
      expect(pos.south(i).equals(better.south(i))).toBe(true)
      expect(pos.east(i).equals(better.east(i))).toBe(true)
      expect(pos.west(i).equals(better.west(i))).toBe(true)
    }
    expect(better.relative(null as unknown as Direction, 0)).toBe(better)
  })

  /**
   * equals must return false for objects that are not positions, as the Object contract requires,
   * instead of throwing.
   */
  it('testEqualsWithUnrelatedTypes', () => {
    const better = new BetterBlockPos(1, 2, 3)
    expect(better.equals(null as unknown as BlockPos)).toBe(false)
    expect(better.equals('not a position' as unknown as BlockPos)).toBe(false)
    expect(better.equals({} as unknown as BlockPos)).toBe(false)
    // same coordinates in a plain BlockPos still compare equal, in both directions
    const pos = new BlockPos(1, 2, 3)
    expect(better.equals(pos)).toBe(true)
    expect(pos.equals(better)).toBe(true)
  })

  it('constructs from doubles by flooring and from another BlockPos', () => {
    const floored = new BetterBlockPos(1.9, 2.1, -0.1)
    expect(floored.x).toBe(1)
    expect(floored.y).toBe(2)
    expect(floored.z).toBe(-1)
    expect(new BetterBlockPos(floored).equals(floored)).toBe(true)
    expect(BetterBlockPos.from(null)).toBeNull()
    expect(BetterBlockPos.from(new BlockPos(4, 5, 6))).toEqual(new BetterBlockPos(4, 5, 6))
  })

  it('returns BetterBlockPos instances from offset operations', () => {
    const better = new BetterBlockPos(1, 2, 3)
    expect(better.above()).toBeInstanceOf(BetterBlockPos)
    expect(better.below()).toBeInstanceOf(BetterBlockPos)
    expect(better.north()).toBeInstanceOf(BetterBlockPos)
    expect(better.south()).toBeInstanceOf(BetterBlockPos)
    expect(better.east()).toBeInstanceOf(BetterBlockPos)
    expect(better.west()).toBeInstanceOf(BetterBlockPos)
    expect(better.relative(Direction.EAST)).toBeInstanceOf(BetterBlockPos)
    expect(better.relative(Direction.EAST, 2)).toBeInstanceOf(BetterBlockPos)
    expect(better.above(0)).toBe(better)
    expect(better.below(0)).toBe(better)
    expect(better.north(0)).toBe(better)
    expect(better.south(0)).toBe(better)
    expect(better.east(0)).toBe(better)
    expect(better.west(0)).toBe(better)
  })

  it('computes distances', () => {
    const pos = new BetterBlockPos(1, 2, 3)
    expect(pos.distanceSq(new BetterBlockPos(4, 6, 3))).toBe(25)
    expect(pos.distanceTo(new BetterBlockPos(4, 6, 3))).toBe(5)
  })

  it('serializes and deserializes longs', () => {
    const cases: Array<[number, number, number]> = [
      [0, 0, 0],
      [1, 2, 3],
      [-1, -64, -2],
      [33554431, 2047, -33554432],
      [-33554432, -2048, 33554431]
    ]
    for (const [x, y, z] of cases) {
      const serialized = BetterBlockPos.serializeToLong(x, y, z)
      const roundTripped = BetterBlockPos.deserializeFromLong(serialized)
      expect(roundTripped.x).toBe(x)
      expect(roundTripped.y).toBe(y)
      expect(roundTripped.z).toBe(z)
    }
  })

  it('longHash is consistent between overloads and wraps like a Java long', () => {
    const pos = new BetterBlockPos(1, 2, 3)
    expect(BetterBlockPos.longHash(pos)).toBe(BetterBlockPos.longHash(1, 2, 3))
    expect(BetterBlockPos.longHash(1, 2, 3)).not.toBe(BetterBlockPos.longHash(3, 2, 1))
  })

  it('formats toString like upstream', () => {
    expect(new BetterBlockPos(1, 2, 3).toString()).toBe('BetterBlockPos{x=1,y=2,z=3}')
  })
})

describe('BlockPos', () => {
  it('constructs from Vec3 with floor semantics', () => {
    expect(BlockPos.fromVec3(new Vec3(1.9, 2.1, -0.1))).toEqual(new BlockPos(1, 2, -1))
  })

  it('lives in long packing and round trips through fromLong', () => {
    const cases: Array<[number, number, number]> = [
      [0, 0, 0],
      [1, 2, 3],
      [-1, -64, -2],
      [33554431, 2047, -33554432],
      [-33554432, -2048, 33554431]
    ]
    for (const [x, y, z] of cases) {
      const packed = new BlockPos(x, y, z).asLong()
      const roundTripped = BlockPos.fromLong(packed)
      expect(roundTripped.x).toBe(x)
      expect(roundTripped.y).toBe(y)
      expect(roundTripped.z).toBe(z)
    }
  })

  it('offset and subtract accept BlockPos vectors', () => {
    const pos = new BlockPos(1, 2, 3)
    expect(pos.offset(new BlockPos(1, 1, 1))).toEqual(new BlockPos(2, 3, 4))
    expect(pos.subtract(new BlockPos(1, 1, 1))).toEqual(new BlockPos(0, 1, 2))
    expect(pos.offset(1, 2, 3)).toEqual(new BlockPos(2, 4, 6))
  })

  it('has a perpendicular cross product', () => {
    expect(new BlockPos(0, 1, 0).cross(new BlockPos(1, 0, 0))).toEqual(new BlockPos(0, 0, -1))
  })
})

describe('Direction', () => {
  it('matches Minecraft step vectors and opposites', () => {
    expect(Direction.DOWN.getOpposite()).toBe(Direction.UP)
    expect(Direction.UP.getOpposite()).toBe(Direction.DOWN)
    expect(Direction.NORTH.getOpposite()).toBe(Direction.SOUTH)
    expect(Direction.SOUTH.getOpposite()).toBe(Direction.NORTH)
    expect(Direction.WEST.getOpposite()).toBe(Direction.EAST)
    expect(Direction.EAST.getOpposite()).toBe(Direction.WEST)
    expect(Direction.NORTH.getStepZ()).toBe(-1)
    expect(Direction.SOUTH.getStepZ()).toBe(1)
    expect(Direction.EAST.getStepX()).toBe(1)
    expect(Direction.WEST.getStepX()).toBe(-1)
    expect(Direction.UP.getStepY()).toBe(1)
    expect(Direction.DOWN.getStepY()).toBe(-1)
  })

  it('has values() in declaration order', () => {
    expect(Direction.values()).toEqual([
      Direction.DOWN,
      Direction.UP,
      Direction.NORTH,
      Direction.SOUTH,
      Direction.WEST,
      Direction.EAST
    ])
  })

  it('supports horizontal rotation helpers', () => {
    expect(Direction.NORTH.getClockWise()).toBe(Direction.EAST)
    expect(Direction.EAST.getClockWise()).toBe(Direction.SOUTH)
    expect(Direction.SOUTH.getClockWise()).toBe(Direction.WEST)
    expect(Direction.WEST.getClockWise()).toBe(Direction.NORTH)
    expect(Direction.NORTH.getCounterClockWise()).toBe(Direction.WEST)
    expect(Direction.from2DDataValue(0)).toBe(Direction.SOUTH)
    expect(Direction.from2DDataValue(1)).toBe(Direction.WEST)
    expect(Direction.from2DDataValue(2)).toBe(Direction.NORTH)
    expect(Direction.from2DDataValue(3)).toBe(Direction.EAST)
    expect(Direction.EAST.getAxis()).toBe(Direction.Axis.X)
    expect(Direction.UP.getAxis()).toBe(Direction.Axis.Y)
    expect(Direction.NORTH.getAxis()).toBe(Direction.Axis.Z)
  })
})
