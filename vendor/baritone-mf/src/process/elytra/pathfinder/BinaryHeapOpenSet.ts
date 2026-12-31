// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/pathfinder/BinaryHeapOpenSet.java
import { PathNode } from './PathNode'

/** Baritone's binary heap, as the native library also has it. */
export class BinaryHeapOpenSet {
  private static readonly INITIAL_CAPACITY = 1024

  private array: (PathNode | null)[] = new Array<PathNode | null>(BinaryHeapOpenSet.INITIAL_CAPACITY).fill(null)
  private size = 0

  getSize (): number {
    return this.size
  }

  isEmpty (): boolean {
    return this.size === 0
  }

  insert (value: PathNode): void {
    if (this.size >= this.array.length - 1) {
      const old = this.array
      this.array = new Array<PathNode | null>(old.length << 1).fill(null)
      for (let i = 0; i < old.length; i++) {
        this.array[i] = old[i] ?? null
      }
    }
    this.size++
    value.heapPosition = this.size
    this.array[this.size] = value
    this.update(value)
  }

  update (val: PathNode): void {
    let index = val.heapPosition
    const cost = val.combinedCost
    while (index > 1) {
      const parentIndex = index >>> 1
      const parentNode = this.array[parentIndex]!
      if (parentNode.combinedCost <= cost) {
        break
      }
      this.array[index] = parentNode
      this.array[parentIndex] = val
      val.heapPosition = parentIndex
      parentNode.heapPosition = index
      index = parentIndex
    }
  }

  removeLowest (): PathNode {
    if (this.size === 0) {
      throw new Error('empty')
    }
    const result = this.array[1]!
    const val = this.array[this.size]!
    this.array[1] = val
    val.heapPosition = 1
    this.array[this.size] = null
    this.size--
    result.heapPosition = -1
    if (this.size < 2) {
      return result
    }
    let index = 1
    let smallerChild = 2
    const cost = val.combinedCost
    do {
      let smallerChildNode = this.array[smallerChild]!
      let smallerChildCost = smallerChildNode.combinedCost
      if (smallerChild < this.size) {
        const rightChildNode = this.array[smallerChild + 1]!
        const rightChildCost = rightChildNode.combinedCost
        if (smallerChildCost > rightChildCost) {
          smallerChild++
          smallerChildCost = rightChildCost
          smallerChildNode = rightChildNode
        }
      }
      if (cost <= smallerChildCost) {
        break
      }
      this.array[index] = smallerChildNode
      this.array[smallerChild] = val
      val.heapPosition = smallerChild
      smallerChildNode.heapPosition = index
      index = smallerChild
    } while ((smallerChild <<= 1) <= this.size)
    return result
  }
}
