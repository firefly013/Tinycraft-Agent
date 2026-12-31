// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/movement/ActionCosts.java

export const WALK_ONE_BLOCK_COST = 20 / 4.317 // 4.633
export const WALK_ONE_IN_WATER_COST = 20 / 2.2 // 9.091
export const SWIM_ONE_BLOCK_COST = 20 / 2.86 // 6.993
export const WALK_ONE_OVER_SOUL_SAND_COST = WALK_ONE_BLOCK_COST * 2 // 0.4 in BlockSoulSand but effectively about half
export const LADDER_UP_ONE_COST = 20 / 2.35 // 8.511
export const LADDER_DOWN_ONE_COST = 20 / 3.0 // 6.667
export const SNEAK_ONE_BLOCK_COST = 20 / 1.3 // 15.385
export const SPRINT_ONE_BLOCK_COST = 20 / 5.612 // 3.564
export const SPRINT_MULTIPLIER = SPRINT_ONE_BLOCK_COST / WALK_ONE_BLOCK_COST // 0.769
export const WALK_OFF_BLOCK_COST = WALK_ONE_BLOCK_COST * 0.8 // 3.706
export const CENTER_AFTER_FALL_COST = WALK_ONE_BLOCK_COST - WALK_OFF_BLOCK_COST // 0.927
export const COST_INF = 1000000

export function velocity (ticks: number): number {
  return (Math.pow(0.98, ticks) - 1) * -3.92
}

export function oldFormula (ticks: number): number {
  return -3.92 * (99 - 49.5 * (Math.pow(0.98, ticks) + 1) - ticks)
}

export function distanceToTicks (distance: number): number {
  if (distance === 0) {
    return 0 // Avoid 0/0 NaN
  }
  let tmpDistance = distance
  let tickCount = 0
  for (;;) {
    const fallDistance = velocity(tickCount)
    if (tmpDistance <= fallDistance) {
      return tickCount + tmpDistance / fallDistance
    }
    tmpDistance -= fallDistance
    tickCount++
  }
}

export function generateFallNBlocksCost (): number[] {
  const costs: number[] = new Array(4097)
  for (let i = 0; i < 4097; i++) {
    costs[i] = distanceToTicks(i)
  }
  return costs
}

export const FALL_N_BLOCKS_COST: readonly number[] = generateFallNBlocksCost()
export const FALL_1_25_BLOCKS_COST = distanceToTicks(1.25)
export const FALL_0_25_BLOCKS_COST = distanceToTicks(0.25)
export const JUMP_ONE_BLOCK_COST = FALL_1_25_BLOCKS_COST - FALL_0_25_BLOCKS_COST
