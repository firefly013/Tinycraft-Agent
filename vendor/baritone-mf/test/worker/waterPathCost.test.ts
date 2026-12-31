import { describe, expect, it } from 'vitest'
import { Settings } from '../../src/api/Settings'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import { BlockState } from '../../src/utils/BlockState'
import { handleSearchRequest } from '../../src/worker/pathWorker'
import {
  FLOOR_Y,
  STONE_ID,
  makeContextSnapshot,
  makeSearchMessage,
  makeWorkerState
} from './pathWorkerFixtures'

const WATER_ID = BlockState.fromName('water').stateId
const ROOM_CHUNKS: [number, number][] = [[-1, -1], [-1, 0], [0, -1], [0, 0]]

/** Floor at y=63, wall across x=2 from z=-8..8 except the water gap at (2,64,0). */
function wallWithWaterGap (x: number, y: number, z: number): number | null {
  if (y === FLOOR_Y) return STONE_ID
  if (x === 2 && z >= -8 && z <= 8 && z !== 0 && (y === 64 || y === 65)) return STONE_ID
  if (x === 2 && z === 0 && y === 64) return WATER_ID
  return null
}

/** One-block-wide corridor along x with a single water block at (2,64,0), sealed at both ends. */
function forcedWaterCorridor (x: number, y: number, z: number): number | null {
  if (y === FLOOR_Y) return STONE_ID
  if (x < 0 || x > 4) {
    return x >= -1 && x <= 5 && z >= -2 && z <= 2 && (y === 64 || y === 65) ? STONE_ID : null
  }
  if ((z === -1 || z === 1) && (y === 64 || y === 65)) return STONE_ID
  if (x === 2 && z === 0 && y === 64) return WATER_ID
  return null
}

function search (settings: Settings, fill: (x: number, y: number, z: number) => number | null, goal: GoalBlock = new GoalBlock(4, 64, 0)) {
  const state = makeWorkerState(ROOM_CHUNKS, fill)
  const context = makeContextSnapshot(settings)
  return handleSearchRequest(
    makeSearchMessage(1, [0, 64, 0], goal, {
      context,
      primaryTimeoutMS: 5000,
      failureTimeoutMS: 5000
    }),
    state
  )
}

describe('waterPathCost in the path worker', () => {
  it('prefers a dry detour when waterPathCost is high even if the water route is much shorter', () => {
    const settings = new Settings()
    settings.waterPathCost.value = 1_000_000

    const viaWater = search(new Settings(), wallWithWaterGap)
    const dry = search(settings, wallWithWaterGap)

    expect(viaWater.status).toBe('success')
    expect(viaWater.positions).toContainEqual([2, 64, 0])
    expect(dry.status).toBe('success')
    expect(dry.positions).not.toContainEqual([2, 64, 0])
    expect(dry.positions?.at(-1)).toEqual([4, 64, 0])
  })

  it('still crosses water when there is no dry route', () => {
    const settings = new Settings()
    settings.waterPathCost.value = 1_000_000
    settings.allowBreak.value = false
    const result = search(settings, forcedWaterCorridor)
    expect(result.status).toBe('success')
    expect(result.positions).toContainEqual([2, 64, 0])
    expect(result.positions?.at(-1)).toEqual([4, 64, 0])
  })

  it('carries waterPathCost through snapshotSettings without explicit worker plumbing', () => {
    const settings = new Settings()
    settings.waterPathCost.value = 42
    const snapshot = makeContextSnapshot(settings)
    expect(snapshot.settings.waterPathCost).toBe(42)
  })
})
