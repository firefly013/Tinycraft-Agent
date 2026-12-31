import { describe, expect, it } from 'vitest'
import { Color, Settings, Vec3i } from '../../src/api/Settings'
import { applySettingsSnapshot, snapshotSettings } from '../../src/worker/settingsSnapshot'

describe('settings snapshot', () => {
  it('round-trips scalar, list, Color and Vec3i settings', () => {
    const source = new Settings()
    source.allowBreak.value = false
    source.allowParkour.value = true
    source.allowBreakAnyway.value = ['dirt', 'stone']
    source.colorCurrentPath.value = new Color(12, 34, 56)
    source.buildRepeat.value = new Vec3i(1, 2, 3)

    const snapshot = snapshotSettings(source)
    const copy = new Settings()
    applySettingsSnapshot(copy, snapshot)
    expect(copy.allowBreak.value).toBe(false)
    expect(copy.allowParkour.value).toBe(true)
    expect(copy.allowBreakAnyway.value).toEqual(['dirt', 'stone'])
    expect(copy.colorCurrentPath.value.toString()).toBe('12,34,56')
    expect(copy.buildRepeat.value.toString()).toBe('1,2,3')
  })

  it('skips javaOnly settings and leaves untouched settings at defaults', () => {
    const source = new Settings()
    source.logger.value = ((() => {}) as unknown) as any
    const snapshot = snapshotSettings(source)
    expect(Object.keys(snapshot)).not.toContain('logger')
    expect(Object.keys(snapshot).length).toBeGreaterThan(240)
    const copy = new Settings()
    applySettingsSnapshot(copy, snapshot)
    expect(copy.allowSprint.value).toBe(source.allowSprint.defaultValue)
  })
})
