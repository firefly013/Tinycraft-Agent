// Ported from Baritone (LGPL-3.0): src/test/java/baritone/api/cache/WaypointTest.java
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { Waypoint } from '../../src/api/cache/Waypoint'
import { WaypointTag } from '../../src/api/cache/IWaypoint'
import { WaypointCollection } from '../../src/cache/WaypointCollection'

const POS = new BetterBlockPos(1, 64, -2)
const tmpDirs: string[] = []

function tempDir (): string {
  const dir = mkdtempSync(join(tmpdir(), 'baritone-waypoints-'))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Waypoint', () => {
  it('hashCode is consistent with equals', () => {
    const first = new Waypoint('base', WaypointTag.HOME, POS, 1234)
    const later = new Waypoint('base', WaypointTag.HOME, POS, 5678)

    expect(first.equals(later)).toBe(true)
    expect(later.equals(first)).toBe(true)
    expect(first.hashCode()).toBe(later.hashCode())
  })

  it('keeps one waypoint per name, tag and location', () => {
    const dir = tempDir()
    const collection = new WaypointCollection(dir)
    collection.addWaypoint(new Waypoint('base', WaypointTag.HOME, POS, 1234))
    collection.addWaypoint(new Waypoint('base', WaypointTag.HOME, POS, 5678))

    expect(collection.getByTag(WaypointTag.HOME).size).toBe(1)
    expect(collection.getAllWaypoints().size).toBe(1)
    const [only] = collection.getByTag(WaypointTag.HOME)
    expect(only!.getCreationTimestamp()).toBe(1234)
  })
})

describe('WaypointCollection', () => {
  it('keeps tags in separate files with the upstream binary format', () => {
    const dir = tempDir()
    const collection = new WaypointCollection(dir)
    collection.addWaypoint(new Waypoint('base', WaypointTag.HOME, POS, 1234))
    collection.addWaypoint(new Waypoint('grave', WaypointTag.DEATH, new BetterBlockPos(-5, 12, 7), 5678))

    expect(readdirSync(dir).sort()).toEqual(['death.mp4', 'home.mp4'])
    expect(readdirSync(dir).some(name => name.endsWith('.tmp'))).toBe(false)

    const bytes = readFileSync(join(dir, 'home.mp4'))
    expect(bytes.length).toBe(8 + 8 + 2 + 4 + 8 + 4 * 3)
    expect(bytes.readBigInt64BE(0)).toBe(121977993584n)
    expect(bytes.readBigInt64BE(8)).toBe(1n)
    expect(bytes.readUInt16BE(16)).toBe(4)
    expect(bytes.toString('utf8', 18, 22)).toBe('base')
    expect(bytes.readBigInt64BE(22)).toBe(1234n)
    expect(bytes.readInt32BE(30)).toBe(1)
    expect(bytes.readInt32BE(34)).toBe(64)
    expect(bytes.readInt32BE(38)).toBe(-2)
  })

  it('reloads waypoints from disk and groups them by tag', () => {
    const dir = tempDir()
    const first = new WaypointCollection(dir)
    first.addWaypoint(new Waypoint('base', WaypointTag.HOME, POS, 1234))
    first.addWaypoint(new Waypoint('bed', WaypointTag.BED, new BetterBlockPos(10, 70, 20), 1000))
    first.addWaypoint(new Waypoint('old', WaypointTag.HOME, new BetterBlockPos(3, 4, 5), 10))
    first.addWaypoint(new Waypoint('new', WaypointTag.HOME, new BetterBlockPos(6, 7, 8), 99))

    const second = new WaypointCollection(dir)
    expect(second.getByTag(WaypointTag.HOME).size).toBe(3)
    expect(second.getByTag(WaypointTag.BED).size).toBe(1)
    expect(second.getByTag(WaypointTag.DEATH).size).toBe(0)
    expect(second.getAllWaypoints().size).toBe(4)
    expect(second.getMostRecentByTag(WaypointTag.HOME)!.getName()).toBe('base')
    expect(second.getMostRecentByTag(WaypointTag.BED)!.getName()).toBe('bed')
    expect(second.getMostRecentByTag(WaypointTag.DEATH)).toBeNull()
  })

  it('removes waypoints and saves the change', () => {
    const dir = tempDir()
    const collection = new WaypointCollection(dir)
    const base = new Waypoint('base', WaypointTag.HOME, POS, 1234)
    collection.addWaypoint(base)
    collection.addWaypoint(new Waypoint('other', WaypointTag.HOME, new BetterBlockPos(9, 9, 9), 1))

    collection.removeWaypoint(base)
    collection.removeWaypoint(base) // no-op
    const reloaded = new WaypointCollection(dir)
    expect(reloaded.getByTag(WaypointTag.HOME).size).toBe(1)
    expect(reloaded.getByTag(WaypointTag.HOME).values().next().value!.getName()).toBe('other')
  })

  it('round-trips non-ASCII names through Java modified UTF-8', () => {
    const dir = tempDir()
    const name = 'bäse 🏠 家'
    new WaypointCollection(dir).addWaypoint(
      new Waypoint(name, WaypointTag.USER, new BetterBlockPos(12, -60, 34), 42)
    )
    const loaded = new WaypointCollection(dir).getByTag(WaypointTag.USER)
    expect(loaded.size).toBe(1)
    expect(loaded.values().next().value!.getName()).toBe(name)
  })

  it('ignores a waypoint file with a bad magic value', () => {
    const dir = tempDir()
    const bad = Buffer.alloc(16)
    bad.writeBigInt64BE(123n, 0)
    bad.writeBigInt64BE(0n, 8)
    writeFileSync(join(dir, 'home.mp4'), bad)

    const collection = new WaypointCollection(dir)
    expect(collection.getByTag(WaypointTag.HOME).size).toBe(0)
  })
})
