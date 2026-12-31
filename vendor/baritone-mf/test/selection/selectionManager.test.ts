import { describe, expect, it } from 'vitest'
import { Selection } from '../../src/selection/Selection'
import { SelectionManager } from '../../src/selection/SelectionManager'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { Direction } from '../../src/api/utils/Direction'

function pos (x: number, y: number, z: number): BetterBlockPos {
  return new BetterBlockPos(x, y, z)
}

describe('SelectionManager', () => {
  it('adds selections from corners or existing selection objects', () => {
    const manager = new SelectionManager()

    expect(manager.getSelections()).toEqual([])
    expect(manager.getOnlySelection()).toBe(null)
    expect(manager.getLastSelection()).toBe(null)

    const first = manager.addSelection(pos(0, 0, 0), pos(1, 1, 1))
    expect(first).toBeInstanceOf(Selection)
    expect(first.pos1()).toEqual(pos(0, 0, 0))
    expect(first.pos2()).toEqual(pos(1, 1, 1))
    expect(manager.getOnlySelection()).toBe(first)
    expect(manager.getLastSelection()).toBe(first)

    const explicit = new Selection(pos(2, 2, 2), pos(3, 3, 3))
    expect(manager.addSelection(explicit)).toBe(explicit)
    expect(manager.getSelections()).toEqual([first, explicit])
    expect(manager.getOnlySelection()).toBe(null)
    expect(manager.getLastSelection()).toBe(explicit)
  })

  it('returns the live selection array snapshot in oldest-to-newest order', () => {
    const manager = new SelectionManager()
    const before = manager.getSelections()
    expect(before).toEqual([])

    const first = manager.addSelection(pos(0, 0, 0), pos(1, 1, 1))
    const afterAdd = manager.getSelections()
    expect(afterAdd).not.toBe(before)
    expect(afterAdd).toEqual([first])
  })

  it('removes one selection by identity and removes all with a snapshot result', () => {
    const manager = new SelectionManager()
    const first = manager.addSelection(pos(0, 0, 0), pos(1, 1, 1))
    const second = manager.addSelection(pos(2, 2, 2), pos(3, 3, 3))
    const equalButDistinct = new Selection(pos(0, 0, 0), pos(1, 1, 1))

    expect(manager.removeSelection(equalButDistinct)).toBe(equalButDistinct)
    expect(manager.getSelections()).toEqual([first, second])

    expect(manager.removeSelection(first)).toBe(first)
    expect(manager.getSelections()).toEqual([second])
    expect(manager.getOnlySelection()).toBe(second)

    const all = manager.removeAllSelections()
    expect(all).toEqual([second])
    expect(manager.getSelections()).toEqual([])
    expect(manager.getOnlySelection()).toBe(null)
  })

  it('expands, contracts and shifts a selection in place preserving order', () => {
    const manager = new SelectionManager()
    const first = manager.addSelection(pos(0, 0, 0), pos(2, 2, 2))
    const second = manager.addSelection(pos(10, 10, 10), pos(12, 12, 12))

    const expanded = manager.expand(first, Direction.UP, 2)
    expect(expanded).not.toBe(null)
    expect(expanded!.max()).toEqual(pos(2, 4, 2))
    expect(manager.getSelections()).toEqual([expanded, second])
    expect(manager.getLastSelection()).toBe(second)
    expect(manager.getSelections()[0]).toBe(expanded)

    const contracted = manager.contract(expanded!, Direction.DOWN, 1)
    expect(contracted!.min()).toEqual(pos(0, 0, 0))
    expect(contracted!.max()).toEqual(pos(2, 3, 2))
    expect(manager.getSelections()).toEqual([contracted, second])

    const shifted = manager.shift(second, Direction.WEST, 3)
    expect(shifted!.pos1()).toEqual(pos(7, 10, 10))
    expect(shifted!.pos2()).toEqual(pos(9, 12, 12))
    expect(manager.getSelections()).toEqual([contracted, shifted])
    expect(manager.getLastSelection()).toBe(shifted)
  })

  it('returns null when transforming a selection it does not contain', () => {
    const manager = new SelectionManager()
    const added = manager.addSelection(pos(0, 0, 0), pos(1, 1, 1))
    const foreign = new Selection(pos(0, 0, 0), pos(1, 1, 1))

    expect(manager.expand(foreign, Direction.UP, 1)).toBe(null)
    expect(manager.contract(foreign, Direction.UP, 1)).toBe(null)
    expect(manager.shift(foreign, Direction.UP, 1)).toBe(null)
    expect(manager.getSelections()).toEqual([added])
  })
})
