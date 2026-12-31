import { describe, expect, it } from 'vitest'
import { BlockPos } from '../../../src/api/utils/BlockPos'
import { goalFromJSON as goalFromJSONFromGoalModule } from '../../../src/api/pathing/goals/Goal'
import { Direction } from '../../../src/api/utils/Direction'
import {
  Goal,
  GoalAxis,
  GoalBlock,
  GoalComposite,
  GoalGetToBlock,
  GoalInverted,
  GoalJSON,
  GoalNear,
  GoalRunAway,
  GoalStrictDirection,
  GoalTwoBlocks,
  GoalXZ,
  GoalYLevel,
  goalFromJSON,
  registerGoalCodec
} from '../../../src/api/pathing/goals'

function roundTrip(goal: Goal): Goal {
  // Simulate the worker boundary: only JSON-serializable data crosses it.
  const json = JSON.parse(JSON.stringify(goal.toJSON())) as GoalJSON
  return goalFromJSON(json)
}

class CustomGoal implements Goal {
  constructor (readonly value: number) {}

  isInGoal (x: number, y: number, z: number): boolean {
    return x + y + z === this.value
  }

  heuristic (x: number, y: number, z: number): number {
    return Math.abs(x + y + z - this.value)
  }

  toString (): string {
    return `CustomGoal{value=${this.value}}`
  }

  toJSON (): GoalJSON {
    return { type: 'CustomGoal', value: this.value }
  }
}

function samplePoints(): Array<[number, number, number]> {
  const points: Array<[number, number, number]> = []
  const xs = [-7, -2, -1, 0, 1, 2, 3, 5, 10, 12, 15]
  const ys = [61, 63, 64, 65, 70, 119, 120, 121]
  const zs = [-12, -6, -5, -4, -1, 0, 1, 2, 5, 8]
  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        points.push([x, y, z])
      }
    }
  }
  points.push([65536, 64, 0], [0, 64, -65536], [46341, 64, 0], [46341, 64, 46340])
  return points
}

const POINTS = samplePoints()

function expectSameBehavior(original: Goal, restored: Goal): void {
  expect(restored).toBeInstanceOf(original.constructor)
  expect(restored.toJSON()).toEqual(original.toJSON())
  expect(restored.toString()).toBe(original.toString())
  expect(restored.heuristicAtGoal?.() ?? 0).toBe(original.heuristicAtGoal?.() ?? 0)
  for (const [x, y, z] of POINTS) {
    expect(restored.isInGoal(x, y, z), `isInGoal(${x},${y},${z})`).toBe(original.isInGoal(x, y, z))
    expect(restored.heuristic(x, y, z), `heuristic(${x},${y},${z})`).toBe(original.heuristic(x, y, z))
  }
}

describe('goal JSON round trip', () => {
  const goals: Array<[string, Goal]> = [
    ['GoalBlock', new GoalBlock(10, 64, -5)],
    ['GoalBlock', new GoalBlock(new BlockPos(10, 64, -5))],
    ['GoalTwoBlocks', new GoalTwoBlocks(10, 64, -5)],
    ['GoalTwoBlocks', new GoalTwoBlocks(new BlockPos(10, 64, -5))],
    ['GoalXZ', new GoalXZ(10, -5)],
    ['GoalXZ', new GoalXZ(new BlockPos(10, 64, -5))],
    ['GoalYLevel', new GoalYLevel(64)],
    ['GoalNear', new GoalNear(new BlockPos(10, 64, -5), 3)],
    ['GoalNear', new GoalNear(10, 64, -5, 0)],
    ['GoalAxis', new GoalAxis()],
    ['GoalGetToBlock', new GoalGetToBlock(new BlockPos(10, 64, -5))],
    ['GoalGetToBlock', new GoalGetToBlock(10, 64, -5)],
    ['GoalInverted', new GoalInverted(new GoalBlock(10, 64, -5))],
    ['GoalInverted', new GoalInverted(new GoalComposite(new GoalXZ(10, -5), new GoalYLevel(64)))],
    ['GoalRunAway', new GoalRunAway(2, new BlockPos(0, 64, 0))],
    ['GoalRunAway', new GoalRunAway(2, [new BlockPos(0, 64, 0), new BlockPos(5, 64, 5)])],
    ['GoalRunAway', new GoalRunAway(2.5, 70, new BlockPos(0, 64, 0), new BlockPos(5, 64, 5))],
    ['GoalRunAway', new GoalRunAway(2, null, [new BlockPos(0, 64, 0)])],
    ['GoalStrictDirection', new GoalStrictDirection(new BlockPos(10, 64, -5), Direction.NORTH)],
    ['GoalStrictDirection', new GoalStrictDirection(new BlockPos(10, 64, -5), Direction.SOUTH)],
    ['GoalStrictDirection', new GoalStrictDirection(new BlockPos(10, 64, -5), Direction.EAST)],
    ['GoalStrictDirection', new GoalStrictDirection(10, 64, -5, Direction.WEST)],
    [
      'GoalComposite',
      new GoalComposite(
        new GoalBlock(10, 64, -5),
        new GoalXZ(10, -5),
        new GoalNear(new BlockPos(12, 64, -5), 2),
        new GoalInverted(new GoalYLevel(64)),
        new GoalComposite(new GoalTwoBlocks(10, 64, -5), new GoalGetToBlock(10, 64, -5))
      )
    ],
    ['GoalComposite', new GoalComposite([new GoalBlock(10, 64, -5)])]
  ]

  for (const [type, goal] of goals) {
    it(`round trips ${type} (${goal.toString()})`, () => {
      expect(goal.toJSON().type).toBe(type)
      expectSameBehavior(goal, roundTrip(goal))
    })
  }

  it('registers and round trips a custom goal codec', () => {
    registerGoalCodec('CustomGoal', json => new CustomGoal(json.value as number))
    const original = new CustomGoal(42)
    const restored = roundTrip(original)
    expect(restored).toBeInstanceOf(CustomGoal)
    expect((restored as CustomGoal).value).toBe(42)
    expectSameBehavior(original, restored)
  })

  it('exposes the codec from Goal.ts with built-ins registered', () => {
    const restored = goalFromJSONFromGoalModule({ type: 'GoalBlock', x: 1, y: 2, z: 3 })
    expect(restored).toBeInstanceOf(GoalBlock)
    expect(restored.isInGoal(1, 2, 3)).toBe(true)
  })

  it('throws explicitly for an unregistered goal type', () => {
    expect(() => goalFromJSON({ type: 'GoalDoesNotExist' })).toThrow(/GoalDoesNotExist/)
  })

  it('rejects malformed goal JSON', () => {
    expect(() => goalFromJSON(null as unknown as GoalJSON)).toThrow()
    expect(() => goalFromJSON({} as GoalJSON)).toThrow()
    expect(() => goalFromJSON({ type: 'GoalBlock', x: 1, y: 2 })).toThrow()
  })
})
