// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/calc/openset/LinkedListOpenSet.java

import type { PathNode } from '../PathNode'
import type { IOpenSet } from './IOpenSet'

class ListNode {
  nextOpen: ListNode | null = null
  val: PathNode | null = null
}

/**
 * A linked list implementation of an open set. This is the original implementation from MineBot.
 * It has incredibly fast insert performance, at the cost of O(n) removeLowest.
 *
 * @author leijurv
 */
export class LinkedListOpenSet implements IOpenSet {
  private first: ListNode | null = null

  isEmpty (): boolean {
    return this.first === null
  }

  insert (pathNode: PathNode): void {
    const node = new ListNode()
    node.val = pathNode
    node.nextOpen = this.first
    this.first = node
  }

  update (_node: PathNode): void {}

  removeLowest (): PathNode | null {
    if (this.first === null) {
      return null
    }
    let current = this.first.nextOpen
    if (current === null) {
      const n = this.first
      this.first = null
      return n.val
    }
    let previous = this.first
    let bestValue = this.first.val!.combinedCost
    let bestNode = this.first
    let beforeBest: ListNode | null = null
    while (current !== null) {
      const comp = current.val!.combinedCost
      if (comp < bestValue) {
        bestValue = comp
        bestNode = current
        beforeBest = previous
      }
      previous = current
      current = current.nextOpen
    }
    if (beforeBest === null) {
      this.first = this.first.nextOpen
      bestNode.nextOpen = null
      return bestNode.val
    }
    beforeBest.nextOpen = bestNode.nextOpen
    bestNode.nextOpen = null
    return bestNode.val
  }
}
