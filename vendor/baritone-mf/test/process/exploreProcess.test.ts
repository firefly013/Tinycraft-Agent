import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ExploreProcess } from '../../src/process/ExploreProcess'
import { PathingCommandType } from '../../src/api/process/PathingCommandType'
import { GoalComposite } from '../../src/api/pathing/goals/GoalComposite'
import { GoalXZ } from '../../src/api/pathing/goals/GoalXZ'
import { GoalYLevel } from '../../src/api/pathing/goals/GoalYLevel'
import { GoalXZMaintainY } from '../../src/api/pathing/goals/GoalXZMaintainY'
import { goalFromJSON } from '../../src/api/pathing/goals/Goal'
import { withGoalSettings } from '../../src/api/pathing/goals/goalSupport'
import { Settings } from '../../src/api/Settings'
import { FakeContext, FakeCachedWorld, makeFakeBaritone, makeWorldData } from './processHelpers'

let tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true })
  }
  tempDirs = []
})

function jsonFile (contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'baritone-explore-'))
  tempDirs.push(dir)
  const file = join(dir, 'chunks.json')
  writeFileSync(file, contents, 'utf8')
  return file
}

function setup (opts: { settings?: Settings; cachedWorld?: FakeCachedWorld } = {}) {
  const settings = opts.settings ?? new Settings()
  const cachedWorld = opts.cachedWorld ?? new FakeCachedWorld()
  const worldData = makeWorldData(cachedWorld)
  const ctx = new FakeContext({ settings, worldData })
  const fake = makeFakeBaritone({ ctx, settings, worldData })
  const process = new ExploreProcess(fake.baritone)
  return { process, ctx, settings, cachedWorld, worldData, ...fake }
}

function goalCenters (goal: GoalComposite): Array<[number, number]> {
  return goal.goals().map(g => {
    const json = g.toJSON()
    return [json.x as number, json.z as number]
  })
}

