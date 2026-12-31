// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/NetherPath.java

import { Vec3 } from 'vec3'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'

/**
 * @author Brady
 */
export class NetherPath implements Iterable<BetterBlockPos> {
  private static readonly EMPTY_PATH = new NetherPath([])

  private readonly backing: readonly BetterBlockPos[]

  constructor (backing: readonly BetterBlockPos[]) {
    this.backing = backing
  }

  get (index: number): BetterBlockPos {
    return this.backing[index]!
  }

  size (): number {
    return this.backing.length
  }

  isEmpty (): boolean {
    return this.backing.length === 0
  }

  /**
   * @return The last position in the path, or null if empty
   */
  getLast (): BetterBlockPos | null {
    return this.isEmpty() ? null : this.backing[this.backing.length - 1]!
  }

  getVec (index: number): Vec3 {
    const pos = this.get(index)
    return new Vec3(pos.x, pos.y, pos.z)
  }

  subList (fromIndex: number, toIndex: number): NetherPath {
    return new NetherPath(this.backing.slice(fromIndex, toIndex))
  }

  toArray (): BetterBlockPos[] {
    return [...this.backing]
  }

  [Symbol.iterator] (): Iterator<BetterBlockPos> {
    return this.backing[Symbol.iterator]()
  }

  static emptyPath (): NetherPath {
    return NetherPath.EMPTY_PATH
  }
}
