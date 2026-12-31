// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/calc/PathNode.java

import { maybeCensor } from '../../api/pathing/goals/goalSupport'
import type { Goal } from '../../api/pathing/goals/Goal'

/**
 * A node in the path, containing the cost and steps to get to it.
 *
 * @author leijurv
 */
export class PathNode {
  /** The position of this node */
  readonly x: number
  readonly y: number
  readonly z: number

  /** Cached, should always be equal to goal.heuristic(pos) */
  readonly estimatedCostToGoal: number

  /** Total cost of getting from start to here. Mutable and changed by PathFinder */
  cost: number

  /** Should always be equal to estimatedCosttoGoal + cost. Mutable and changed by PathFinder */
  combinedCost: number

  /** In the graph search, what previous node contributed to the cost */
  previous: PathNode | null

  /** Where is this node in the array flattenization of the binary heap? Needed for decrease-key operations. */
  heapPosition: number

  /**
   * The favoring multiplier for edges INTO this node (favoring is keyed on destination only),
   * looked up once when the node is first reached instead of once per incoming edge. 0 means
   * not looked up yet.
   */
  favor: number

  constructor (x: number, y: number, z: number, goal: Goal) {
    this.previous = null
    // +Infinity (not COST_INF) so valid routes whose accumulated cost exceeds the per-movement
    // COST_INF sentinel (e.g. crossing many high-waterPathCost cells) can still relax nodes.
    this.cost = Number.POSITIVE_INFINITY
    this.estimatedCostToGoal = goal.heuristic(x, y, z)
    if (Number.isNaN(this.estimatedCostToGoal)) {
      throw new Error(
        `${String(goal)} calculated implausible heuristic NaN at ${maybeCensor(x)} ${maybeCensor(y)} ${maybeCensor(z)}`
      )
    }
    this.combinedCost = 0
    this.heapPosition = -1
    this.favor = 0
    this.x = x
    this.y = y
    this.z = z
  }

  isOpen (): boolean {
    return this.heapPosition !== -1
  }

  equals (other: PathNode): boolean {
    return this.x === other.x && this.y === other.y && this.z === other.z
  }
}
