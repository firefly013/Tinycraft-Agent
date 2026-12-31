// Phase 1 E2E scenarios for Elytra against a real 1.21.4 vanilla server.
//
// E1: cross-dimension teleport into the nether (world/dimension data, minY 0, height 256),
//     `elytra supported` + terms gate + `elytra` command path creation across an unloaded goal
//     with elytraPredictTerrain=false (no terrain generated for the missing chunk), `elytra
//     reset`, `elytra repack`, explicit cancel cleanup (worker destroyed/terminated), then a
//     64-block firework flight to a landing platform in the loaded range: pathTo creates a path,
//     the bot enters vanilla fall-flying, steers with look targets, consumes fireworks, reaches
//     the destination platform, lands ("Done :)") and tears down its worker; per-tick solver
//     latency and tick pacing are measured during the flight.
// E2: elytraPredictTerrain=true with elytraNetherSeed set to the server's level-seed: pathTo
//     targets an unloaded destination chunk 140 blocks away; the worker's generated chunks are
//     mirrored into the main context and byte-match the local ChunkGeneratorHell for that seed,
//     path nodes are air in the predicted octree, the destination chunk was never sent by the
//     server, then the full firework flight over the unloaded region + landing on the
//     destination platform completes and cleans up.
//
// Takeoff uses mineflayer's `bot.elytraFly()` (the vanilla `start_fall_flying` action) because
// mineflayer's physics does not translate a held jump key while falling into that action; see
// elytraNether.ts.

import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { Vec3 } from 'vec3'
import { ChunkGeneratorHell } from '../../src/process/elytra/pathfinder/ChunkGeneratorHell'
import { ServerHarness } from '../harness/server'
import { countItem, loadBaritoneModule, setSettings, withBaritoneSession, type BaritoneSession } from './support'
import {
  DESTINATION_CHUNK,
  LANDING_PLATFORM_Y,
  NEAR_DESTINATION_CHUNK,
  NETHER_DESTINATION,
  NETHER_LEVEL_SEED,
  NETHER_NEAR_DESTINATION,
  NETHER_SEED,
  NETHER_START,
  NETHER_VIEW_DISTANCE,
  collectLogProblems,
  collectPathProblems,
  enterNetherArena,
  hasLogContaining,
  hasLogMessage,
  summarizeDurations,
  summarizeFlightSamples,
  takeoffWithElytra,
  type ElytraProcessLike
} from './elytraNether'
import { waitFor, waitForChunksAround } from './waiters'

async function waitForElytraStopped (
  session: BaritoneSession,
  elytra: ElytraProcessLike,
  timeoutMs: number,
  label: string
): Promise<void> {
  try {
    await waitFor(() => !elytra.isActive(), timeoutMs, 100)
  } catch (error) {
    const pos = session.bot.entity.position
    const recentLogs = session.logs.slice(-12).map(record => `${record.level}:${record.message}`).join(' | ')
    throw new Error(
      `${label}: elytra process did not stop within ${timeoutMs}ms; ` +
      `pos=(${pos.x.toFixed(2)},${pos.y.toFixed(2)},${pos.z.toFixed(2)}) health=${String(session.bot.health)} ` +
      `elytraFlying=${String(session.bot.entity.elytraFlying)} state=${elytra.state} logs=[${recentLogs}]`,
      { cause: error }
    )
  }
}

