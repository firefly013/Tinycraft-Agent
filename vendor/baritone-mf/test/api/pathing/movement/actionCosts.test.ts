// Ported from Baritone (LGPL-3.0): src/test/java/baritone/pathing/movement/ActionCostsTest.java

import { describe, expect, it } from 'vitest'
import {
  FALL_N_BLOCKS_COST,
  FALL_1_25_BLOCKS_COST,
  FALL_0_25_BLOCKS_COST,
  JUMP_ONE_BLOCK_COST,
  velocity
} from '../../../../src/api/pathing/movement/ActionCosts'

function ticksToBlocks (ticks: number): number {
  let fallDistance = 0
  const integralComponent = Math.floor(ticks)
  for (let tick = 0; tick < integralComponent; tick++) {
    fallDistance += velocity(tick)
  }
  const partialTickComponent = ticks - Math.floor(ticks)
  const finalPartialTickVelocity = velocity(integralComponent)
  const finalPartialTickDistance = finalPartialTickVelocity * partialTickComponent
  fallDistance += finalPartialTickDistance
  return fallDistance
}

describe('ActionCosts', () => {
  it('fall N blocks cost table is consistent', () => {
    expect(FALL_N_BLOCKS_COST.length).toBe(4097) // Fall 0 blocks through fall 4096 blocks
    for (let i = 0; i < 4097; i++) {
      const blocks = ticksToBlocks(FALL_N_BLOCKS_COST[i]!)
      expect(blocks).toBeCloseTo(i, 10) // tolerance 0.00000000001
    }
    expect(FALL_1_25_BLOCKS_COST).toBeCloseTo(6.2344, 4)
    expect(FALL_0_25_BLOCKS_COST).toBeCloseTo(3.0710, 4)
    expect(JUMP_ONE_BLOCK_COST).toBeCloseTo(3.1634, 4)
  })
})
