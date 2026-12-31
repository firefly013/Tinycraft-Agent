import { describe, expect, it } from 'vitest'
import { Selection } from '../../src/selection/Selection'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { Direction } from '../../src/api/utils/Direction'

function pos (x: number, y: number, z: number): BetterBlockPos {
  return new BetterBlockPos(x, y, z)
}

describe('Selection corner math', () => {
  it('computes min, max, size and aabb independent of corner order', () => {
    const selection = new Selection(pos(10, 5, -2), pos(2, 8, 4))

    expect(selection.pos1()).toEqual(pos(10, 5, -2))
    expect(selection.pos2()).toEqual(pos(2, 8, 4))
    expect(selection.min()).toEqual(pos(2, 5, -2))
    expect(selection.max()).toEqual(pos(10, 8, 4))
    expect(selection.size().getX()).toBe(9)
    expect(selection.size().getY()).toBe(4)
    expect(selection.size().getZ()).toBe(7)

    const aabb = selection.aabb()
    expect(aabb.minX).toBe(2)
    expect(aabb.minY).toBe(5)
    expect(aabb.minZ).toBe(-2)
    expect(aabb.maxX).toBe(11)
    expect(aabb.maxY).toBe(9)
    expect(aabb.maxZ).toBe(5)
  })

  it('formats toString like upstream', () => {
    const selection = new Selection(pos(1, 2, 3), pos(4, 5, 6))
    expect(selection.toString()).toBe(
      'Selection{pos1=BetterBlockPos{x=1,y=2,z=3},pos2=BetterBlockPos{x=4,y=5,z=6}}'
    )
  })
})

describe('Selection expand', () => {
  it('expands the corner furthest in the direction', () => {
    const selection = new Selection(pos(2, 2, 2), pos(5, 5, 5))

    const up = selection.expand(Direction.UP, 3)
    expect(up.pos1()).toEqual(pos(2, 2, 2))
    expect(up.pos2()).toEqual(pos(5, 8, 5))
    expect(up.max()).toEqual(pos(5, 8, 5))

    const down = selection.expand(Direction.DOWN, 3)
    expect(down.pos1()).toEqual(pos(2, -1, 2))
    expect(down.pos2()).toEqual(pos(5, 5, 5))
    expect(down.min()).toEqual(pos(2, -1, 2))
    expect(down.size().getY()).toBe(7)
  })

  it('tracks which corner is pos2 when pos1 is the higher corner', () => {
    const selection = new Selection(pos(5, 5, 5), pos(2, 2, 2))

    const up = selection.expand(Direction.UP, 3)
    expect(up.pos1()).toEqual(pos(5, 8, 5))
    expect(up.pos2()).toEqual(pos(2, 2, 2))
    expect(up.max()).toEqual(pos(5, 8, 5))

    const down = selection.expand(Direction.DOWN, 3)
    expect(down.pos1()).toEqual(pos(5, 5, 5))
    expect(down.pos2()).toEqual(pos(2, -1, 2))
    expect(down.min()).toEqual(pos(2, -1, 2))
  })

  it('works on horizontal axes as well', () => {
    const selection = new Selection(pos(0, 0, 0), pos(2, 2, 2))
    expect(selection.expand(Direction.EAST, 1).max()).toEqual(pos(3, 2, 2))
    expect(selection.expand(Direction.WEST, 1).min()).toEqual(pos(-1, 0, 0))
    expect(selection.expand(Direction.SOUTH, 1).max()).toEqual(pos(2, 2, 3))
    expect(selection.expand(Direction.NORTH, 1).min()).toEqual(pos(0, 0, -1))
  })
})