describe('phase 1 E2E elytra (real 1.21.4 server)', () => {
  let server: ServerHarness

  beforeAll(async () => {
    server = await ServerHarness.start({
      version: '1.21.4',
      properties: {
        'level-seed': NETHER_LEVEL_SEED,
        'view-distance': String(NETHER_VIEW_DISTANCE),
        'simulation-distance': String(NETHER_VIEW_DISTANCE)
      }
    })
  }, 120_000)

  afterAll(async () => {
    await server.stop()
  })

  test('scenario E1: nether transition, elytra commands, flight with fireworks, landing and cleanup', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      const mod = await loadBaritoneModule()
      await enterNetherArena(server, session, NETHER_NEAR_DESTINATION.x)

      // Dimension switch: bot.game and Baritone's WorldData both moved to the nether.
      const game = bot.game as unknown as { dimension?: string; minY?: number; height?: number }
      expect(game.dimension).toBe('the_nether')
      expect(game.minY).toBe(0)
      expect(game.height).toBe(256)
      const worldData = session.baritone.getWorldProvider().getCurrentWorld() as unknown as {
        dimension: { name: string; logicalHeight: number; minY: number }
        directory?: string
      } | null
      expect(worldData).not.toBeNull()
      expect(worldData!.dimension).toEqual({ name: 'nether', logicalHeight: 128, minY: 0 })
      expect(String(worldData!.directory)).toContain('the_nether_128')

      const elytra = session.baritone.getElytraProcess() as unknown as ElytraProcessLike
      const commandManager = session.baritone.getCommandManager()

      // elytra command surface: supported, terms gate + goal path, reset, repack.
      // (ElytraProcess#isLoaded is unconditionally true in this port, so the command output is
      // the meaningful check that the process answered.)
      expect(commandManager.execute('elytra supported')).not.toBeNull()
      expect(session.logs.at(-1)?.message).toBe('yes')

      setSettings(session, {
        elytraTermsAccepted: false,
        elytraNetherSeed: NETHER_SEED,
        elytraPredictTerrain: false,
        elytraChatSpam: false
      })
      expect(bot.world.getColumn(DESTINATION_CHUNK.x, DESTINATION_CHUNK.z)).toBeFalsy()
      session.baritone.getCustomGoalProcess().setGoal(
        new mod.GoalXZ(NETHER_DESTINATION.x, NETHER_DESTINATION.z)
      )
      expect(commandManager.execute('elytra')).not.toBeNull()
      expect(elytra.isActive()).toBe(true)
      expect(hasLogContaining(session, 'Baritone Elytra is an experimental feature.')).toBe(true)
      expect(hasLogContaining(session, 'Baritone Elytra is not predicting terrain.')).toBe(true)
      const goalDest = elytra.currentDestination()
      expect(goalDest).not.toBeNull()
      expect([goalDest!.x, goalDest!.y, goalDest!.z]).toEqual([NETHER_DESTINATION.x, 64, NETHER_DESTINATION.z])
      await waitFor(() => elytra.getPath().length > 0, 15_000)
      // predictTerrain=false treats the unloaded goal chunk as air without inserting/generating it.
      const commandNpf = elytra.behavior!.npfContext
      expect(commandNpf.context.hasChunkFromCaller(DESTINATION_CHUNK.x, DESTINATION_CHUNK.z)).toBe(false)
      expect(commandNpf.context.hasChunk(DESTINATION_CHUNK.x, DESTINATION_CHUNK.z)).toBe(false)

      const behaviorBeforeReset = elytra.behavior
      const npfBeforeReset = behaviorBeforeReset!.npfContext
      expect(commandManager.execute('elytra reset')).not.toBeNull()
      expect(session.logs.at(-1)?.message).toBe('Reset state but still flying to same goal')
      await waitFor(
        () => elytra.behavior !== null && elytra.behavior !== behaviorBeforeReset && elytra.getPath().length > 0,
        15_000
      )
      const resetDest = elytra.currentDestination()
      expect(resetDest).not.toBeNull()
      expect([resetDest!.x, resetDest!.y, resetDest!.z]).toEqual([NETHER_DESTINATION.x, 64, NETHER_DESTINATION.z])
      await waitFor(
        () => npfBeforeReset.destroyed && npfBeforeReset.worker.terminated && npfBeforeReset.worker.worker === null,
        5_000
      )

      expect(commandManager.execute('elytra repack')).not.toBeNull()
      expect(session.logs.at(-1)?.message).toBe('Queued all loaded chunks for repacking')
      const npfAfterReset = elytra.behavior!.npfContext
      await npfAfterReset.whenWritesDrained()

      // Explicit cancel must destroy the behavior and terminate the elytra worker.
      session.baritone.getPathingBehavior().forceCancel()
      await waitFor(() => !elytra.isActive(), 5_000)
      expect(elytra.behavior).toBeNull()
      expect(elytra.npfContext).toBeNull()
      await waitFor(
        () => npfAfterReset.destroyed && npfAfterReset.worker.terminated && npfAfterReset.worker.worker === null,
        5_000
      )

      // Near flight in the loaded range: the destination platform makes the landing search
      // deterministic at the destination.
      setSettings(session, { elytraTermsAccepted: true })
      await waitForChunksAround(bot, NETHER_NEAR_DESTINATION.x, NETHER_NEAR_DESTINATION.z, 1, 20_000)
      await waitFor(
        () => bot.blockAt(new Vec3(NETHER_NEAR_DESTINATION.x, LANDING_PLATFORM_Y, NETHER_NEAR_DESTINATION.z))?.name === 'netherrack',
        10_000
      )
      expect(bot.world.getColumn(NEAR_DESTINATION_CHUNK.x, NEAR_DESTINATION_CHUNK.z)).toBeTruthy()

      elytra.pathTo(new mod.BlockPos(
        NETHER_NEAR_DESTINATION.x,
        NETHER_NEAR_DESTINATION.y,
        NETHER_NEAR_DESTINATION.z
      ))
      expect(elytra.isActive()).toBe(true)
      await waitFor(() => elytra.getPath().length > 0, 15_000)
      const destination = elytra.currentDestination()
      expect(destination).not.toBeNull()
      expect([destination!.x, destination!.y, destination!.z]).toEqual([
        NETHER_NEAR_DESTINATION.x,
        NETHER_NEAR_DESTINATION.y,
        NETHER_NEAR_DESTINATION.z
      ])
      const path = elytra.getPath()
      expect(path.length).toBeGreaterThan(2)
      const first = path[0]!
      const last = path[path.length - 1]!
      expect(Math.hypot(first.x - NETHER_START.x, first.z - NETHER_START.z)).toBeLessThan(16)
      expect(Math.hypot(last.x - NETHER_NEAR_DESTINATION.x, last.z - NETHER_NEAR_DESTINATION.z)).toBeLessThan(16)
      expect(path.every(point => point.y >= 0 && point.y < 128)).toBe(true)
      const flightNpf = elytra.behavior!.npfContext
      expect(flightNpf.context.hasChunkFromCaller(NEAR_DESTINATION_CHUNK.x, NEAR_DESTINATION_CHUNK.z)).toBe(true)

      // Instrument the process tick (which runs the synchronous solver while fall-flying).
      const durations: number[] = []
      const originalOnTick = elytra.onTick.bind(elytra)
      elytra.onTick = (calcFailed: boolean, isSafeToCancel: boolean): unknown => {
        const t0 = performance.now()
        try {
          return originalOnTick(calcFailed, isSafeToCancel)
        } finally {
          if (bot.entity.elytraFlying === true) {
            durations.push(performance.now() - t0)
          }
        }
      }
      let fireworkEvents = 0
      ;(bot as unknown as { on(event: string, fn: (...args: any[]) => void): void })
        .on('usedFirework', () => { fireworkEvents++ })
      const fireworkCountBefore = countItem(bot, 'firework_rocket')
      expect(fireworkCountBefore).toBe(64)
      const sampleMark = session.samples.length

      await takeoffWithElytra(server, session)
      expect(bot.entity.elytraFlying).toBe(true)

      await waitForElytraStopped(session, elytra, 60_000, 'scenario E1')
      await waitFor(() => bot.entity.onGround === true && bot.entity.elytraFlying === false, 5_000)
      const flightSamples = session.samples.slice(sampleMark)
      const sampleSummary = summarizeFlightSamples(flightSamples, NETHER_NEAR_DESTINATION)
      const tickSummary = summarizeDurations(durations)

      expect(elytra.isActive()).toBe(false)
      expect(elytra.behavior).toBeNull()
      expect(elytra.npfContext).toBeNull()
      expect(bot.entity.elytraFlying).toBe(false)
      expect(bot.entity.onGround).toBe(true)
      expect(bot.health).toBeGreaterThan(0)
      expect(hasLogMessage(session, 'Path complete, searching for safe landing spot...')).toBe(true)
      expect(hasLogMessage(session, 'Found potential landing spot.')).toBe(true)
      expect(hasLogMessage(session, 'Above the landing spot, landing...')).toBe(true)
      expect(hasLogMessage(session, 'Done :)')).toBe(true)
      expect(fireworkEvents).toBeGreaterThan(0)
      const fireworkCountAfter = countItem(bot, 'firework_rocket')
      expect(fireworkCountAfter).toBeLessThan(fireworkCountBefore)
      expect(sampleSummary.minDistanceToGoal).toBeLessThan(20)
      expect(sampleSummary.maxX).toBeGreaterThan(40)
      expect(tickSummary.count).toBeGreaterThan(20)
      const maxGapMs = Math.max(...sampleSummary.tickGapsMs)
      // Generous sanity bounds: the measured solver cost is ~5-25 ms per tick; the tick gap
      // includes chunk streaming/GC on the shared test machine, so it is reported but not bounded.
      expect(tickSummary.p50Ms).toBeLessThan(100)
      expect(tickSummary.avgMs).toBeLessThan(250)
      expect(tickSummary.p95Ms).toBeLessThan(1000)
      expect(tickSummary.maxMs).toBeLessThan(3000)
      await waitFor(
        () => flightNpf.destroyed && flightNpf.worker.terminated && flightNpf.worker.worker === null,
        5_000
      )
      expect(collectLogProblems(session)).toEqual([])
      expect(collectPathProblems(session)).toEqual([])

      console.log(
        `[elytra E1] ticks=${tickSummary.count} avgMs=${tickSummary.avgMs.toFixed(2)} ` +
        `p50Ms=${tickSummary.p50Ms.toFixed(2)} p95Ms=${tickSummary.p95Ms.toFixed(2)} ` +
        `maxMs=${tickSummary.maxMs.toFixed(2)} maxTickGapMs=${maxGapMs} ` +
        `minDist=${sampleSummary.minDistanceToGoal.toFixed(2)} maxX=${sampleSummary.maxX.toFixed(1)} ` +
        `fireworksUsed=${fireworkCountBefore - fireworkCountAfter} fireworkEvents=${fireworkEvents} ` +
        `pathPoints=${path.length}`
      )
    })
  }, 170_000)

  test('scenario E2: predictTerrain=true generates worker chunks from elytraNetherSeed and completes flight', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      const mod = await loadBaritoneModule()
      await enterNetherArena(server, session, NETHER_DESTINATION.x)

      setSettings(session, {
        elytraTermsAccepted: true,
        elytraNetherSeed: NETHER_SEED,
        elytraPredictTerrain: true,
        elytraChatSpam: false
      })

      expect(bot.world.getColumn(DESTINATION_CHUNK.x, DESTINATION_CHUNK.z)).toBeFalsy()
      const elytra = session.baritone.getElytraProcess() as unknown as ElytraProcessLike
      elytra.pathTo(new mod.BlockPos(NETHER_DESTINATION.x, NETHER_DESTINATION.y, NETHER_DESTINATION.z))
      await waitFor(() => elytra.getPath().length > 0, 20_000)
      const path = elytra.getPath()
      expect(path.length).toBeGreaterThan(2)
      const destination = elytra.currentDestination()
      expect(destination).not.toBeNull()
      expect([destination!.x, destination!.y, destination!.z]).toEqual([
        NETHER_DESTINATION.x,
        NETHER_DESTINATION.y,
        NETHER_DESTINATION.z
      ])

      // The destination chunk is beyond render distance, so only seed-based generation can
      // produce it; the worker reports generated chunks and the main mirror applies them.
      const npf = elytra.behavior!.npfContext
      expect(npf.context.hasChunkFromCaller(DESTINATION_CHUNK.x, DESTINATION_CHUNK.z)).toBe(false)
      expect(npf.context.hasChunk(DESTINATION_CHUNK.x, DESTINATION_CHUNK.z)).toBe(true)
      const boi = (npf as unknown as { getBoi(): { get0(x: number, y: number, z: number): boolean } }).getBoi()
      expect(path.every(point => boi.get0(point.x, point.y, point.z) === false)).toBe(true)

      const generated: Array<[number, number]> = []
      for (let cx = -12; cx <= 14; cx++) {
        for (let cz = -4; cz <= 4; cz++) {
          if (npf.context.hasChunk(cx, cz) && !npf.context.hasChunkFromCaller(cx, cz)) {
            generated.push([cx, cz])
          }
        }
      }
      expect(generated.length).toBeGreaterThan(10)
      expect(generated.some(([cx, cz]) => cx === DESTINATION_CHUNK.x && cz === DESTINATION_CHUNK.z)).toBe(true)

      // Terrain generated in the worker for elytraNetherSeed byte-matches the local port.
      const generator = ChunkGeneratorHell.fromSeed(NETHER_SEED)
      const sorted = [...generated].sort(
        (a, b) => (Math.abs(a[0]) + Math.abs(a[1])) - (Math.abs(b[0]) + Math.abs(b[1]))
      )
      const comparedChunks: Array<[number, number]> = [
        [DESTINATION_CHUNK.x, DESTINATION_CHUNK.z],
        ...sorted.slice(0, 4)
      ]
      let compared = 0
      for (const [cx, cz] of comparedChunks) {
        const actual = npf.context.getChunk(cx, cz)
        expect(actual).not.toBeNull()
        const expected = generator.generateChunk(cx, cz).toBytes()
        const bytes = actual!.toBytes()
        expect(bytes.length).toBe(expected.length)
        let diffs = 0
        for (let i = 0; i < bytes.length; i++) {
          if (bytes[i] !== expected[i]) diffs++
        }
        expect(diffs, `generated chunk (${cx},${cz}) byte diffs`).toBe(0)
        compared++
      }

      let fireworkEvents = 0
      ;(bot as unknown as { on(event: string, fn: (...args: any[]) => void): void })
        .on('usedFirework', () => { fireworkEvents++ })
      const fireworkCountBefore = countItem(bot, 'firework_rocket')
      expect(fireworkCountBefore).toBe(64)
      const sampleMark = session.samples.length

      await takeoffWithElytra(server, session)
      expect(bot.entity.elytraFlying).toBe(true)

      await waitForElytraStopped(session, elytra, 60_000, 'scenario E2')
      await waitFor(() => bot.entity.onGround === true && bot.entity.elytraFlying === false, 5_000)
      const sampleSummary = summarizeFlightSamples(
        session.samples.slice(sampleMark),
        NETHER_DESTINATION
      )

      expect(elytra.isActive()).toBe(false)
      expect(elytra.behavior).toBeNull()
      expect(elytra.npfContext).toBeNull()
      expect(bot.entity.elytraFlying).toBe(false)
      expect(bot.entity.onGround).toBe(true)
      expect(bot.health).toBeGreaterThan(0)
      expect(hasLogMessage(session, 'Path complete, searching for safe landing spot...')).toBe(true)
      expect(hasLogMessage(session, 'Found potential landing spot.')).toBe(true)
      expect(hasLogMessage(session, 'Above the landing spot, landing...')).toBe(true)
      expect(hasLogMessage(session, 'Done :)')).toBe(true)
      expect(fireworkEvents).toBeGreaterThan(0)
      const fireworkCountAfter = countItem(bot, 'firework_rocket')
      expect(fireworkCountAfter).toBeLessThan(fireworkCountBefore)
      expect(sampleSummary.minDistanceToGoal).toBeLessThan(20)
      expect(sampleSummary.maxX).toBeGreaterThan(100)
      await waitFor(
        () => npf.destroyed && npf.worker.terminated && npf.worker.worker === null,
        5_000
      )
      expect(collectLogProblems(session)).toEqual([])
      expect(collectPathProblems(session)).toEqual([])

      console.log(
        `[elytra E2] pathPoints=${path.length} generatedChunks=${generated.length} ` +
        `comparedChunks=${compared} minDist=${sampleSummary.minDistanceToGoal.toFixed(2)} ` +
        `maxX=${sampleSummary.maxX.toFixed(1)} fireworksUsed=${fireworkCountBefore - fireworkCountAfter} ` +
        `fireworkEvents=${fireworkEvents}`
      )
    })
  }, 170_000)
})
