// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/UnpackedSegment.java

import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import type { PathSegment } from './pathfinder/PathSegment'

function* concat (
  first: Iterable<BetterBlockPos>,
  second: Iterable<BetterBlockPos>
): Generator<BetterBlockPos> {
  for (const pos of first) {
    yield pos
  }
  for (const pos of second) {
    yield pos
  }
}

function posKey (pos: BetterBlockPos): string {
  return `${pos.x},${pos.y},${pos.z}`
}

/**
 * @author Brady
 */
export class UnpackedSegment {
  private readonly path: Iterable<BetterBlockPos>
  private readonly finished: boolean

  constructor (path: Iterable<BetterBlockPos>, finished: boolean) {
    this.path = path
    this.finished = finished
  }

  append (other: Iterable<BetterBlockPos>, otherFinished: boolean): UnpackedSegment {
    // The new segment is only finished if the one getting added on is
    return new UnpackedSegment(concat(this.path, other), otherFinished)
  }

  prepend (other: Iterable<BetterBlockPos>): UnpackedSegment {
    return new UnpackedSegment(concat(other, this.path), this.finished)
  }

  collect (): BetterBlockPos[] {
    const path = [...this.path]

    // Remove backtracks: coming back to a spot we've been means everything since then was a loop, cut it out
    // this used to remove from the list in place but leave the removed spots in the map with their old index,
    // so A B C B D C came out as A B D. the stale C -> 2 ate the real end of the path. also O(n^2) from remove(i)
    const out: BetterBlockPos[] = []
    const index = new Map<string, number>()
    for (const pos of path) {
      const key = posKey(pos)
      const j = index.get(key)
      if (j === undefined) {
        index.set(key, out.length)
        out.push(pos)
        continue
      }
      while (out.length > j + 1) {
        const removed = out.pop()!
        index.delete(posKey(removed))
      }
    }
    return out
  }

  isFinished (): boolean {
    return this.finished
  }

  static from (segment: PathSegment): UnpackedSegment {
    return new UnpackedSegment(
      segment.blocks.map(pos => new BetterBlockPos(pos)),
      segment.finished
    )
  }
}
