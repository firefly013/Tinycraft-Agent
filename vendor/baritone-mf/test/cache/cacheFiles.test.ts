// Ported from Baritone (LGPL-3.0): src/test/java/baritone/cache/CacheFilesTest.java
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { Waypoint } from '../../src/api/cache/Waypoint'
import { WaypointTag } from '../../src/api/cache/IWaypoint'
import { CacheFiles } from '../../src/cache/CacheFiles'
import { WaypointCollection } from '../../src/cache/WaypointCollection'

const tmpDirs: string[] = []

function tempDir (): string {
  const dir = mkdtempSync(join(tmpdir(), 'baritone-files-'))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true })
  }
})

describe('CacheFiles', () => {
  it('moveIntoPlace replaces an existing file', () => {
    const dir = tempDir()
    const target = join(dir, 'r.0.0.bcr')
    const temp = join(dir, 'r.0.0.bcr.tmp')
    writeFileSync(target, 'old')
    writeFileSync(temp, 'new')

    CacheFiles.moveIntoPlace(temp, target)

    expect(readFileSync(target, 'utf8')).toBe('new')
    expect(existsSync(temp)).toBe(false)
  })

  it('moveIntoPlace creates a missing file', () => {
    const dir = tempDir()
    const target = join(dir, 'home.mp4')
    const temp = join(dir, 'home.mp4.tmp')
    writeFileSync(temp, 'new')

    CacheFiles.moveIntoPlace(temp, target)

    expect(readFileSync(target, 'utf8')).toBe('new')
    expect(existsSync(temp)).toBe(false)
  })

  it('waypoints survive save and load', () => {
    const dir = tempDir()
    const waypointsDir = join(dir, 'waypoints')
    const home = new Waypoint('base', WaypointTag.HOME, new BetterBlockPos(1, 64, -2), 1234)

    new WaypointCollection(waypointsDir).addWaypoint(home)
    const loaded = new WaypointCollection(waypointsDir).getByTag(WaypointTag.HOME)

    expect(loaded.size).toBe(1)
    const waypoint = loaded.values().next().value!
    expect(waypoint.getName()).toBe('base')
    expect(waypoint.getLocation().equals(new BetterBlockPos(1, 64, -2))).toBe(true)
    expect(waypoint.getCreationTimestamp()).toBe(1234)
    expect(readdirSync(waypointsDir).some(name => name.endsWith('.tmp'))).toBe(false)
  })
})
