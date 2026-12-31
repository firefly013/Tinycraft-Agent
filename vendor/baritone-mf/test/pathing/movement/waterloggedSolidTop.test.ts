import { describe, expect, it } from 'vitest'
import { BlockState } from '../../../src/utils/BlockState'
import { MovementHelper } from '../../../src/pathing/movement/MovementHelper'

// Ported from reference/baritone/src/test/java/baritone/pathing/movement/WaterloggedSolidTopTest.java
describe('WaterloggedSolidTopTest', () => {
  const slab = (type: 'top' | 'bottom' | 'double', waterlogged: boolean) =>
    BlockState.fromName('quartz_slab', { type, waterlogged })

  it('waterloggedTopSlabIsSolidTop', () => {
    expect(MovementHelper.isWater(slab('top', true))).toBe(true)
    expect(MovementHelper.isWaterloggedSolidTop(slab('top', true))).toBe(true)
  })

  it('otherBlocksAreNot', () => {
    expect(MovementHelper.isWaterloggedSolidTop(slab('top', false))).toBe(false)
    expect(MovementHelper.isWaterloggedSolidTop(slab('bottom', true))).toBe(false)
    expect(MovementHelper.isWaterloggedSolidTop(BlockState.fromName('water'))).toBe(false)
    expect(MovementHelper.isWaterloggedSolidTop(BlockState.fromName('stone'))).toBe(false)
  })
})
