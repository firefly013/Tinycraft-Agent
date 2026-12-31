// Named, serializable form of the anonymous GoalRunAway subclasses used by MineProcess and
// GetToBlockProcess upstream (isInGoal always false, no-arg heuristic / heuristicAtGoal is
// -infinity). Kept as a named goal class so the worker goal codec can round-trip it.

import { BlockPos } from '../../utils/BlockPos'
import type { GoalJSON } from './Goal'
import { GoalRunAway } from './GoalRunAway'
import { jsonBlockPositions, jsonNullableNumber, jsonNumber, registerGoalCodec } from './goalSupport'

type GoalRunAwayArg = BlockPos | BlockPos[] | number | null

function flattenPositions(args: GoalRunAwayArg[]): BlockPos[] {
  const positions: BlockPos[] = []
  for (const arg of args) {
    if (Array.isArray(arg)) {
      positions.push(...arg)
    } else if (arg instanceof BlockPos) {
      positions.push(arg)
    }
  }
  return positions
}

export class GoalRunAwayNoGoal extends GoalRunAway {
  constructor (distance: number, ...from: BlockPos[])
  constructor (distance: number, maintainY: number | null, ...from: BlockPos[])
  constructor (distance: number, from: BlockPos[])
  constructor (distance: number, maintainY: number | null, from: BlockPos[])
  constructor (distance: number, ...args: GoalRunAwayArg[]) {
    const first = args[0]
    if (typeof first === 'number' || first === null) {
      super(distance, first, ...flattenPositions(args.slice(1)))
    } else {
      super(distance, ...flattenPositions(args))
    }
  }

  override isInGoal (_x: number | BlockPos, _y?: number, _z?: number): boolean {
    return false
  }

  override heuristicAtGoal (): number {
    return Number.NEGATIVE_INFINITY
  }

  override toJSON (): GoalJSON {
    return { ...super.toJSON(), type: 'GoalRunAwayNoGoal' }
  }
}

registerGoalCodec('GoalRunAwayNoGoal', json => {
  return new GoalRunAwayNoGoal(
    jsonNumber(json, 'distance'),
    jsonNullableNumber(json, 'maintainY'),
    jsonBlockPositions(json, 'from')
  )
})
