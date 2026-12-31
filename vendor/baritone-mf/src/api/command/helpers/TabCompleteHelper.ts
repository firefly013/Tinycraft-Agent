// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/helpers/TabCompleteHelper.java

import type { Settings } from '../../Settings'
import { SettingsUtil } from '../../utils/SettingsUtil'
import { ResourceLocation } from '../../../utils/ResourceLocation'
import type { ICommandManager } from '../ICommandManager'

/** Mirrors java.lang.String.CASE_INSENSITIVE_ORDER. */
export function caseInsensitiveCompare (a: string, b: string): number {
  const length = Math.min(a.length, b.length)
  for (let i = 0; i < length; i++) {
    const ca = a.charAt(i)
    const cb = b.charAt(i)
    if (ca !== cb) {
      const ua = ca.toUpperCase()
      const ub = cb.toUpperCase()
      if (ua !== ub) {
        const la = ua.toLowerCase()
        const lb = ub.toLowerCase()
        if (la !== lb) {
          return la < lb ? -1 : 1
        }
        return ua < ub ? -1 : 1
      }
    }
  }
  return a.length - b.length
}

/**
 * Single-use helper for tab completion: append/prepend sources, sort, filter by prefix.
 */
export class TabCompleteHelper {
  private values: string[]

  constructor (base?: readonly string[]) {
    this.values = base === undefined ? [] : [...base]
  }

  append (...source: string[]): this
  append (source: Iterable<string>): this
  append (...sources: Array<string | Iterable<string>>): this {
    this.values.push(...flatten(sources))
    return this
  }

  prepend (...source: string[]): this
  prepend (source: Iterable<string>): this
  prepend (...sources: Array<string | Iterable<string>>): this {
    this.values = [...flatten(sources), ...this.values]
    return this
  }

  map (transform: (value: string) => string): this {
    this.values = this.values.map(transform)
    return this
  }

  filter (predicate: (value: string) => boolean): this {
    this.values = this.values.filter(predicate)
    return this
  }

  sort (comparator: (a: string, b: string) => number): this {
    this.values.sort(comparator)
    return this
  }

  sortAlphabetically (): this {
    return this.sort(caseInsensitiveCompare)
  }

  filterPrefix (prefix: string): this {
    const lower = prefix.toLowerCase()
    return this.filter(x => x.toLowerCase().startsWith(lower))
  }

  /**
   * Assumes every element is a fully qualified ResourceLocation. Unqualified prefixes match either
   * the namespace or the path; explicit namespaces restrict results to that namespace.
   */
  filterPrefixNamespaced (prefix: string): this {
    const parsed = ResourceLocation.tryParse(prefix)
    if (parsed === null) {
      this.values = []
      return this
    }
    if (prefix.includes(':')) {
      return this.filterPrefix(parsed.toString())
    }
    const search = prefix.toLowerCase()
    return this.filter(id => {
      const candidate = id.toLowerCase()
      const separator = candidate.indexOf(':')
      return candidate.startsWith(search) ||
        (separator >= 0 && candidate.substring(separator + 1).startsWith(search))
    })
  }

  build (): string[] {
    return [...this.values]
  }

  stream (): string[] {
    return [...this.values]
  }

  addCommands (manager: ICommandManager): this {
    const seen = new Set<string>()
    const names: string[] = []
    for (const command of manager.getRegistry().descendingStream()) {
      for (const name of command.getNames()) {
        if (!seen.has(name)) {
          seen.add(name)
          names.push(name)
        }
      }
    }
    return this.append(names)
  }

  addSettings (settings: Settings): this {
    return this.append(
      settings.allSettings
        .filter(setting => !setting.isJavaOnly())
        .map(setting => setting.getName())
        .sort(caseInsensitiveCompare)
    )
  }

  addModifiedSettings (settings: Settings): this {
    return this.append(
      SettingsUtil.modifiedSettings(settings)
        .map(setting => setting.getName())
        .sort(caseInsensitiveCompare)
    )
  }

  addToggleableSettings (settings: Settings): this {
    return this.append(
      settings.getAllValuesByType<boolean>('Boolean')
        .map(setting => setting.getName())
        .sort(caseInsensitiveCompare)
    )
  }
}

function flatten (sources: Array<string | Iterable<string>>): string[] {
  const values: string[] = []
  for (const source of sources) {
    if (typeof source === 'string') {
      values.push(source)
    } else {
      values.push(...source)
    }
  }
  return values
}
