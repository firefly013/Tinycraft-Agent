// Adapted from Baritone (LGPL-3.0): src/test/java/baritone/pathing/calc/openset/OpenSetsTest.java
import { describe, expect, it } from 'vitest'
import { BinaryHeapOpenSet } from '../../../../src/process/elytra/pathfinder/BinaryHeapOpenSet'
import { BlockPos } from '../../../../src/api/utils/BlockPos'
import { NodePos } from '../../../../src/process/elytra/pathfinder/NodePos'
import { PathNode } from '../../../../src/process/elytra/pathfinder/PathNode'
import { Size } from '../../../../src/process/elytra/pathfinder/Size'

function makeNode (i: number, cost: number): PathNode {
  const node = new PathNode(new NodePos(Size.X2, i * 2, 0, 0), new BlockPos(0, 0, 0))
  node.combinedCost = cost
  return node
}

function checkHeap (size: number): void {
  const openSet = new BinaryHeapOpenSet()
  expect(openSet.isEmpty()).toBe(true)
  expect(openSet.getSize()).toBe(0)

  let state = (size * 2654435761) >>> 0
  const random = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
  const toInsert: PathNode[] = []
  for (let i = 0; i < size; i++) {
    toInsert.push(makeNode(i, random()))
  }
  for (const node of toInsert) openSet.insert(node)
  expect(openSet.isEmpty()).toBe(false)
  expect(openSet.getSize()).toBe(size)

  const expected = toInsert.map(node => node.combinedCost).sort((a, b) => a - b)

  // Remove a quarter, then decrease the key of half the remaining nodes, then remove the rest.
  const firstQuarter = Math.floor(size / 4)
  const removed = new Set<PathNode>()
  for (let j = 0; j < firstQuarter; j++) {
    const node = openSet.removeLowest()
    removed.add(node)
    expect(node.combinedCost).toBe(expected[j])
    expect(node.isOpen()).toBe(false)
  }
  let updated = 0
  for (let i = 0; updated < Math.floor(size / 2) && i < size; i++) {
    const node = toInsert[i]!
    if (removed.has(node)) continue
    node.combinedCost *= random()
    openSet.update(node)
    updated++
  }
  const remaining: number[] = []
  for (const node of toInsert) {
    if (!removed.has(node)) remaining.push(node.combinedCost)
  }
  remaining.sort((a, b) => a - b)
  for (let j = firstQuarter; j < size; j++) {
    const node = openSet.removeLowest()
    expect(node.combinedCost).toBe(remaining[j - firstQuarter])
    expect(node.isOpen()).toBe(false)
  }
  expect(openSet.isEmpty()).toBe(true)
  expect(openSet.getSize()).toBe(0)
  expect(() => openSet.removeLowest()).toThrow()
}

describe('BinaryHeapOpenSet', () => {
  it('keeps the heap order for sizes 1 to 19, 100 to 1000, 5000 and 10000', () => {
    for (let size = 1; size < 20; size++) checkHeap(size)
    for (let size = 100; size <= 1000; size += 100) checkHeap(size)
    checkHeap(5000)
    checkHeap(10000)
  })

  it('decreases keys in the middle of the heap and finds the new lowest', () => {
    const openSet = new BinaryHeapOpenSet()
    const nodes = Array.from({ length: 50 }, (_, i) => makeNode(i, 100 + i))
    for (const node of nodes) openSet.insert(node)
    const target = nodes[37]!
    target.combinedCost = 0.5
    openSet.update(target)
    expect(openSet.removeLowest()).toBe(target)
    const out: number[] = []
    while (!openSet.isEmpty()) out.push(openSet.removeLowest().combinedCost)
    for (let i = 1; i < out.length; i++) expect(out[i]! >= out[i - 1]!).toBe(true)
  })
})
