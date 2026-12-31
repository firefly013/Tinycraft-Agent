// Phase 1 E2E scenarios for selection commands, waypoints, cache/settings persistence,
// dimension switching, and multi-bot isolation against a real 1.21.4 server.
//
// Run `npm run build` before executing (the plugin is loaded from dist/index.js).

import { existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { Vec3 } from 'vec3'
import { GoalBlock } from '../../src/api/pathing/goals'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { ServerHarness } from '../harness/server'
import {
  assertAtGoal,
  closeSession,
  countItem,
  makeTempDataDir,
  markSession,
  prepareStart,
  setSettings,
  startSession,
  waitForGoalReached,
  waitForItemCount,
  withBaritoneSession,
  type BaritoneSession
} from './support'
import {
  assertDimensionDirectoryTail,
  assertNoCalcFailed,
  assertNoErrorLogs,
  blockNameAt,
  expectBlock,
  hasLogContainingSince,
  hasLogSince,
  packerClient,
  pathWorkerClient,
  readWaypointFile,
  runServerCommands,
  waitForBlocks,
  waitForGameDimension,
  waitForLog,
  waitForWorldDimension,
  waypointsByTagName,
  botGameState
} from './persistenceDimHelpers'
import { clearArena, FLOOR_Y, STAND_Y } from './terrain'
import {
  isWithinBlock,
  waitFor,
  waitForBlockName,
  waitForChunksAround,
  waitUntilGrounded
} from './waiters'

const WAYPOINT_MAGIC = 121977993584n

function selectCells (cells: ReadonlyArray<readonly [number, number, number]>, name: string): ReadonlyArray<readonly [number, number, number, string]> {
  return cells.map(([x, y, z]) => [x, y, z, name] as const)
}

describe('persistence, selection, waypoints and dimension E2E (real 1.21.4 server)', () => {
  let server: ServerHarness

  beforeAll(async () => {
    server = await ServerHarness.start({ version: '1.21.4' })
  }, 120_000)

  afterAll(async () => {
    await server.stop()
  })

  test('selection commands: pos1/pos2, transforms, undo, clear, errors and fill/copy/paste builds', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      const arena = clearArena(server, bot.username)
      await prepareStart(bot, arena.start)
      const cm = session.baritone.getCommandManager()
      const manager = session.baritone.getSelectionManager()
      const sessionMark = markSession(session)

      // Command errors on fresh state.
      let mark = markSession(session)
      cm.execute('sel')
      expect(hasLogSince(session, mark, 'Not enough arguments (expected at least 1)')).toBe(true)
      mark = markSession(session)
      cm.execute('sel pos2')
      expect(hasLogSince(session, mark, 'Set pos1 first before using pos2')).toBe(true)
      mark = markSession(session)
      cm.execute('sel bogus')
      expect(hasLogContainingSince(session, mark, 'Expected an action')).toBe(true)
      mark = markSession(session)
      cm.execute('sel fill stone')
      expect(hasLogSince(session, mark, 'No selections')).toBe(true)
      mark = markSession(session)
      cm.execute('sel copy')
      expect(hasLogSince(session, mark, 'No selections')).toBe(true)
      mark = markSession(session)
      cm.execute('sel paste')
      expect(hasLogSince(session, mark, 'You need to copy a selection first')).toBe(true)
      mark = markSession(session)
      cm.execute('sel expand all up 1')
      expect(hasLogSince(session, mark, 'No selections found')).toBe(true)
      expect(manager.getSelections()).toEqual([])

      // Absolute corners.
      mark = markSession(session)
      cm.execute('sel pos1 -1 100 1')
      expect(hasLogSince(session, mark, 'Position 1 has been set')).toBe(true)
      mark = markSession(session)
      cm.execute('sel pos2 1 100 2')
      expect(hasLogSince(session, mark, 'Selection added')).toBe(true)
      expect(manager.getSelections()).toHaveLength(1)
      const selection = manager.getOnlySelection()!
      expect(selection.pos1()).toEqual(new BetterBlockPos(-1, 100, 1))
      expect(selection.pos2()).toEqual(new BetterBlockPos(1, 100, 2))
      expect(selection.min()).toEqual(new BetterBlockPos(-1, 100, 1))
      expect(selection.max()).toEqual(new BetterBlockPos(1, 100, 2))
      expect([selection.size().getX(), selection.size().getY(), selection.size().getZ()]).toEqual([3, 1, 2])

      // Transform targets: expand up, contract down, shift east/west.
      mark = markSession(session)
      cm.execute('sel expand all up 1')
      expect(hasLogSince(session, mark, 'Transformed 1 selections')).toBe(true)
      expect(manager.getLastSelection()!.max()).toEqual(new BetterBlockPos(1, 101, 2))
      mark = markSession(session)
      cm.execute('sel contract newest down 1')
      expect(hasLogSince(session, mark, 'Transformed 1 selections')).toBe(true)
      expect(manager.getLastSelection()!.min()).toEqual(new BetterBlockPos(-1, 100, 1))
      expect(manager.getLastSelection()!.max()).toEqual(new BetterBlockPos(1, 100, 2))
      mark = markSession(session)
      cm.execute('sel shift all east 2')
      expect(hasLogSince(session, mark, 'Transformed 1 selections')).toBe(true)
      expect(manager.getLastSelection()!.min()).toEqual(new BetterBlockPos(1, 100, 1))
      expect(manager.getLastSelection()!.max()).toEqual(new BetterBlockPos(3, 100, 2))
      cm.execute('sel shift all west 2')
      expect(manager.getLastSelection()!.min()).toEqual(new BetterBlockPos(-1, 100, 1))
      expect(manager.getLastSelection()!.max()).toEqual(new BetterBlockPos(1, 100, 2))

      // Clear removes the selection and logs the count.
      mark = markSession(session)
      cm.execute('sel clear')
      expect(hasLogSince(session, mark, 'Removed 1 selections')).toBe(true)
      expect(manager.getSelections()).toEqual([])

      // Bare pos1 and relative pos2 use viewerPos/playerFeet; undo restores corners.
      const playerFeet = new BetterBlockPos(0, 100, 0)
      cm.execute('sel pos1')
      cm.execute('sel pos2 ~1 ~0 ~2')
      expect(manager.getSelections()).toHaveLength(1)
      expect(manager.getLastSelection()!.pos1()).toEqual(playerFeet)
      expect(manager.getLastSelection()!.pos2()).toEqual(new BetterBlockPos(1, 100, 2))
      mark = markSession(session)
      cm.execute('sel undo')
      expect(hasLogSince(session, mark, 'Undid pos2')).toBe(true)
      expect(manager.getSelections()).toEqual([])
      cm.execute('sel undo')
      expect(hasLogSince(session, mark, 'Undid pos1')).toBe(true)
      mark = markSession(session)
      cm.execute('sel undo')
      expect(hasLogSince(session, mark, 'Nothing to undo!')).toBe(true)
      mark = markSession(session)
      cm.execute('sel clear')
      expect(hasLogSince(session, mark, 'Removed 0 selections')).toBe(true)

      // Small 3x1x2 region in air one block above the stone floor. A 3x1x3 layer can leave its
      // center cell fully enclosed on all four sides, which GoalAdjacent cannot stand next to;
      // 3x1x2 keeps an open side for the final placement while still exercising multi-block fill.
      const fillCells: Array<[number, number, number]> = []
      for (let x = -1; x <= 1; x++) {
        for (let z = 1; z <= 2; z++) {
          fillCells.push([x, 100, z])
        }
      }
      cm.execute('sel pos1 -1 100 1')
      cm.execute('sel pos2 1 100 2')
      setSettings(session, { allowPlace: true, allowBreak: false })

      server.sendCommand(`give ${bot.username} stone 64`)
      await waitForItemCount(bot, 'stone', 64)
      const stoneBefore = countItem(bot, 'stone')
      expect(stoneBefore).toBe(64)

      mark = markSession(session)
      cm.execute('sel fill stone')
      expect(hasLogSince(session, mark, 'Filling now')).toBe(true)
      await waitForBlocks(bot, selectCells(fillCells, 'stone'), 30_000, 'sel fill')
      await waitForLog(session, mark, 'Done building', 10_000)
      expect(session.baritone.getBuilderProcess().isActive()).toBe(false)
      expect(countItem(bot, 'stone')).toBe(stoneBefore - fillCells.length)
      // The selection stays active after building (headless port has no SelectionRenderer;
      // clearing is the only renderer-equivalent state transition).
      expect(manager.getSelections()).toHaveLength(1)
      for (const [x, , z] of fillCells) {
        expectBlock(bot, x, FLOOR_Y, z, 'stone', 'sel fill floor intact')
        expectBlock(bot, x, 101, z, 'air', 'sel fill headroom air')
      }
      expectBlock(bot, 2, 100, 1, 'air', 'sel fill outside region air')
      expectBlock(bot, -2, 100, 2, 'air', 'sel fill outside region air')

      // Copy uses explicit origin args so the paste destination is deterministic; paste places
      // the copied 3x1x2 stone region at x -1..1, y 100, z 5..6.
      const pasteCells: Array<[number, number, number]> = []
      for (let x = -1; x <= 1; x++) {
        for (let z = 5; z <= 6; z++) {
          pasteCells.push([x, 100, z])
          expectBlock(bot, x, 100, z, 'air', 'sel paste target starts air')
        }
      }
      mark = markSession(session)
      cm.execute('sel copy 0 100 0')
      expect(hasLogSince(session, mark, 'Selection copied')).toBe(true)
      mark = markSession(session)
      cm.execute('sel paste 0 100 4')
      expect(hasLogSince(session, mark, 'Building now')).toBe(true)
      await waitForBlocks(bot, selectCells(pasteCells, 'stone'), 30_000, 'sel paste')
      await waitForLog(session, mark, 'Done building', 10_000)
      expect(session.baritone.getBuilderProcess().isActive()).toBe(false)
      expect(countItem(bot, 'stone')).toBe(stoneBefore - fillCells.length - pasteCells.length)
      for (const [x, , z] of pasteCells) {
        expectBlock(bot, x, FLOOR_Y, z, 'stone', 'sel paste floor intact')
        expectBlock(bot, x, 101, z, 'air', 'sel paste headroom air')
      }

      // Clear selection after building; no renderer exists headless, so assert manager state + log.
      mark = markSession(session)
      cm.execute('sel clear')
      expect(hasLogSince(session, mark, 'Removed 1 selections')).toBe(true)
      expect(manager.getSelections()).toEqual([])
      expect(hasLogContainingSince(session, sessionMark, 'An unhandled exception occurred')).toBe(false)
      assertNoErrorLogs(session, 'selection scenario')
      assertNoCalcFailed(session, sessionMark, 'selection scenario')
    })
  }, 120_000)

  test('waypoints: save/list/goto/delete and persistence across sessions with same dataDir', async () => {
    const dataDir = makeTempDataDir('baritone-waypoints-')
    let first: BaritoneSession | undefined
    let second: BaritoneSession | undefined
    try {
      first = await startSession(server, { dataDir, cleanupDataDir: false })
      const world1 = first.baritone.getWorldProvider().getCurrentWorld()!
      assertDimensionDirectoryTail(world1.directory, 'overworld_384', 'waypoints world1')
      const arena1 = clearArena(server, first.bot.username)
      await prepareStart(first.bot, arena1.start)
      const cm1 = first.baritone.getCommandManager()

      let mark = markSession(first)
      cm1.execute('waypoints list')
      expect(hasLogSince(first, mark, 'No waypoints found')).toBe(true)

      mark = markSession(first)
      cm1.execute('waypoints save home base 0 100 10')
      expect(hasLogContainingSince(first, mark, 'Waypoint added: HOME base @ ')).toBe(true)

      const homes1 = waypointsByTagName(world1, 'HOME')
      expect(homes1).toHaveLength(1)
      const saved = homes1[0]!
      expect(saved.getName()).toBe('base')
      expect(saved.getTag().name).toBe('HOME')
      expect(saved.getLocation()).toEqual(new BetterBlockPos(0, 100, 10))
      const timestamp = saved.getCreationTimestamp()

      // Inspect the on-disk upstream waypoint format immediately after addWaypoint().
      const homeFile = join(world1.directory, 'waypoints', 'home.mp4')
      expect(existsSync(homeFile)).toBe(true)
      const disk1 = readWaypointFile(homeFile)
      expect(disk1.magic).toBe(WAYPOINT_MAGIC)
      expect(disk1.count).toBe(1n)
      expect(disk1.entries).toEqual([{ name: 'base', timestamp, x: 0, y: 100, z: 10 }])

      mark = markSession(first)
      cm1.execute('waypoints list')
      expect(hasLogSince(first, mark, 'All waypoints:')).toBe(true)
      expect(hasLogContainingSince(first, mark, `HOME base @ ${new Date(timestamp).toString()}`)).toBe(true)
      mark = markSession(first)
      cm1.execute('waypoints list home')
      expect(hasLogSince(first, mark, 'All waypoints by tag HOME:')).toBe(true)
      mark = markSession(first)
      cm1.execute('waypoints info base')
      expect(hasLogSince(first, mark, 'Position: BetterBlockPos{x=0,y=100,z=10}')).toBe(true)

      // Path to the waypoint by tag via `waypoints goto home`.
      mark = markSession(first)
      cm1.execute('waypoints goto home')
      expect(hasLogSince(first, mark, 'Going to: GoalBlock{x=0,y=100,z=10}')).toBe(true)
      await waitForGoalReached(first, { x: 0, y: 100, z: 10 }, mark, {
        timeoutMs: 30_000,
        label: 'waypoints goto home'
      })
      assertAtGoal(first, { x: 0, y: 100, z: 10 }, 'waypoints goto home')
      assertNoCalcFailed(first, mark, 'waypoints goto home')
      assertNoErrorLogs(first, 'waypoints session 1')
      await closeSession(first)
      first = undefined

      // Fresh plugin instance with the same dataDir + same server: waypoint must load from disk.
      second = await startSession(server, { dataDir, cleanupDataDir: false })
      const world2 = second.baritone.getWorldProvider().getCurrentWorld()!
      expect(world2.directory).toBe(world1.directory)
      const homes2 = waypointsByTagName(world2, 'HOME')
      expect(homes2).toHaveLength(1)
      expect(homes2[0]!.getName()).toBe('base')
      expect(homes2[0]!.getLocation()).toEqual(new BetterBlockPos(0, 100, 10))
      expect(homes2[0]!.getCreationTimestamp()).toBe(timestamp)

      const arena2 = clearArena(server, second.bot.username)
      await prepareStart(second.bot, arena2.start)
      const cm2 = second.baritone.getCommandManager()

      // `home` command alias resolves to `waypoints goto home`.
      mark = markSession(second)
      cm2.execute('home')
      expect(hasLogSince(second, mark, 'Going to: GoalBlock{x=0,y=100,z=10}')).toBe(true)
      await waitForGoalReached(second, { x: 0, y: 100, z: 10 }, mark, {
        timeoutMs: 30_000,
        label: 'home alias'
      })
      assertAtGoal(second, { x: 0, y: 100, z: 10 }, 'home alias')
      assertNoCalcFailed(second, mark, 'home alias')

      // Delete by name removes the waypoint and rewrites the file with count 0.
      mark = markSession(second)
      cm2.execute('waypoints delete base')
      expect(hasLogSince(second, mark, 'That waypoint has successfully been deleted, click to restore it')).toBe(true)
      expect(waypointsByTagName(world2, 'HOME')).toHaveLength(0)
      expect(readWaypointFile(homeFile)).toMatchObject({ magic: WAYPOINT_MAGIC, count: 0n, entries: [] })
      mark = markSession(second)
      cm2.execute('waypoints list')
      expect(hasLogSince(second, mark, 'No waypoints found')).toBe(true)

      // Restore brings it back from the in-memory deleted list, then delete by tag.
      mark = markSession(second)
      cm2.execute('waypoints restore 1')
      expect(hasLogSince(second, mark, 'Restored 1 waypoints')).toBe(true)
      expect(waypointsByTagName(world2, 'HOME')[0]!.getName()).toBe('base')
      expect(readWaypointFile(homeFile).count).toBe(1n)
      mark = markSession(second)
      cm2.execute('waypoints delete home')
      expect(hasLogSince(second, mark, 'That waypoint has successfully been deleted, click to restore it')).toBe(true)
      expect(waypointsByTagName(world2, 'HOME')).toHaveLength(0)
      expect(readWaypointFile(homeFile).count).toBe(0n)

      // sethome alias saves an unnamed HOME waypoint at player feet; clear removes it.
      mark = markSession(second)
      cm2.execute('sethome')
      expect(hasLogContainingSince(second, mark, 'Waypoint added: HOME <empty> @ ')).toBe(true)
      const unnamed = waypointsByTagName(world2, 'HOME')
      expect(unnamed).toHaveLength(1)
      expect(unnamed[0]!.getName()).toBe('')
      expect(unnamed[0]!.getLocation()).toEqual(new BetterBlockPos(0, 100, 10))
      expect(readWaypointFile(homeFile).entries[0]!.name).toBe('')
      mark = markSession(second)
      cm2.execute('waypoints clear home')
      expect(hasLogSince(second, mark, 'Cleared 1 waypoints, click to restore them')).toBe(true)
      expect(waypointsByTagName(world2, 'HOME')).toHaveLength(0)
      expect(readWaypointFile(homeFile).count).toBe(0n)

      assertNoErrorLogs(second, 'waypoints session 2')
    } finally {
      if (first !== undefined) await closeSession(first)
      if (second !== undefined) await closeSession(second)
      rmSync(dataDir, { recursive: true, force: true })
    }
  }, 120_000)

  test('cache and settings persist across sessions; saveall/reloadall work on disk data', async () => {
    const dataDir = makeTempDataDir('baritone-cache-')
    let first: BaritoneSession | undefined
    let second: BaritoneSession | undefined
    try {
      first = await startSession(server, { dataDir, cleanupDataDir: false })
      const firstSession = first
      const player = firstSession.bot.username
      const world1 = firstSession.baritone.getWorldProvider().getCurrentWorld()!
      expect(world1.dimension).toEqual({ name: 'overworld', logicalHeight: 384, minY: -64 })
      assertDimensionDirectoryTail(world1.directory, 'overworld_384', 'cache world1')
      const cm1 = firstSession.baritone.getCommandManager()

      // Persist a non-default setting with `set save`.
      setSettings(first, { allowParkour: true })
      let mark = markSession(first)
      cm1.execute('set save')
      expect(hasLogSince(firstSession, mark, 'Settings saved')).toBe(true)
      const settingsPath = join(dataDir, 'settings.txt')
      expect(existsSync(settingsPath)).toBe(true)
      expect(readFileSync(settingsPath, 'utf8').split(/\r?\n/).filter(line => line.trim().length > 0)).toEqual([
        'allowParkour true'
      ])

      // Distant platform in chunk (30,30) — still inside region (0,0), far outside spawn view distance.
      const chest = new Vec3(480, 100, 480)
      await runServerCommands(server, [
        'forceload add 464 464 495 495',
        'fill 470 99 470 490 99 490 stone',
        'fill 470 100 470 490 108 490 air',
        `setblock ${chest.x} ${chest.y} ${chest.z} chest`
      ], 'CACHE_SETUP')
      await runServerCommands(server, [`tp ${player} 475 100 475`], 'CACHE_TP')
      await waitForChunksAround(firstSession.bot, 475, 475, 1, 15_000)
      await waitForBlockName(firstSession.bot, chest, 'chest', 10_000)
      await waitFor(() => isWithinBlock(firstSession.bot, 475, 100, 475, 0.3), 5000)
      await waitUntilGrounded(firstSession.bot, 10_000)

      // Chunk (30,30) must be packed into the in-memory cache with the chest tracked.
      await waitFor(() => world1.cache.isCached(chest.x, chest.z), 10_000, 100)
      const locsBefore = world1.cache.getLocationsOf('chest', 16, chest.x, chest.z, 0)
      expect(locsBefore.some(pos => pos.x === chest.x && pos.y === chest.y && pos.z === chest.z)).toBe(true)

      mark = markSession(firstSession)
      cm1.execute('saveall')
      expect(hasLogSince(firstSession, mark, 'Saved')).toBe(true)
      const regionFile = join(world1.directory, 'cache', 'r.0.0.bcr')
      expect(existsSync(regionFile)).toBe(true)
      expect(statSync(regionFile).size).toBeGreaterThan(0)
      assertNoErrorLogs(firstSession, 'cache session 1')
      await closeSession(first)
      first = undefined

      // While no bot is connected, delete the chest in the live world and drop forceload; session 2
      // must never load chunk (30,30) from the server, so any cached chest comes from disk.
      await runServerCommands(server, [
        `setblock ${chest.x} ${chest.y} ${chest.z} air`,
        'execute if block 480 100 480 air run say CACHE_CHEST_REMOVED',
        'forceload remove 464 464 495 495'
      ], 'CACHE_REMOVE_CHEST')
      await server.waitForConsoleLine(/CACHE_CHEST_REMOVED/)

      second = await startSession(server, { dataDir, cleanupDataDir: false })
      const secondSession = second
      const world2 = secondSession.baritone.getWorldProvider().getCurrentWorld()!
      expect(world2.directory).toBe(world1.directory)
      expect(secondSession.baritone.settings().allowParkour.value).toBe(true)
      expect(secondSession.baritone.settings().allowBreak.value).toBe(true)
      expect(secondSession.baritone.settings().allowSprint.value).toBe(true)

      // In-memory change is reverted by `set load` (reloadall is cache-only upstream).
      secondSession.baritone.settings().allowParkour.value = false
      const cm2 = secondSession.baritone.getCommandManager()
      mark = markSession(secondSession)
      cm2.execute('set load')
      expect(hasLogSince(secondSession, mark, 'Settings reloaded from settings.txt')).toBe(true)
      expect(secondSession.baritone.settings().allowParkour.value).toBe(true)

      const worldObject = secondSession.bot.world as unknown as { getColumn(x: number, z: number): unknown }
      expect(worldObject.getColumn(30, 30) ?? null).toBeNull()

      // Searching for the chest loads region (0,0) from disk (saved in session 1).
      const locsAfter = world2.cache.getLocationsOf('chest', 16, chest.x, chest.z, 0)
      expect(locsAfter.some(pos => pos.x === chest.x && pos.y === chest.y && pos.z === chest.z)).toBe(true)
      expect(world2.cache.isCached(chest.x, chest.z)).toBe(true)
      const cachedChunk = world2.cache.getCachedChunk(30, 30)
      expect(cachedChunk).not.toBeNull()
      expect(cachedChunk!.height).toBe(384)
      expect(world2.cache.getRegion(0, 0)!.getBlock(chest.x, chest.y, chest.z)?.getName()).toBe('chest')

      // Mutate the in-memory region only (never saved): replace chunk (30,30) with an all-air
      // chunk so the chest disappears from memory while the on-disk region still has it.
      // reloadall must restore the disk copy, proving it is not a no-op.
      const regionBeforeReload = world2.cache.getRegion(0, 0)!
      regionBeforeReload.packChunk({
        chunkX: 30,
        chunkZ: 30,
        minY: -64,
        height: 384,
        states: new Uint16Array(256 * 384)
      })
      expect(regionBeforeReload.getBlock(chest.x, chest.y, chest.z)?.getName()).not.toBe('chest')
      expect(world2.cache.getLocationsOf('chest', 16, chest.x, chest.z, 0)
        .some(pos => pos.x === chest.x && pos.y === chest.y && pos.z === chest.z)).toBe(false)

      mark = markSession(secondSession)
      cm2.execute('reloadall')
      expect(hasLogSince(secondSession, mark, 'Reloaded')).toBe(true)
      const locsReloaded = world2.cache.getLocationsOf('chest', 16, chest.x, chest.z, 0)
      expect(locsReloaded.some(pos => pos.x === chest.x && pos.y === chest.y && pos.z === chest.z)).toBe(true)
      expect(world2.cache.getRegion(0, 0)!.getBlock(chest.x, chest.y, chest.z)?.getName()).toBe('chest')

      // saveall after reload still works on the reloaded region.
      mark = markSession(secondSession)
      cm2.execute('saveall')
      expect(hasLogSince(secondSession, mark, 'Saved')).toBe(true)
      assertNoErrorLogs(secondSession, 'cache session 2')
    } finally {
      if (first !== undefined) await closeSession(first)
      if (second !== undefined) await closeSession(second)
      rmSync(dataDir, { recursive: true, force: true })
    }
  }, 120_000)

  test('dimension switch overworld -> nether -> overworld reinitializes world data, bounds and path worker', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      const player = bot.username
      const arena = clearArena(server, player)
      await prepareStart(bot, arena.start)

      const provider = session.baritone.getWorldProvider()
      const ctx = session.baritone.getPlayerContext()
      const allLogsMark = markSession(session)

      // Initial overworld world + dynamic bounds + worker clients.
      expect(botGameState(session)).toMatchObject({ dimension: 'overworld', minY: -64, height: 384 })
      expect(ctx.world().getMinY()).toBe(-64)
      expect(ctx.world().getMaxY()).toBe(319)
      const overworldWorld = provider.getCurrentWorld()!
      expect(overworldWorld.dimension).toEqual({ name: 'overworld', logicalHeight: 384, minY: -64 })
      assertDimensionDirectoryTail(overworldWorld.directory, 'overworld_384', 'initial overworld')
      const initialPathClient = pathWorkerClient(session)
      const initialPackerClient = packerClient(session)
      expect(initialPathClient.worker).not.toBeNull()

      // Start an overworld path and switch dimensions while it is executing; the world change
      // must cancel pathing/goals cleanly and terminate the old worker without CALC_FAILED.
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(0, 100, 20))
      await waitFor(
        () => session.baritone.getPathingBehavior().isPathing() && bot.entity.position.z > 1.5,
        15_000,
        50
      )

      // Nether arena inside chunk (0,0): floor y=99, air y=100..108, start (3,100,3), goal (10,100,10).
      await runServerCommands(server, [
        'execute in minecraft:the_nether run forceload add 0 0 0 0',
        'execute in minecraft:the_nether run fill 2 100 2 12 108 12 air',
        'execute in minecraft:the_nether run fill 2 99 2 12 99 12 stone',
        'execute in minecraft:the_nether run setblock 2 100 11 chest'
      ], 'NETHER_SETUP')
      await runServerCommands(server, [`execute in minecraft:the_nether run tp ${player} 3 100 3`], 'NETHER_TP')

      await waitForGameDimension(session, {
        gameDimension: 'the_nether',
        minY: 0,
        height: 256,
        name: 'nether',
        logicalHeight: 128,
        directoryTail: 'the_nether_128'
      })
      const netherWorld = await waitForWorldDimension(
        session,
        { name: 'nether', logicalHeight: 128, minY: 0 }
      )
      expect(netherWorld).not.toBe(overworldWorld)
      assertDimensionDirectoryTail(netherWorld.directory, 'the_nether_128', 'nether')
      expect(netherWorld.dimension).toEqual({ name: 'nether', logicalHeight: 128, minY: 0 })
      expect(netherWorld.getCachedWorld()).not.toBe(overworldWorld.getCachedWorld())

      await waitForChunksAround(bot, 3, 3, 1, 15_000)
      await waitForBlockName(bot, new Vec3(3, 99, 3), 'stone', 10_000)
      await waitFor(() => isWithinBlock(bot, 3, 100, 3, 0.3), 5000)
      await waitUntilGrounded(bot, 10_000)
      await runServerCommands(server, ['execute in minecraft:the_nether run forceload remove 0 0 0 0'], 'NETHER_UNLOAD')
      // Give the forced cancel a couple of ticks to settle; the old overworld goal must be gone.
      await new Promise(resolve => setTimeout(resolve, 500))
      expect(session.baritone.getPathingBehavior().isPathing()).toBe(false)
      expect(session.baritone.getPathingBehavior().getCurrent()).toBeNull()
      expect(session.baritone.getCustomGoalProcess().isActive()).toBe(false)
      const settled = bot.entity.position
      expect(Math.hypot(settled.x - 3.5, settled.z - 3.5)).toBeLessThan(1)
      expect(ctx.world().getMinY()).toBe(0)
      expect(ctx.world().getMaxY()).toBe(255)

      // Path worker replaced and the old one terminated; nether cache uses height 256/minY 0.
      const netherPathClient = pathWorkerClient(session)
      const netherPackerClient = packerClient(session)
      expect(netherPathClient).not.toBe(initialPathClient)
      expect(netherPackerClient).not.toBe(initialPackerClient)
      expect(initialPathClient.worker).toBeNull()
      expect(netherPathClient.worker).not.toBeNull()
      const netherCachedChunk = await waitFor(() => netherWorld.cache.getCachedChunk(0, 0), 10_000, 100)
      expect(netherCachedChunk.height).toBe(256)
      // Nether bounds (minY 0, height 256): air above the platform reads as air, the cleared
      // floor is solid (nether's 2-bit solid default is netherrack) and the tracked chest stored
      // at world y=100 round-trips with its exact coordinates in the nether cache.
      const netherRegion = netherWorld.cache.getRegion(0, 0)!
      expect(netherRegion.getBlock(3, 100, 3)?.isAir()).toBe(true)
      expect(netherRegion.getBlock(3, 99, 3)?.isAir()).toBe(false)
      expect(netherRegion.getBlock(2, 100, 11)?.getName()).toBe('chest')

      let mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(10, 100, 10))
      await waitForGoalReached(session, { x: 10, y: 100, z: 10 }, mark, {
        timeoutMs: 30_000,
        label: 'nether path'
      })
      assertAtGoal(session, { x: 10, y: 100, z: 10 }, 'nether path')
      assertNoCalcFailed(session, mark, 'nether path')
      for (let x = 2; x <= 12; x++) {
        for (let z = 2; z <= 12; z++) {
          expectBlock(bot, x, 99, z, 'stone', 'nether platform intact')
        }
      }
      expect(session.baritone.getPathingBehavior().isPathing()).toBe(false)

      // Back to the overworld: same server key/dimension reuses the cached WorldData, new worker again.
      await runServerCommands(server, [`execute in minecraft:overworld run tp ${player} 0 100 0`], 'OVERWORLD_TP')
      await waitForGameDimension(session, {
        gameDimension: 'overworld',
        minY: -64,
        height: 384,
        name: 'overworld',
        logicalHeight: 384,
        directoryTail: 'overworld_384'
      })
      const backWorld = await waitForWorldDimension(
        session,
        { name: 'overworld', logicalHeight: 384, minY: -64 }
      )
      expect(backWorld).toBe(overworldWorld)
      await waitForChunksAround(bot, 0, 0, 1, 15_000)
      await waitForBlockName(bot, new Vec3(0, 99, 0), 'stone', 10_000)
      await waitFor(() => isWithinBlock(bot, 0, 100, 0, 0.3), 5000)
      await waitUntilGrounded(bot, 10_000)
      expect(ctx.world().getMinY()).toBe(-64)
      expect(ctx.world().getMaxY()).toBe(319)
      const backPathClient = pathWorkerClient(session)
      expect(backPathClient).not.toBe(netherPathClient)
      expect(netherPathClient.worker).toBeNull()
      expect(backPathClient.worker).not.toBeNull()
      const overworldCachedChunk = await waitFor(() => overworldWorld.cache.getCachedChunk(0, 0), 10_000, 100)
      expect(overworldCachedChunk.height).toBe(384)

      mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(0, 100, 12))
      await waitForGoalReached(session, { x: 0, y: 100, z: 12 }, mark, {
        timeoutMs: 30_000,
        label: 'overworld return path'
      })
      assertAtGoal(session, { x: 0, y: 100, z: 12 }, 'overworld return path')
      assertNoCalcFailed(session, mark, 'overworld return path')
      assertNoCalcFailed(session, allLogsMark, 'dimension scenario')
      assertNoErrorLogs(session, 'dimension scenario')
      expect(blockNameAt(bot, 0, FLOOR_Y, 12)).toBe('stone')
      expect(blockNameAt(bot, 0, STAND_Y, 12)).toBe('air')
      expect(blockNameAt(bot, 0, STAND_Y + 1, 12)).toBe('air')
    })
  }, 120_000)

  test('two bots on the same server keep settings and world data isolated and both path', async () => {
    const dataDirA = makeTempDataDir('baritone-multibot-a-')
    const dataDirB = makeTempDataDir('baritone-multibot-b-')
    let a: BaritoneSession | undefined
    let b: BaritoneSession | undefined
    try {
      a = await startSession(server, { dataDir: dataDirA, cleanupDataDir: false })
      b = await startSession(server, { dataDir: dataDirB, cleanupDataDir: false })
      const aSession = a
      const bSession = b

      // Arena A (standard floor y=99); arena B is a separate platform at y=149 (40..60).
      const arenaA = clearArena(server, a.bot.username)
      await prepareStart(a.bot, arenaA.start)
      await runServerCommands(server, [
        'forceload add 32 32 63 63',
        'fill 40 149 40 60 149 60 stone',
        'fill 40 150 40 60 152 60 air'
      ], 'BOTB_SETUP')
      await runServerCommands(server, [`tp ${b.bot.username} 42 150 42`], 'BOTB_TP')
      await waitForChunksAround(bSession.bot, 42, 42, 1, 15_000)
      await waitForBlockName(bSession.bot, new Vec3(42, 149, 42), 'stone', 10_000)
      await waitFor(() => isWithinBlock(bSession.bot, 42, 150, 42, 0.3), 5000)
      await waitUntilGrounded(bSession.bot, 10_000)
      await runServerCommands(server, ['forceload remove 32 32 63 63'], 'BOTB_UNLOAD')

      // Settings are per bot instance: changing A must not affect B and vice versa.
      expect(a.baritone.settings().allowParkour.value).toBe(false)
      expect(b.baritone.settings().allowParkour.value).toBe(false)
      setSettings(a, { allowParkour: true })
      setSettings(b, { allowSprint: false })
      expect(a.baritone.settings().allowParkour.value).toBe(true)
      expect(b.baritone.settings().allowParkour.value).toBe(false)
      expect(a.baritone.settings().allowSprint.value).toBe(true)
      expect(b.baritone.settings().allowSprint.value).toBe(false)

      const worldA = a.baritone.getWorldProvider().getCurrentWorld()!
      const worldB = b.baritone.getWorldProvider().getCurrentWorld()!
      expect(worldA).not.toBe(worldB)
      expect(worldA.directory).not.toBe(worldB.directory)

      // Both bots path concurrently on their own arenas without CALC_FAILED or cross-talk.
      const markA = markSession(a)
      const markB = markSession(b)
      a.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(0, 100, 12))
      b.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(52, 150, 42))
      await Promise.all([
        waitForGoalReached(a, { x: 0, y: 100, z: 12 }, markA, { timeoutMs: 40_000, label: 'bot A path' }),
        waitForGoalReached(b, { x: 52, y: 150, z: 42 }, markB, { timeoutMs: 40_000, label: 'bot B path' })
      ])
      assertAtGoal(a, { x: 0, y: 100, z: 12 }, 'bot A path')
      assertAtGoal(b, { x: 52, y: 150, z: 42 }, 'bot B path')
      assertNoCalcFailed(a, markA, 'bot A path')
      assertNoCalcFailed(b, markB, 'bot B path')
      expect(a.bot.health).toBeGreaterThan(0)
      expect(b.bot.health).toBeGreaterThan(0)

      // Settings stay isolated after pathing too.
      expect(a.baritone.settings().allowParkour.value).toBe(true)
      expect(b.baritone.settings().allowParkour.value).toBe(false)
      expect(a.baritone.settings().allowSprint.value).toBe(true)
      expect(b.baritone.settings().allowSprint.value).toBe(false)
      assertNoErrorLogs(a, 'multi-bot A')
      assertNoErrorLogs(b, 'multi-bot B')
    } finally {
      if (a !== undefined) await closeSession(a)
      if (b !== undefined) await closeSession(b)
      rmSync(dataDirA, { recursive: true, force: true })
      rmSync(dataDirB, { recursive: true, force: true })
    }
  }, 120_000)

  test('waypoints survive a server restart with the same dataDir and port', async () => {
    const dataDir = makeTempDataDir('baritone-restart-')
    let session: BaritoneSession | undefined
    try {
      session = await startSession(server, { dataDir, cleanupDataDir: false })
      const world = session.baritone.getWorldProvider().getCurrentWorld()!
      const cm = session.baritone.getCommandManager()
      const mark = markSession(session)
      cm.execute('waypoints save home base 0 100 10')
      expect(hasLogContainingSince(session, mark, 'Waypoint added: HOME base @ ')).toBe(true)
      expect(waypointsByTagName(world, 'HOME')).toHaveLength(1)
      const directory = world.directory
      await closeSession(session)
      session = undefined

      // ServerHarness.start removes the world save directory, but the waypoint data lives under
      // dataDir keyed by server host:port; reusing the same port keeps the same world folder.
      const port = server.port
      await server.stop()
      server = await ServerHarness.start({ version: '1.21.4', port })

      session = await startSession(server, { dataDir, cleanupDataDir: false })
      const worldAfter = session.baritone.getWorldProvider().getCurrentWorld()!
      expect(worldAfter.directory).toBe(directory)
      const homes = waypointsByTagName(worldAfter, 'HOME')
      expect(homes).toHaveLength(1)
      expect(homes[0]!.getName()).toBe('base')
      expect(homes[0]!.getLocation()).toEqual(new BetterBlockPos(0, 100, 10))
      assertNoErrorLogs(session, 'restart session')
    } finally {
      if (session !== undefined) await closeSession(session)
      rmSync(dataDir, { recursive: true, force: true })
    }
  }, 120_000)
})
