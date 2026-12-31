import { describe, expect, it } from 'vitest'
import { BetterWorldBorder } from '../../src/utils/BetterWorldBorder'
import type { WorldBorderLike } from '../../src/api/utils/WorldBorderLike'

function border (centerX: number, centerZ: number, size: number): BetterWorldBorder {
  const half = size / 2
  const worldBorder: WorldBorderLike = {
    getMinX: () => centerX - half,
    getMaxX: () => centerX + half,
    getMinZ: () => centerZ - half,
    getMaxZ: () => centerZ + half
  }
  return new BetterWorldBorder(worldBorder)
}

describe('BetterWorldBorder', () => {
  // Ported from BetterWorldBorderTest#fractionalEdgesContainOnlyBlocksThatAreEntirelyInside
  it('fractional edges contain only blocks that are entirely inside', () => {
    // size 999 around the origin: the edges are at -499.5 and 499.5
    const b = border(0, 0, 999)
    // block -500 spans [-500, -499], so it sticks out past -499.5
    expect(b.entirelyContains(-500, 0)).toBe(false)
    expect(b.entirelyContains(-499, 0)).toBe(true)
    // block 499 spans [499, 500], so it sticks out past 499.5
    expect(b.entirelyContains(499, 0)).toBe(false)
    expect(b.entirelyContains(498, 0)).toBe(true)
    // and the same on z
    expect(b.entirelyContains(0, -500)).toBe(false)
    expect(b.entirelyContains(0, 499)).toBe(false)
    expect(b.entirelyContains(0, -499)).toBe(true)
    expect(b.entirelyContains(0, 498)).toBe(true)
  })

  // Ported from BetterWorldBorderTest#integerEdgesAreUnchanged
  it('integer edges are unchanged', () => {
    const b = border(0, 0, 1000)
    expect(b.entirelyContains(-501, 0)).toBe(false)
    expect(b.entirelyContains(-500, 0)).toBe(true)
    expect(b.entirelyContains(499, 0)).toBe(true)
    expect(b.entirelyContains(500, 0)).toBe(false)
  })

  // Ported from BetterWorldBorderTest#fractionalCenterIsRespected
  it('fractional center is respected', () => {
    // center 0.5, size 10: the edges are at -4.5 and 5.5
    const b = border(0.5, 0.5, 10)
    expect(b.entirelyContains(-5, 0)).toBe(false)
    expect(b.entirelyContains(-4, 0)).toBe(true)
    expect(b.entirelyContains(5, 0)).toBe(false)
    expect(b.entirelyContains(4, 0)).toBe(true)
  })

  it('canPlaceAt moves the allowed area one block in on all sides', () => {
    const integer = border(0, 0, 1000) // edges at -500 and 500
    expect(integer.canPlaceAt(-500, 0)).toBe(false)
    expect(integer.canPlaceAt(-499, 0)).toBe(true)
    expect(integer.canPlaceAt(498, 0)).toBe(true)
    expect(integer.canPlaceAt(499, 0)).toBe(false)
    expect(integer.canPlaceAt(0, -500)).toBe(false)
    expect(integer.canPlaceAt(0, -499)).toBe(true)
    expect(integer.canPlaceAt(0, 498)).toBe(true)
    expect(integer.canPlaceAt(0, 499)).toBe(false)

    const fractional = border(0, 0, 999) // edges at -499.5 and 499.5
    expect(fractional.canPlaceAt(-500, 0)).toBe(false)
    expect(fractional.canPlaceAt(-499, 0)).toBe(true)
    expect(fractional.canPlaceAt(498, 0)).toBe(true)
    expect(fractional.canPlaceAt(499, 0)).toBe(false)
  })
})
