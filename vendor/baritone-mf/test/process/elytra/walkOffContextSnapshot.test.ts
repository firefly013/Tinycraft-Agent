import { describe, expect, it } from 'vitest'
import { buildCalculationContextSnapshot } from '../../../src/worker/contextSnapshot'
import { WalkOffCalculationContext } from '../../../src/process/ElytraProcess'
import { COST_INF } from '../../../src/api/pathing/movement/ActionCosts'
import { makeHarness } from './fakeElytraHarness'

describe('WalkOffCalculationContext snapshot', () => {
  it('captures the auto-jump overrides for the worker calculation context', () => {
    const harness = makeHarness()
    const context = new WalkOffCalculationContext(harness.baritone)
    expect(context.costOfPlacingAt(0, 0, 0, undefined as never)).toBe(COST_INF)
    expect(context.breakCostMultiplierAt(0, 0, 0, undefined as never)).toBe(COST_INF)
    expect(context.placeBucketCost()).toBe(COST_INF)
    expect(context.allowFallIntoLava).toBe(true)
    expect(context.minFallHeight).toBe(8)
    expect(context.maxFallHeightNoWater).toBe(10000)

    const snapshot = buildCalculationContextSnapshot(
      harness.baritone,
      { minX: -1, maxX: 1, minZ: -1, maxZ: 1 },
      context
    )
    expect(snapshot.allowFallIntoLava).toBe(true)
    expect(snapshot.minFallHeight).toBe(8)
    expect(snapshot.maxFallHeightNoWater).toBe(10000)
    expect(snapshot.forbidBlockChanges).toBe(true)

    // Without a custom context the optional override fields are omitted (backward-compatible snapshot).
    const plain = buildCalculationContextSnapshot(harness.baritone, { minX: -1, maxX: 1, minZ: -1, maxZ: 1 })
    expect('allowFallIntoLava' in plain).toBe(false)
    expect('forbidBlockChanges' in plain).toBe(false)
  })
})