describe('Selection contract', () => {
  it('contracts the corner furthest in the direction', () => {
    const selection = new Selection(pos(0, 0, 0), pos(4, 4, 4))

    const up = selection.contract(Direction.UP, 2)
    expect(up.pos1()).toEqual(pos(0, 2, 0))
    expect(up.pos2()).toEqual(pos(4, 4, 4))
    expect(up.min()).toEqual(pos(0, 2, 0))
    expect(up.max()).toEqual(pos(4, 4, 4))
    expect(up.size().getY()).toBe(3)

    const down = selection.contract(Direction.DOWN, 2)
    expect(down.pos1()).toEqual(pos(0, 0, 0))
    expect(down.pos2()).toEqual(pos(4, 2, 4))
    expect(down.size().getY()).toBe(3)
  })

  it('honours pos1/pos2 orientation like upstream', () => {
    const selection = new Selection(pos(4, 4, 4), pos(0, 0, 0))
    const up = selection.contract(Direction.UP, 1)
    expect(up.pos1()).toEqual(pos(4, 4, 4))
    expect(up.pos2()).toEqual(pos(0, 1, 0))
    const down = selection.contract(Direction.DOWN, 1)
    expect(down.pos1()).toEqual(pos(4, 3, 4))
    expect(down.pos2()).toEqual(pos(0, 0, 0))
  })

  it('clamps so a selection never becomes empty', () => {
    const single = new Selection(pos(1, 2, 3), pos(1, 2, 3))
    const contracted = single.contract(Direction.UP, 10)
    expect(contracted.min()).toEqual(pos(1, 2, 3))
    expect(contracted.max()).toEqual(pos(1, 2, 3))
    expect(contracted.size().getY()).toBe(1)

    const tall = new Selection(pos(0, 0, 0), pos(0, 3, 0))
    const clamped = tall.contract(Direction.UP, 10)
    expect(clamped.pos1()).toEqual(pos(0, 3, 0))
    expect(clamped.pos2()).toEqual(pos(0, 3, 0))
    expect(clamped.size().getY()).toBe(1)
  })
})

describe('Selection shift', () => {
  it('moves both corners without resizing', () => {
    const selection = new Selection(pos(1, 2, 3), pos(4, 5, 6))
    const shifted = selection.shift(Direction.EAST, 2)
    expect(shifted.pos1()).toEqual(pos(3, 2, 3))
    expect(shifted.pos2()).toEqual(pos(6, 5, 6))
    expect(shifted.min()).toEqual(pos(3, 2, 3))
    expect(shifted.max()).toEqual(pos(6, 5, 6))
    expect(shifted.size().getX()).toBe(4)
  })
})

describe('Selection convenience queries', () => {
  const selection = new Selection(pos(0, 0, 0), pos(2, 2, 2))

  it('contains block positions and other selections inclusively', () => {
    expect(selection.contains(pos(0, 0, 0))).toBe(true)
    expect(selection.contains(pos(2, 2, 2))).toBe(true)
    expect(selection.contains(new BlockPos(1, 1, 1))).toBe(true)
    expect(selection.contains(1, 1, 1)).toBe(true)
    expect(selection.contains(3, 0, 0)).toBe(false)
    expect(selection.contains(-1, 0, 0)).toBe(false)

    expect(selection.contains(new Selection(pos(1, 1, 1), pos(2, 2, 2)))).toBe(true)
    expect(selection.contains(new Selection(pos(0, 0, 0), pos(3, 2, 2)))).toBe(false)
  })

  it('intersects overlapping and touching selections but not adjacent ones', () => {
    expect(selection.intersects(new Selection(pos(2, 2, 2), pos(4, 4, 4)))).toBe(true)
    expect(selection.intersects(new Selection(pos(1, 1, 1), pos(1, 1, 1)))).toBe(true)
    expect(selection.intersects(new Selection(pos(0, 0, 0), pos(0, 0, 0)))).toBe(true)
    expect(selection.intersects(new Selection(pos(3, 0, 0), pos(4, 2, 2)))).toBe(false)
    expect(selection.intersects(new Selection(pos(0, 3, 0), pos(2, 4, 2)))).toBe(false)
    expect(selection.intersects(new Selection(pos(0, 0, 3), pos(2, 2, 4)))).toBe(false)
  })

  it('withIn checks points and full containment', () => {
    expect(selection.withIn(pos(1, 1, 1))).toBe(true)
    expect(selection.withIn(3, 0, 0)).toBe(false)
    expect(new Selection(pos(1, 1, 1), pos(2, 2, 2)).withIn(selection)).toBe(true)
    expect(selection.withIn(new Selection(pos(1, 1, 1), pos(2, 2, 2)))).toBe(false)
  })

  it('reports positions relative to the min corner', () => {
    const rel = new Selection(pos(10, 20, 30), pos(12, 22, 32))
    expect(rel.relativePos(pos(10, 20, 30))).toEqual(pos(0, 0, 0))
    expect(rel.relativePos(pos(11, 21, 31))).toEqual(pos(1, 1, 1))
    expect(rel.relativePos(pos(12, 22, 32))).toEqual(pos(2, 2, 2))
  })
})
