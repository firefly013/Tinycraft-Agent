import { describe, expect, it } from 'vitest'
import { BlockPos } from '../../../src/api/utils/BlockPos'
import { Direction } from '../../../src/api/utils/Direction'
import { GoalPlaceBlock, goalFromJSON } from '../../../src/api/pathing/goals'
import { GoalPlaceBlock as RootGoalPlaceBlock } from '../../../src/index'
import { handleSearchRequest } from '../../../src/worker/pathWorker'
import { TestWorld } from '../../pathing/movement/helpers'
import {
  STONE_ID,
  makeContextSnapshot,
  makeSearchMessage,
  makeWorkerState
} from '../../worker/pathWorkerFixtures'

function placeWorld (): TestWorld {
  const world = new TestWorld()
  world.fill(-2, 63, -2, 8, 63, 2, 'stone') // floor at y=63
  return world
}

describe('GoalPlaceBlock', () => {
  it('is satisfied when the feet are within range and a placeable face is visible', () => {
    const world = placeWorld()
    const target = new BlockPos(1, 64, 0) // air block above the floor to place into
    const goal = new GoalPlaceBlock(target, { range: 3 })
    expect(goal.getGoalPos()).toEqual(target)
    expect(goal.isInGoalWithWorld(0, 64, 0, world)).toBe(true)
    expect(goal.isInGoalWithWorld(0, 64, 1, world)).toBe(true)
    // same range with LOS disabled still uses range/standing checks
    const noLos = new GoalPlaceBlock(target, { range: 3, LOS: false })
    expect(noLos.isInGoalWithWorld(0, 64, 0, world)).toBe(true)
  })

  it('rejects standing inside / directly below the target block', () => {
    const world = placeWorld()
    const target = new BlockPos(1, 64, 0)
    const goal = new GoalPlaceBlock(target, { range: 3 })
    expect(goal.isInGoalWithWorld(1, 64, 0, world)).toBe(false)
    expect(goal.isInGoalWithWorld(1, 63, 0, world)).toBe(false)
  })

  it('rejects positions outside range', () => {
    const world = placeWorld()
    const target = new BlockPos(1, 64, 0)
    expect(new GoalPlaceBlock(target, { range: 3 }).isInGoalWithWorld(5, 64, 0, world)).toBe(false)
    expect(new GoalPlaceBlock(target, { range: 1 }).isInGoalWithWorld(3, 64, 0, world)).toBe(false)
    expect(new GoalPlaceBlock(target, { range: 1 }).isInGoalWithWorld(2, 64, 0, world)).toBe(true)
  })

  it('rejects positions whose line of sight to every placement face is blocked', () => {
    const world = placeWorld()
    const target = new BlockPos(3, 64, 0)
    world.set(1, 65, 0, 'stone') // blocks the ray from head at (0.5, 65.62, 0.5) to the floor face
    const goal = new GoalPlaceBlock(target, { range: 3 })
    expect(goal.isInGoalWithWorld(0, 64, 0, world)).toBe(false)
    world.set(1, 65, 0, 'air')
    expect(goal.isInGoalWithWorld(0, 64, 0, world)).toBe(true)
  })

  it('rejects positions with no adjacent placeable reference block', () => {
    const world = new TestWorld()
    world.fill(-2, 0, -2, 8, 0, 2, 'air')
    const target = new BlockPos(0, 64, 0) // floating in air, no reference face
    const goal = new GoalPlaceBlock(target, { range: 3 })
    expect(goal.isInGoalWithWorld(0, 63, 0, world)).toBe(false)
  })

  it('accepts the pathfinder-compatible (pos, world, options) constructor and checks LOS in isInGoal', () => {
    const world = placeWorld()
    const target = new BlockPos(3, 64, 0)
    const bound = new GoalPlaceBlock(target, world, { range: 3 })
    expect(bound.isInGoal(0, 64, 0)).toBe(true)
    world.set(1, 65, 0, 'stone')
    expect(bound.isInGoal(0, 64, 0)).toBe(false)
  })

  it('honors the faces option (directions from the target to the reference block)', () => {
    const world = placeWorld()
    const target = new BlockPos(1, 64, 0)
    expect(new GoalPlaceBlock(target, { range: 3, faces: [Direction.DOWN] }).isInGoalWithWorld(0, 64, 0, world)).toBe(true)
    expect(new GoalPlaceBlock(target, { range: 3, faces: [Direction.NORTH] }).isInGoalWithWorld(0, 64, 0, world)).toBe(false)
  })

  it('exposes heuristic, equality, toString and JSON codec round-trip', () => {
    const goal = new GoalPlaceBlock(new BlockPos(10, 64, -5), { range: 2, LOS: false, faces: [Direction.DOWN, Direction.EAST] })
    expect(goal.heuristic(10, 64, -5)).toBe(0)
    expect(goal.heuristic(13, 64, -5)).toBeGreaterThan(0)
    expect(goal.equals(new GoalPlaceBlock(new BlockPos(10, 64, -5), { range: 2, LOS: false, faces: [Direction.DOWN, Direction.EAST] }))).toBe(true)
    expect(goal.equals(new GoalPlaceBlock(new BlockPos(10, 64, -5), { range: 3, LOS: false }))).toBe(false)
    expect(goal.toString()).toContain('GoalPlaceBlock')
    expect(goal.toJSON()).toMatchObject({ type: 'GoalPlaceBlock', x: 10, y: 64, z: -5, range: 2, LOS: false })

    const restored = goalFromJSON(JSON.parse(JSON.stringify(goal.toJSON())))
    expect(restored).toBeInstanceOf(GoalPlaceBlock)
    expect(restored.toJSON()).toEqual(goal.toJSON())
    expect(restored.toString()).toBe(goal.toString())
    expect(goal.equals(restored)).toBe(true)
    expect(RootGoalPlaceBlock).toBe(GoalPlaceBlock)
  })

  it('is evaluated world-aware inside the path worker (A* stops at a valid placement stand)', () => {
    const state = makeWorkerState([[0, 0]], (_x, y) => (y === 63 ? STONE_ID : null))
    const message = makeSearchMessage(1, [0, 64, 0], new GoalPlaceBlock(new BlockPos(4, 64, 0), { range: 3 }), {
      context: makeContextSnapshot(),
      primaryTimeoutMS: 5000,
      failureTimeoutMS: 5000
    })
    const result = handleSearchRequest(message, state)
    expect(result.status).toBe('success')
    expect(result.reachedGoal).toBe(true)
    const last = result.positions!.at(-1)!
    expect(last).not.toEqual([4, 64, 0]) // cannot stand inside the target cell
    expect(Math.hypot(last[0] - 4, last[1] - 64, last[2])).toBeLessThanOrEqual(3)
    const world = new TestWorld()
    world.fill(-2, 63, -2, 20, 63, 20, 'stone')
    expect(new GoalPlaceBlock(new BlockPos(4, 64, 0), { range: 3 }).isInGoalWithWorld(last[0], last[1], last[2], world)).toBe(true)
  })
})
