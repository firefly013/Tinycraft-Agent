// Ported from Baritone (LGPL-3.0): src/test/java/baritone/pathing/calc/openset/OpenSetsTest.java

import { describe, expect, it } from 'vitest'
import { PathNode } from '../../../src/pathing/calc/PathNode'
import { BinaryHeapOpenSet } from '../../../src/pathing/calc/openset/BinaryHeapOpenSet'
import { LinkedListOpenSet } from '../../../src/pathing/calc/openset/LinkedListOpenSet'
import type { IOpenSet } from '../../../src/pathing/calc/openset/IOpenSet'
import type { Goal } from '../../../src/api/pathing/goals/Goal'

const STUB_GOAL = {
  isInGoal: () => false,
  heuristic: () => 0,
  toString: () => 'stub',
  toJSON: () => ({ type: 'stub' })
} as unknown as Goal

function removeAndTest (amount: number, sets: IOpenSet[], mustContain: Set<PathNode> | null): void {
  const results: number[][] = sets.map(() => new Array<number>(amount))
  for (let i = 0; i < sets.length; i++) {
    for (let j = 0; j < amount; j++) {
      const pn = sets[i]!.removeLowest()!
      if (mustContain !== null && !mustContain.has(pn)) {
        throw new Error(`removed node not in the lowest quarter`)
      }
      results[i]![j] = pn.combinedCost
    }
  }
  for (let j = 0; j < amount; j++) {
    for (let i = 1; i < sets.length; i++) {
      expect(results[i]![j]).toBe(results[0]![j])
    }
  }
  for (let i = 0; i < amount - 1; i++) {
    expect(results[0]![i]!).toBeLessThan(results[0]![i + 1]!)
  }
}

function testSize (size: number): void {
  // Include LinkedListOpenSet even though it's not performant because I absolutely trust that it behaves properly
  // I'm really testing the heap implementations against it as the ground truth
  const sets: IOpenSet[] = [new BinaryHeapOpenSet(), new LinkedListOpenSet()]
  for (const set of sets) {
    expect(set.isEmpty()).toBe(true)
  }

  // generate the pathnodes that we'll be testing the sets on
  // (can't use an existing goal because they use Baritone.settings())
  const toInsert: PathNode[] = new Array<PathNode>(size)
  for (let i = 0; i < size; i++) {
    const pn = new PathNode(0, 0, 0, STUB_GOAL)
    pn.combinedCost = Math.random()
    toInsert[i] = pn
  }

  // create a list of what the first removals should be
  const copy = [...toInsert].sort((a, b) => a.combinedCost - b.combinedCost)
  const lowestQuarter = new Set<PathNode>(copy.slice(0, Math.floor(size / 4)))

  for (const set of sets) {
    expect(set.isEmpty()).toBe(true)
  }

  for (const set of sets) {
    for (let i = 0; i < size; i++) {
      set.insert(toInsert[i]!)
    }
  }

  for (const set of sets) {
    expect(set.isEmpty()).toBe(false)
  }

  // remove a quarter of the nodes and verify that they are indeed the size/4 lowest ones
  removeAndTest(Math.floor(size / 4), sets, lowestQuarter)

  for (const set of sets) {
    expect(set.isEmpty()).toBe(false)
  }

  let cnt = 0
  for (let i = 0; cnt < Math.floor(size / 2) && i < size; i++) {
    if (lowestQuarter.has(toInsert[i]!)) { // these were already removed and can't be updated to test
      continue
    }
    toInsert[i]!.combinedCost *= Math.random()
    // multiplying it by a random number between 0 and 1 is guaranteed to decrease it
    for (const set of sets) {
      // it's difficult to benchmark these individually because if you modify all at once then update then
      // it breaks the internal consistency of the heaps.
      // you have to call update every time you modify a node.
      set.update(toInsert[i]!)
    }
    cnt++
  }

  for (const set of sets) {
    expect(set.isEmpty()).toBe(false)
  }

  // remove the remaining 3/4
  removeAndTest(size - Math.floor(size / 4), sets, null)

  for (const set of sets) {
    expect(set.isEmpty()).toBe(true)
  }
}

const SIZES: number[] = []
for (let size = 1; size < 20; size++) SIZES.push(size)
for (let size = 100; size <= 1000; size += 100) SIZES.push(size)
SIZES.push(5000, 10000)

describe('open sets', () => {
  for (const size of SIZES) {
    it(`keeps the heap order for size ${size}`, () => {
      testSize(size)
    })
  }
})