describe('ExploreProcess', () => {
  it('starts inactive and becomes active after explore()', () => {
    const { process } = setup()
    expect(process.isActive()).toBe(false)
    expect(process.isTemporary()).toBe(false)
    expect(process.priority()).toBe(-1)
    expect(process.displayName()).toBe('INACTIVE')
    process.explore(0, 0)
    expect(process.isActive()).toBe(true)
    expect(process.displayName0()).toContain('Exploring around BlockPos{x=0, y=0, z=0}')
    expect(process.displayName0()).toContain('distance completed 0')
  })

  it('requests a pause and queues async disk loads when a region is not loaded', () => {
    const cachedWorld = new FakeCachedWorld()
    const { process, logs } = setup({ cachedWorld })
    process.explore(512, 1024) // chunk (32, 64), region (1, 2)
    const cmd = process.onTick(false, true)!
    expect(cmd.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(cmd.goal).toBeNull()
    expect(cachedWorld.pendingLoads).toEqual([{ regionX: 1, regionZ: 2 }])
    expect(logs.debug).toContain('awaiting region load from disk')
    expect(process.isActive()).toBe(true)
  })

  it('returns goals for the closest uncached chunks after regions load', async () => {
    const settings = new Settings()
    settings.exploreChunkSetMinimumSize.value = 1
    const cachedWorld = new FakeCachedWorld()
    cachedWorld.queueMicrotaskLoad = true
    cachedWorld.tryLoadFromDiskAsync = (regionX: number, regionZ: number) => {
      cachedWorld.pendingLoads.push({ regionX, regionZ })
      queueMicrotask(() => cachedWorld.loadedRegions.add(`${regionX},${regionZ}`))
    }
    const { process } = setup({ settings, cachedWorld })
    process.explore(0, 0)
    expect(process.onTick(false, true)!.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    await Promise.resolve()
    const cmd = process.onTick(false, true)!
    expect(cmd.commandType).toBe(PathingCommandType.FORCE_REVALIDATE_GOAL_AND_PATH)
    expect(cmd.goal).toBeInstanceOf(GoalComposite)
    const centers = goalCenters(cmd.goal as GoalComposite)
    expect(centers.length).toBeGreaterThanOrEqual(1)
    expect(centers[0]).toEqual([8, 8])
    expect(centers.every(([x, z]) => x === 8 && z === 8)).toBe(true)
  })

  it('uses GoalXZMaintainY with the exploreMaintainY heuristic by default', () => {
    const settings = new Settings()
    settings.exploreChunkSetMinimumSize.value = 1
    const cachedWorld = new FakeCachedWorld()
    cachedWorld.markRegionLoadedForChunk(0, 0)
    const { process } = setup({ settings, cachedWorld })
    process.explore(0, 0)
    const cmd = process.onTick(false, true)!
    const goals = (cmd.goal as GoalComposite).goals()
    expect(goals).toHaveLength(2) // upstream's dist=0 mult loop emits the origin chunk twice
    expect(goals[0]).toBeInstanceOf(GoalXZMaintainY)
    const goal = goals[0]!
    expect(goal.toString()).toBe('GoalXZ{x=8,z=8}')
    withGoalSettings(settings, () => {
      const expected = GoalXZ.calculate(0 - 8, 0 - 8) + GoalYLevel.calculate(64, 70)
      expect(goal.heuristic(0, 70, 0)).toBeCloseTo(expected, 12)
      const noY = goal.heuristic(8, 70, 8)
      expect(noY).toBeCloseTo(GoalYLevel.calculate(64, 70), 12)
    })
  })

  it('uses plain GoalXZ when exploreMaintainY is -1', () => {
    const settings = new Settings()
    settings.exploreChunkSetMinimumSize.value = 1
    settings.exploreMaintainY.value = -1
    const cachedWorld = new FakeCachedWorld()
    cachedWorld.markRegionLoadedForChunk(0, 0)
    const { process } = setup({ settings, cachedWorld })
    process.explore(0, 0)
    const cmd = process.onTick(false, true)!
    const goals = (cmd.goal as GoalComposite).goals()
    expect(goals[0]!.constructor).toBe(GoalXZ)
    withGoalSettings(settings, () => {
      expect(goals[0]!.heuristic(0, 70, 0)).toBeCloseTo(GoalXZ.calculate(-8, -8), 12)
    })
  })

  it('offsets goal centers by worldExploringChunkOffset', () => {
    const settings = new Settings()
    settings.exploreChunkSetMinimumSize.value = 1
    settings.worldExploringChunkOffset.value = 2
    const cachedWorld = new FakeCachedWorld()
    cachedWorld.markRegionLoadedForChunk(0, 0)
    const { process } = setup({ settings, cachedWorld })
    process.explore(0, 0)
    const cmd = process.onTick(false, true)!
    const centers = goalCenters(cmd.goal as GoalComposite)
    expect(centers[0]).toEqual([8 + 32, 8 + 32])
  })

  it('skips cached chunks and advances distanceCompleted when a ring has no uncached chunks', () => {
    const settings = new Settings()
    settings.exploreChunkSetMinimumSize.value = 1
    const cachedWorld = new FakeCachedWorld()
    cachedWorld.markChunkCached(0, 0)
    cachedWorld.markRegionLoadedForChunk(0, 0)
    cachedWorld.markRegionLoadedForChunk(-1, 0)
    cachedWorld.markRegionLoadedForChunk(0, -1)
    const { process } = setup({ settings, cachedWorld })
    process.explore(0, 0)
    const cmd = process.onTick(false, true)!
    const centers = goalCenters(cmd.goal as GoalComposite)
    // dist 0 chunk (0,0) is cached; dist 1 yields the four neighbors (corners duplicated).
    expect(centers).not.toContainEqual([8, 8])
    expect(centers).toContainEqual([-8, 8])
    expect(centers).toContainEqual([24, 8])
    expect(centers).toContainEqual([8, -8])
    expect(centers).toContainEqual([8, 24])
  })

  it('calcFailed logs and notifies, loses control, and returns null', () => {
    const cachedWorld = new FakeCachedWorld()
    cachedWorld.markRegionLoadedForChunk(0, 0)
    const { process, logs } = setup({ cachedWorld })
    process.explore(0, 0)
    const cmd = process.onTick(true, true)
    expect(cmd).toBeNull()
    expect(process.isActive()).toBe(false)
    expect(logs.direct).toContain('Failed')
    expect(logs.notifications).toEqual([{ message: 'Exploration failed', error: true }])
  })

  it('completes when an inverted filter has no remaining chunks', () => {
    const settings = new Settings()
    const cachedWorld = new FakeCachedWorld()
    cachedWorld.markRegionLoadedForChunk(0, 0)
    const { process, logs } = setup({ settings, cachedWorld })
    process.applyJsonFilter(jsonFile('[]'), true)
    expect(logs.direct).toContain('Loaded 0 positions')
    process.explore(0, 0)
    const cmd = process.onTick(false, true)
    expect(cmd).toBeNull()
    expect(process.isActive()).toBe(false)
    expect(logs.direct).toContain('Explored all chunks')
    expect(logs.notifications).toEqual([{ message: 'Explored all chunks', error: false }])
  })

  it('inverted filter goal is the listed chunk when it is not cached yet', () => {
    const settings = new Settings()
    settings.exploreChunkSetMinimumSize.value = 1
    const cachedWorld = new FakeCachedWorld()
    cachedWorld.markRegionLoadedForChunk(0, 0)
    const { process } = setup({ settings, cachedWorld })
    process.applyJsonFilter(jsonFile('[{"x":0,"z":0}]'), true)
    process.explore(0, 0)
    const cmd = process.onTick(false, true)!
    expect(cmd.commandType).toBe(PathingCommandType.FORCE_REVALIDATE_GOAL_AND_PATH)
    const centers = goalCenters(cmd.goal as GoalComposite)
    expect(centers).toContainEqual([8, 8])
  })

  it('inverted filter completes once the listed chunk is cached', () => {
    const settings = new Settings()
    const cachedWorld = new FakeCachedWorld()
    cachedWorld.markRegionLoadedForChunk(0, 0)
    cachedWorld.markChunkCached(0, 0)
    const { process } = setup({ settings, cachedWorld })
    process.applyJsonFilter(jsonFile('[{"x":0,"z":0}]'), true)
    process.explore(0, 0)
    expect(process.onTick(false, true)).toBeNull()
    expect(process.isActive()).toBe(false)
  })

  it('non-inverted filter marks listed chunks explored and falls back to the cache for the rest', () => {
    const settings = new Settings()
    settings.exploreChunkSetMinimumSize.value = 1
    const cachedWorld = new FakeCachedWorld()
    cachedWorld.markRegionLoadedForChunk(0, 0)
    cachedWorld.markRegionLoadedForChunk(-1, 0)
    cachedWorld.markRegionLoadedForChunk(0, -1)
    const { process } = setup({ settings, cachedWorld })
    process.applyJsonFilter(jsonFile('[{"x":0,"z":0}]'), false)
    process.explore(0, 0)
    const cmd = process.onTick(false, true)!
    const centers = goalCenters(cmd.goal as GoalComposite)
    expect(centers).not.toContainEqual([8, 8])
    expect(centers).toContainEqual([-8, 8])
    expect(centers).toContainEqual([8, -8])
  })

  it('handles negative chunk coordinates in JSON filters', () => {
    const settings = new Settings()
    settings.exploreChunkSetMinimumSize.value = 1
    const cachedWorld = new FakeCachedWorld()
    cachedWorld.markRegionLoadedForChunk(-1, -2)
    const { process } = setup({ settings, cachedWorld })
    process.applyJsonFilter(jsonFile('[{"x":-1,"z":-2}]'), true)
    process.explore(0, 0)
    const cmd = process.onTick(false, true)!
    const centers = goalCenters(cmd.goal as GoalComposite)
    expect(centers).toContainEqual([-8, -24])
  })

  it('matches Gson: absent or null int fields default to 0 and quoted ints are coerced', () => {
    const settings = new Settings()
    settings.exploreChunkSetMinimumSize.value = 1
    const cachedWorld = new FakeCachedWorld()
    cachedWorld.markRegionLoadedForChunk(0, 0)
    cachedWorld.markRegionLoadedForChunk(0, 1)
    const { process, logs } = setup({ settings, cachedWorld })
    // {"x":1} leaves z at Java's int default 0 -> chunk (1, 0) -> block center (24, 8)
    process.applyJsonFilter(jsonFile('[{"x":1}]'), true)
    expect(logs.direct).toContain('Loaded 1 positions')
    process.explore(0, 0)
    expect(goalCenters(process.onTick(false, true)!.goal as GoalComposite)).toContainEqual([24, 8])

    const nullZ = setup({ settings, cachedWorld })
    nullZ.process.applyJsonFilter(jsonFile('[{"z":1,"x":null}]'), true)
    nullZ.process.explore(0, 0)
    expect(goalCenters(nullZ.process.onTick(false, true)!.goal as GoalComposite)).toContainEqual([8, 24])

    const quoted = setup({ settings, cachedWorld })
    quoted.process.applyJsonFilter(jsonFile('[{"x":"2","z":"0"}]'), true)
    quoted.process.explore(0, 0)
    expect(goalCenters(quoted.process.onTick(false, true)!.goal as GoalComposite)).toContainEqual([40, 8])
  })

  it('rejects missing files and invalid JSON', () => {
    const { process } = setup()
    const badJson = jsonFile('{not json')
    expect(() => process.applyJsonFilter(badJson, false)).toThrow(SyntaxError)
    const badShape = jsonFile('{"x":0,"z":0}')
    expect(() => process.applyJsonFilter(badShape, false)).toThrow(SyntaxError)
    // Gson rejects floats, out-of-int-range numbers and non-numeric strings for int fields.
    const floatX = jsonFile('[{"x":1.5,"z":0}]')
    expect(() => process.applyJsonFilter(floatX, false)).toThrow(SyntaxError)
    const overflow = jsonFile('[{"x":2147483648,"z":0}]')
    expect(() => process.applyJsonFilter(overflow, false)).toThrow(SyntaxError)
    const huge = jsonFile('[{"x":1000000000000,"z":0}]')
    expect(() => process.applyJsonFilter(huge, false)).toThrow(SyntaxError)
    const weird = jsonFile('[{"x":"abc","z":0}]')
    expect(() => process.applyJsonFilter(weird, false)).toThrow(SyntaxError)
    expect(() => process.applyJsonFilter(join(tmpdir(), 'baritone-does-not-exist.json'), false)).toThrow()
  })

  it('loses control and clears the origin', () => {
    const { process } = setup()
    process.explore(0, 0)
    process.onLostControl()
    expect(process.isActive()).toBe(false)
  })

  it('round trips GoalXZMaintainY JSON', () => {
    const settings = new Settings()
    settings.exploreMaintainY.value = 70
    const goal = new GoalXZMaintainY(10, -5)
    const restored = goalFromJSON(JSON.parse(JSON.stringify(goal.toJSON())))
    expect(restored).toBeInstanceOf(GoalXZMaintainY)
    expect(restored.toString()).toBe(goal.toString())
    withGoalSettings(settings, () => {
      expect(restored.heuristic(0, 64, 0)).toBeCloseTo(goal.heuristic(0, 64, 0), 12)
    })
  })
})
