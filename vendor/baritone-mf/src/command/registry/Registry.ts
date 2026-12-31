// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/registry/Registry.java

/**
 * Registry class allowing registration and unregistration of entries. Newly registered entries are
 * encountered first during iteration (so they can override older ones); `descendingStream` returns
 * entries in registration order.
 */
export class Registry<V> {
  private readonly list: V[] = []
  private readonly registeredSet = new Set<V>()

  /** The entries currently in this registry, newest first (live, read-only view). */
  get entries (): readonly V[] {
    return this.list
  }

  registered (entry: V): boolean {
    return this.registeredSet.has(entry)
  }

  register (entry: V): boolean {
    if (!this.registered(entry)) {
      this.list.unshift(entry)
      this.registeredSet.add(entry)
      return true
    }
    return false
  }

  unregister (entry: V): void {
    if (!this.registered(entry)) {
      return
    }
    const index = this.list.indexOf(entry)
    if (index !== -1) {
      this.list.splice(index, 1)
    }
    this.registeredSet.delete(entry)
  }

  [Symbol.iterator] (): Iterator<V> {
    return this.list[Symbol.iterator]()
  }

  /** Newest entries first (iteration order). */
  stream (): V[] {
    return [...this.list]
  }

  /** Oldest entries first (registration order). */
  descendingStream (): V[] {
    return [...this.list].reverse()
  }
}
