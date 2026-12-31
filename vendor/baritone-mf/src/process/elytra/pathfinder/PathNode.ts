// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/pathfinder/PathNode.java
import { BlockPos } from '../../../api/utils/BlockPos'
import { NodePos } from './NodePos'

export class PathNode {
  static readonly COST_INF = 1000000.0

  readonly pos: NodePos
  readonly estimatedCostToGoal: number
  cost = PathNode.COST_INF
  combinedCost = 0
  previous: PathNode | null = null
  heapPosition = -1

  constructor (pos: NodePos, goal: BlockPos) {
    this.pos = pos
    this.estimatedCostToGoal = PathNode.heuristic(pos, goal)
  }

  isOpen (): boolean {
    return this.heapPosition !== -1
  }

  private static heuristic (pos: NodePos, goal: BlockPos): number {
    return Math.sqrt(pos.centerDistSqr(goal)) - (pos.size.width() * 4)
  }
}
