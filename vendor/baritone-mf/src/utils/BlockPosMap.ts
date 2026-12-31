// Value-keyed map for BlockPos instances, matching java.util.HashMap<BlockPos, V> semantics
// (BlockPos#equals/hashCode) where JS Map keys would otherwise compare by identity.

import type { BlockPos } from '../api/utils/BlockPos'

function keyOf (pos: BlockPos): string {
  return `${pos.x},${pos.y},${pos.z}`
}

export class BlockPosMap<V> {
  private readonly map = new Map<string, [BlockPos, V]>()

  get size (): number {
    return this.map.size
  }

  get (key: BlockPos): V | undefined {
    return this.map.get(keyOf(key))?.[1]
  }

  set (key: BlockPos, value: V): this {
    this.map.set(keyOf(key), [key, value])
    return this
  }

  has (key: BlockPos): boolean {
    return this.map.has(keyOf(key))
  }

  delete (key: BlockPos): boolean {
    return this.map.delete(keyOf(key))
  }

  clear (): void {
    this.map.clear()
  }

  keys (): IterableIterator<BlockPos> {
    return Array.from(this.map.values(), entry => entry[0]).values()
  }

  values (): IterableIterator<V> {
    return Array.from(this.map.values(), entry => entry[1]).values()
  }

  entries (): IterableIterator<[BlockPos, V]> {
    return this.map.values()
  }

  forEach (callback: (value: V, key: BlockPos, map: this) => void): void {
    for (const [key, value] of this.map.values()) {
      callback(value, key, this)
    }
  }

  [Symbol.iterator] (): IterableIterator<[BlockPos, V]> {
    return this.entries()
  }
}
