// Snapshot/serialize Baritone Settings for the path worker boundary.
// Only structured-clone-safe values cross the boundary; Color/Vec3i/Map get tagged plain forms.

import { Color, Vec3i, Settings } from '../api/Settings'
import type { Setting } from '../api/Settings'
import type { SettingsSnapshot } from './protocol'

export function snapshotSettings (settings: Settings): SettingsSnapshot {
  const snapshot: SettingsSnapshot = {}
  for (const setting of settings.allSettings) {
    if (setting.isJavaOnly()) {
      continue
    }
    const value: unknown = setting.value
    if (typeof value === 'function') {
      continue
    }
    snapshot[setting.getName()] = toPlain(value)
  }
  return snapshot
}

function toPlain (value: unknown): unknown {
  if (value instanceof Color) {
    return { __type: 'Color', r: value.r, g: value.g, b: value.b }
  }
  if (value instanceof Vec3i) {
    return { __type: 'Vec3i', x: value.x, y: value.y, z: value.z }
  }
  if (value instanceof Map) {
    return {
      __type: 'Map',
      entries: [...value.entries()].map(([k, v]) => [k, Array.isArray(v) ? [...v] : v])
    }
  }
  if (Array.isArray(value)) {
    return [...value]
  }
  return value
}

function fromPlain (raw: unknown): unknown {
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw) && '__type' in raw) {
    const tagged = raw as { __type: string; [k: string]: unknown }
    switch (tagged.__type) {
      case 'Color':
        return new Color(tagged.r as number, tagged.g as number, tagged.b as number)
      case 'Vec3i':
        return new Vec3i(tagged.x as number, tagged.y as number, tagged.z as number)
      case 'Map': {
        const map = new Map<string, string[]>()
        for (const [k, v] of tagged.entries as [string, string[]][]) {
          map.set(k, v)
        }
        return map
      }
    }
  }
  return raw as unknown
}

/**
 * Apply a snapshot produced by snapshotSettings onto a Settings instance
 * (used by the worker to rebuild the cost-relevant settings of the owning bot).
 */
export function applySettingsSnapshot (settings: Settings, snapshot: SettingsSnapshot): void {
  const byName = new Map<string, Setting<unknown>>()
  for (const setting of settings.allSettings) {
    byName.set(setting.getName(), setting)
  }
  for (const [name, raw] of Object.entries(snapshot)) {
    const setting = byName.get(name)
    if (setting === undefined) {
      continue
    }
    setting.value = fromPlain(raw)
  }
}
