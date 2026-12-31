// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/calc/openset/BinaryHeapOpenSet.java

import type { PathNode } from '../PathNode'
import type { IOpenSet } from './IOpenSet'

/**
 * A binary heap implementation of an open set. This is the one used in AStarPathFinder.
 *
 * @author leijurv
 */
export class BinaryHeapOpenSet implements IOpenSet {
  /** The initial capacity of the heap (2^10) */
  private static readonly INITIAL_CAPACITY = 1024

  /** The array backing the heap (1-indexed; slot 0 unused) */
  private array: (PathNode | null)[]

  // keys[i] is always array[i].combinedCost
  private keys: number[]

  /** The size of the heap */
  private sizeValue: number

  constructor (size: number = BinaryHeapOpenSet.INITIAL_CAPACITY) {
    this.sizeValue = 0
    this.array = new Array(size).fill(null)
    this.keys = new Array(size).fill(0)
  }

  size (): number {
    return this.sizeValue
  }

  insert (value: PathNode): void {
    if (this.sizeValue >= this.array.length - 1) {
      const newLength = this.array.length << 1
      const newArray: (PathNode | null)[] = new Array(newLength).fill(null)
      const newKeys: number[] = new Array(newLength).fill(0)
      for (let i = 0; i < this.array.length; i++) {
        newArray[i] = this.array[i]!
        newKeys[i] = this.keys[i]!
      }
      this.array = newArray
      this.keys = newKeys
    }
    this.sizeValue++
    this.siftUp(this.sizeValue, value, value.combinedCost)
  }

  update (val: PathNode): void {
    // cost only ever goes down so it only ever goes up (the heap i mean)
    this.siftUp(val.heapPosition, val, val.combinedCost)
  }

  private siftUp (index: number, val: PathNode, cost: number): void {
    const array = this.array
    const keys = this.keys
    let parentInd = index >>> 1
    while (index > 1 && keys[parentInd]! > cost) {
      const parentNode = array[parentInd]!
      array[index] = parentNode
      keys[index] = keys[parentInd]!
      parentNode.heapPosition = index
      index = parentInd
      parentInd = index >>> 1
    }
    array[index] = val
    keys[index] = cost
    val.heapPosition = index
  }

  isEmpty (): boolean {
    return this.sizeValue === 0
  }

  removeLowest (): PathNode {
    if (this.sizeValue === 0) {
      throw new Error('Cannot remove from empty heap')
    }
    const array = this.array
    const keys = this.keys
    const result = array[1]!
    result.heapPosition = -1
    const val = array[this.sizeValue]!
    const cost = keys[this.sizeValue]!
    array[this.sizeValue] = null
    this.sizeValue--
    if (this.sizeValue === 0) {
      return result
    }
    let index = 1
    let child = 2
    while (child <= this.sizeValue) {
      let childCost = keys[child]!
      if (child < this.sizeValue && keys[child + 1]! < childCost) {
        child++
        childCost = keys[child]!
      }
      if (cost <= childCost) {
        break
      }
      const childNode = array[child]!
      array[index] = childNode
      keys[index] = childCost
      childNode.heapPosition = index
      index = child
      child = index << 1
    }
    array[index] = val
    keys[index] = cost
    val.heapPosition = index
    return result
  }
}
