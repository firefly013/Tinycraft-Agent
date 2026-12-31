// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/calc/IPath.java

import type { IMovement } from '../movement/IMovement'
import type { BetterBlockPos } from '../../utils/BetterBlockPos'
import type { Goal } from '../goals/Goal'

/**
 * An abstract path. TS abstract class so the upstream default methods exist with
 * the same names; upstream Optional<IPath> becomes IPath | null.
 */
export abstract class IPath {
  abstract movements(): IMovement[]

  abstract positions(): BetterBlockPos[]

  postProcess (): IPath {
    throw new Error('UnsupportedOperationException')
  }

  length (): number {
    return this.positions().length
  }

  abstract getGoal(): Goal

  abstract getNumNodesConsidered(): number

  getSrc (): BetterBlockPos {
    return this.positions()[0]!
  }

  getDest (): BetterBlockPos {
    const pos = this.positions()
    return pos[pos.length - 1]!
  }

  ticksRemainingFrom (pathPosition: number): number {
    let sum = 0
    // this is fast because we aren't requesting recalculation, it's just cached
    const movements = this.movements()
    for (let i = pathPosition; i < movements.length; i++) {
      sum += movements[i]!.getCost()
    }
    return sum
  }

  cutoffAtLoadedChunks (_bsi: unknown): IPath {
    throw new Error('UnsupportedOperationException')
  }

  staticCutoff (_destination: Goal): IPath {
    throw new Error('UnsupportedOperationException')
  }

  sanityCheck (): void {
    const path = this.positions()
    const movements = this.movements()
    if (!this.getSrc().equals(path[0]!)) {
      throw new Error('Start node does not equal first path element')
    }
    if (!this.getDest().equals(path[path.length - 1]!)) {
      throw new Error('End node does not equal last path element')
    }
    if (path.length !== movements.length + 1) {
      throw new Error('Size of path array is unexpected')
    }
    const seenSoFar = new Set<string>()
    for (let i = 0; i < path.length - 1; i++) {
      const src = path[i]!
      const dest = path[i + 1]!
      const movement = movements[i]!
      if (!src.equals(movement.getSrc())) {
        throw new Error('Path source is not equal to the movement source')
      }
      if (!dest.equals(movement.getDest())) {
        throw new Error('Path destination is not equal to the movement destination')
      }
      const key = `${src.x},${src.y},${src.z}`
      if (seenSoFar.has(key)) {
        throw new Error('Path doubles back on itself, making a loop')
      }
      seenSoFar.add(key)
    }
  }
}
