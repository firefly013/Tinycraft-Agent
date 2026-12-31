import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { Vec3 } from 'vec3'
import { PathEvent } from '../../src/api/event/events/PathEvent'
import { GoalBlock } from '../../src/api/pathing/goals'
import { ServerHarness } from '../harness/server'
import {
  bridgePlaceArena,
  clearArena,
  digThroughWallArena,
  ladderColumnArena,
  obstacleWallArena,
  parkourGapArena,
  parkourPlaceArena,
  pillarArena,
  safeDropArena,
  stepAscendArena,
  vineColumnArena,
  waterBucketDropArena,
  waterPoolArena,
  FLOOR_Y
} from './terrain'
import {
  assertAtGoal,
  closeSession,
  countItem,
  feetBlock,
  findItem,
  makeTempDataDir,
  markSession,
  prepareStart,
  setSettings,
  startSession,
  waitBlocks,
  waitForEmptyInventory,
  waitForGoalReached,
  waitForItemCount,
  withBaritoneSession,
  type BaritoneSession,
  type SessionMark
} from './support'
import { waitFor } from './waiters'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function blockNameAt(session: BaritoneSession, x: number, y: number, z: number): string {
  const block = session.bot.blockAt(new Vec3(x, y, z))
  return block?.name ?? 'unloaded'
}

function expectBlock(session: BaritoneSession, x: number, y: number, z: number, name: string, label: string): void {
  const actual = blockNameAt(session, x, y, z)
  if (actual !== name) {
    throw new Error(`${label}: block at (${x},${y},${z}) expected '${name}', got '${actual}'`)
  }
}

function minSampleY(session: BaritoneSession, mark: SessionMark): number {
  const samples = session.samples.slice(mark.samples)
  return samples.reduce((min, sample) => Math.min(min, sample.y), Number.POSITIVE_INFINITY)
}

function expectNoCalcFailed(session: BaritoneSession, mark: SessionMark, label: string): void {
  const failed = session.events.slice(mark.events).filter(event => event === PathEvent.CALC_FAILED)
  if (failed.length > 0) {
    throw new Error(`${label}: CALC_FAILED emitted ${failed.length} time(s)`)
  }
}

describe('phase 1 E2E scenarios (real 1.21.4 server)', () => {
  let server: ServerHarness

  beforeAll(async () => {
    server = await ServerHarness.start({ version: '1.21.4' })
  }, 120_000)

  afterAll(async () => {
    await server.stop()
  })

  test('scenario 1: flat goto reaches GoalBlock grounded with floor intact', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const player = session.bot.username
      const arena = clearArena(server, player)
      await prepareStart(session.bot, arena.start)
      await waitBlocks(session.bot, [
        [0, FLOOR_Y, 12, 'stone'],
        [0, FLOOR_Y, 0, 'stone']
      ])

      // Explicit upstream defaults this scenario relies on.
      const settings = session.baritone.settings()
      expect(settings.allowBreak.value).toBe(true)
      expect(settings.allowPlace.value).toBe(true)
      expect(settings.allowSprint.value).toBe(true)
      expect(settings.allowParkour.value).toBe(false)
      expect(settings.maxFallHeightNoWater.value).toBe(3)

      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(0, 100, 12))
      await waitForGoalReached(session, { x: 0, y: 100, z: 12 }, mark, {
        timeoutMs: 30_000,
        label: 'scenario 1 flat goto'
      })
      assertAtGoal(session, { x: 0, y: 100, z: 12 }, 'scenario 1 flat goto')

      // Floor unchanged across the whole arena.
      for (let x = -4; x <= 24; x++) {
        for (let z = -4; z <= 24; z++) {
          expectBlock(session, x, FLOOR_Y, z, 'stone', 'scenario 1 floor unchanged')
        }
      }

      // Never sank below standing Y, pathing stopped, no calc failure.
      expect(minSampleY(session, mark)).toBeGreaterThanOrEqual(100 - 1e-6)
      expect(session.baritone.getPathingBehavior().isPathing()).toBe(false)
      expect(session.baritone.getPathingBehavior().getCurrent()).toBeNull()
      expectNoCalcFailed(session, mark, 'scenario 1')
    })
  })

  test('scenario 2: obstacle detour keeps wall intact and passes on open side', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const player = session.bot.username
      const arena = obstacleWallArena(server, player)
      await prepareStart(session.bot, arena.start)
      await waitBlocks(session.bot, [
        [0, 100, 6, 'stone'],
        [-4, 100, 6, 'stone'],
        [2, 101, 6, 'stone'],
        [0, FLOOR_Y, 12, 'stone']
      ])
      setSettings(session, { allowBreak: false })

      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(0, 100, 12))
      await waitForGoalReached(session, arena.goal, mark, {
        timeoutMs: 30_000,
        label: 'scenario 2 obstacle detour'
      })
      assertAtGoal(session, arena.goal, 'scenario 2 obstacle detour')

      // Every wall block is still stone.
      for (let x = arena.wall.min.x; x <= arena.wall.max.x; x++) {
        for (let y = arena.wall.min.y; y <= arena.wall.max.y; y++) {
          expectBlock(session, x, y, 6, 'stone', 'scenario 2 wall intact')
        }
      }

      // Player detoured through the open side (x >= 3) while crossing the wall's Z row.
      const samples = session.samples.slice(mark.samples)
      const crossing = samples.filter(p => p.z >= 6.0 && p.z <= 7.0)
      expect(crossing.length).toBeGreaterThan(0)
      expect(Math.max(...crossing.map(p => p.x))).toBeGreaterThanOrEqual(3.0)
      expect(samples.some(p => p.x >= 3.0)).toBe(true)
      expect(minSampleY(session, mark)).toBeGreaterThanOrEqual(99 - 1e-6)
      expectNoCalcFailed(session, mark, 'scenario 2')
    })
  })

  test('scenario 3: ascend then descend with step intact', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const player = session.bot.username
      const arena = stepAscendArena(server, player)
      await prepareStart(session.bot, arena.start)
      await waitBlocks(session.bot, [
        [0, 100, 5, 'stone'],
        [0, 100, 10, 'stone'],
        [0, FLOOR_Y, 0, 'stone']
      ])
      setSettings(session, { allowBreak: false })

      const ascendMark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(0, 101, 10))
      await waitForGoalReached(session, arena.goal, ascendMark, {
        timeoutMs: 30_000,
        label: 'scenario 3 ascend leg'
      })
      assertAtGoal(session, arena.goal, 'scenario 3 ascend leg')
      expectNoCalcFailed(session, ascendMark, 'scenario 3 ascend')

      const descendMark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(0, 100, 0))
      await waitForGoalReached(session, { x: 0, y: 100, z: 0 }, descendMark, {
        timeoutMs: 30_000,
        label: 'scenario 3 descend leg'
      })
      assertAtGoal(session, { x: 0, y: 100, z: 0 }, 'scenario 3 descend leg')
      expectNoCalcFailed(session, descendMark, 'scenario 3 descend')

      // Step blocks intact across the whole raised layer.
      for (let x = -4; x <= 24; x++) {
        for (let z = 5; z <= 24; z++) {
          expectBlock(session, x, 100, z, 'stone', 'scenario 3 step intact')
        }
      }
      expect(minSampleY(session, ascendMark)).toBeGreaterThanOrEqual(100 - 1e-6)
      expect(minSampleY(session, descendMark)).toBeGreaterThanOrEqual(100 - 1e-6)
    })
  })

  test('scenario 4: 2-high pillar places dirt and reaches platform top', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const player = session.bot.username
      const arena = pillarArena(server, player)
      await prepareStart(session.bot, arena.start)
      await waitBlocks(session.bot, [
        [0, 100, 6, 'stone'],
        [0, 101, 6, 'stone'],
        [0, 101, 8, 'stone'],
        [0, FLOOR_Y, 2, 'stone']
      ])
      await waitForItemCount(session.bot, 'dirt', 64)
      setSettings(session, { allowPlace: true, allowBreak: false })

      const dirtBefore = countItem(session.bot, 'dirt')
      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(0, 102, 8))
      await waitForGoalReached(session, arena.goal, mark, {
        timeoutMs: 45_000,
        label: 'scenario 4 pillar'
      })
      assertAtGoal(session, arena.goal, 'scenario 4 pillar')

      const dirtAfter = countItem(session.bot, 'dirt')

      // Placed dirt cells sit at y 100..101 in front of the platform (z <= 5, not on platform).
      // Faithful Baritone A* uses one placed block here: pillar once onto (0,100,5) top (feet
      // y=101), then a normal 1-block ascend onto the platform top (feet y=102); see report.
      const placed: string[] = []
      for (let x = -2; x <= 2; x++) {
        for (let y = 100; y <= 101; y++) {
          for (let z = 1; z <= 5; z++) {
            if (blockNameAt(session, x, y, z) === 'dirt') placed.push(`(${x},${y},${z})`)
          }
        }
      }
      expect(placed.length).toBeGreaterThanOrEqual(1)
      expect(dirtBefore - dirtAfter).toBeGreaterThanOrEqual(1)
      expect(dirtBefore - dirtAfter).toBe(placed.length)
      // The placed block was actually used for a pillar step: feet rose through block y=101.
      const usedPillar = session.samples.slice(mark.samples).some(sample => Math.floor(sample.y + 0.1251) === 101)
      expect(usedPillar).toBe(true)

      // Platform still stone.
      for (let x = -3; x <= 3; x++) {
        for (let y = 100; y <= 101; y++) {
          for (let z = 6; z <= 12; z++) {
            expectBlock(session, x, y, z, 'stone', 'scenario 4 platform intact')
          }
        }
      }
      expect(minSampleY(session, mark)).toBeGreaterThanOrEqual(100 - 1e-6)
      expect(session.bot.health).toBeGreaterThan(0)
      expectNoCalcFailed(session, mark, 'scenario 4')
    })
  }, 120_000)

  test('scenario 5: parkour gaps stride 2, 3 and 4', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const player = session.bot.username
      setSettings(session, { allowParkour: true, allowSprint: true })
      const via: string[] = []

      for (const stride of [2, 3, 4] as const) {
        const arena = parkourGapArena(server, player, stride)
        await prepareStart(session.bot, arena.start)
        await waitBlocks(session.bot, [
          [0, FLOOR_Y, arena.landing.z, 'stone'],
          [0, FLOOR_Y, arena.goal.z, 'stone'],
          [0, FLOOR_Y, 1, 'air'],
          [0, FLOOR_Y, stride - 1, 'air']
        ])
        await waitForEmptyInventory(session.bot)

        const mark = markSession(session)
        session.baritone.getCustomGoalProcess().setGoalAndPath(
          new GoalBlock(arena.goal.x, arena.goal.y, arena.goal.z)
        )
        const arrival = await waitForGoalReached(session, arena.goal, mark, {
          timeoutMs: 30_000,
          label: `scenario 5 parkour stride ${stride}`
        })
        assertAtGoal(session, arena.goal, `scenario 5 parkour stride ${stride}`)

        // Gap cells remain air across the full arena width.
        for (let z = 1; z <= stride - 1; z++) {
          for (let x = -4; x <= 24; x++) {
            expectBlock(session, x, FLOOR_Y, z, 'air', `scenario 5 stride ${stride} gap remains air`)
          }
        }

        const samples = session.samples.slice(mark.samples)
        const minY = samples.reduce((min, sample) => Math.min(min, sample.y), Number.POSITIVE_INFINITY)
        expect(minY).toBeGreaterThanOrEqual(100 - 1e-6)
        expect(session.bot.health).toBeGreaterThan(0)
        expectNoCalcFailed(session, mark, `scenario 5 stride ${stride}`)
        if (stride === 4) {
          // Sprint must actually engage on the 4-block-stride jump (3-block air gap).
          expect(samples.some(sample => sample.isSprinting)).toBe(true)
        }
        via.push(`stride ${stride}:${arrival.via}`)
      }
      console.log(`[scenario 5] arrivals ${via.join(', ')}`)
    })
  }, 120_000)

  test('scenario 6: parkour place bridges the single gap with exactly one dirt block', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const player = session.bot.username
      const arena = parkourPlaceArena(server, player)
      await prepareStart(session.bot, arena.start)
      await waitBlocks(session.bot, [
        [0, FLOOR_Y, 4, 'air'],
        [0, FLOOR_Y - 1, 4, 'stone'],
        [0, FLOOR_Y, 7, 'stone'],
        [0, FLOOR_Y, 10, 'stone'],
        [0, FLOOR_Y, 1, 'air'],
        [0, FLOOR_Y, 6, 'air']
      ])
      await waitForItemCount(session.bot, 'dirt', 64)
      setSettings(session, {
        allowParkour: true,
        allowParkourPlace: true,
        allowSprint: true,
        allowPlace: true
      })

      const dirtBefore = countItem(session.bot, 'dirt')
      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(0, 100, 10))
      await waitForGoalReached(session, arena.goal, mark, {
        timeoutMs: 45_000,
        label: 'scenario 6 parkour place'
      })
      assertAtGoal(session, arena.goal, 'scenario 6 parkour place')

      expectBlock(session, 0, FLOOR_Y, 4, 'dirt', 'scenario 6 placeAt')
      expectBlock(session, 0, FLOOR_Y - 1, 4, 'stone', 'scenario 6 support intact')
      // Other gap columns stay air across the full width.
      for (const z of [1, 2, 3, 5, 6]) {
        for (let x = -4; x <= 24; x++) {
          expectBlock(session, x, FLOOR_Y, z, 'air', 'scenario 6 other gap cells stay air')
        }
      }
      expect(countItem(session.bot, 'dirt')).toBe(dirtBefore - 1)
      expect(minSampleY(session, mark)).toBeGreaterThanOrEqual(100 - 1e-6)
      expect(session.bot.health).toBeGreaterThan(0)
      expect(session.samples.slice(mark.samples).some(sample => sample.isSprinting)).toBe(true)
      expectNoCalcFailed(session, mark, 'scenario 6')
    })
  }, 120_000)

  test('scenario 7: swim through pool and exit onto shore', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const player = session.bot.username
      const arena = waterPoolArena(server, player)
      await prepareStart(session.bot, arena.start)
      await waitBlocks(session.bot, [
        [0, 99, 0, 'stone'],
        [0, 99, 12, 'stone'],
        [0, 99, 5, 'water'],
        [0, 98, 5, 'water'],
        [0, 97, 5, 'stone'],
        [-4, 99, 5, 'water'],
        [24, 99, 5, 'water'],
        [0, 99, 9, 'stone']
      ])
      setSettings(session, { allowSwimming: true, allowSprint: true })

      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(0, 100, 12))
      await waitForGoalReached(session, arena.goal, mark, {
        timeoutMs: 45_000,
        label: 'scenario 7 swim'
      })
      assertAtGoal(session, arena.goal, 'scenario 7 swim')
      expect(session.bot.health).toBeGreaterThan(0)

      const samples = session.samples.slice(mark.samples)
      const inPool = samples.filter(p => p.x >= -4 && p.x <= 25 && p.z >= 4 && p.z <= 9 && p.y < 100)
      expect(inPool.length).toBeGreaterThan(0)
      expect(samples.some(p => p.isInWater)).toBe(true)
      expect(samples.some(p => p.isSwimming)).toBe(true)

      // Pool blocks unchanged (full arena width) and stone bottom intact.
      for (let x = -4; x <= 24; x++) {
        for (let y = 98; y <= 99; y++) {
          for (let z = 4; z <= 8; z++) {
            expectBlock(session, x, y, z, 'water', 'scenario 7 pool water unchanged')
          }
        }
        for (let z = 4; z <= 8; z++) {
          expectBlock(session, x, 97, z, 'stone', 'scenario 7 pool bottom unchanged')
        }
      }
      for (const z of [9, 12]) {
        expectBlock(session, 0, FLOOR_Y, z, 'stone', 'scenario 7 shore unchanged')
      }
      expectNoCalcFailed(session, mark, 'scenario 7')
    })
  }, 120_000)

  test('scenario 8: ladder column climbs to top platform', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const player = session.bot.username
      const arena = ladderColumnArena(server, player)
      await prepareStart(session.bot, arena.start)
      await waitBlocks(session.bot, [
        [0, 100, 4, 'ladder'],
        [0, 104, 4, 'ladder'],
        [0, 100, 5, 'stone'],
        [0, 103, 5, 'stone'],
        [0, 104, 5, 'stone'],
        [0, 104, 6, 'stone'],
        [0, FLOOR_Y, 0, 'stone']
      ])
      await waitForEmptyInventory(session.bot)
      setSettings(session, { allowBreak: false })

      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(0, 105, 6))
      await waitForGoalReached(session, arena.goal, mark, {
        timeoutMs: 45_000,
        label: 'scenario 8 ladder'
      })
      assertAtGoal(session, arena.goal, 'scenario 8 ladder')
      expect(session.bot.health).toBeGreaterThan(0)
      await waitForEmptyInventory(session.bot)

      // Sampled feet climbed through the ladder column at x=0, z=4.
      const ladderHeights = new Set<number>()
      for (const sample of session.samples.slice(mark.samples)) {
        if (Math.floor(sample.x) === 0 && Math.floor(sample.z) === 4) {
          ladderHeights.add(Math.floor(sample.y + 0.1251))
        }
      }
      expect(Math.max(...ladderHeights)).toBeGreaterThanOrEqual(104)

      // Ladder, support column and platform unchanged.
      for (let y = 100; y <= 104; y++) {
        expectBlock(session, 0, y, 4, 'ladder', 'scenario 8 ladder intact')
      }
      for (let y = 100; y <= 103; y++) {
        expectBlock(session, 0, y, 5, 'stone', 'scenario 8 support intact')
      }
      for (let x = -2; x <= 2; x++) {
        for (let z = 5; z <= 8; z++) {
          expectBlock(session, x, 104, z, 'stone', 'scenario 8 platform intact')
        }
      }
      expect(minSampleY(session, mark)).toBeGreaterThanOrEqual(100 - 1e-6)
      expectNoCalcFailed(session, mark, 'scenario 8')
    })
  }, 120_000)

  test('scenario 9: vine column climbs to top platform (allowVines)', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const player = session.bot.username
      const arena = vineColumnArena(server, player)
      await prepareStart(session.bot, arena.start)
      await waitBlocks(session.bot, [
        [0, 100, 4, 'vine'],
        [0, 104, 4, 'vine'],
        [0, 100, 5, 'stone'],
        [0, 104, 5, 'stone'],
        [0, FLOOR_Y, 0, 'stone']
      ])
      await waitForEmptyInventory(session.bot)
      setSettings(session, { allowVines: true, allowBreak: false })

      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(0, 105, 6))
      await waitForGoalReached(session, arena.goal, mark, {
        timeoutMs: 45_000,
        label: 'scenario 9 vine'
      })
      assertAtGoal(session, arena.goal, 'scenario 9 vine')
      expect(session.bot.health).toBeGreaterThan(0)
      await waitForEmptyInventory(session.bot)

      const vineHeights = new Set<number>()
      for (const sample of session.samples.slice(mark.samples)) {
        if (Math.floor(sample.x) === 0 && Math.floor(sample.z) === 4) {
          vineHeights.add(Math.floor(sample.y + 0.1251))
        }
      }
      expect(Math.max(...vineHeights)).toBeGreaterThanOrEqual(104)

      for (let y = 100; y <= 104; y++) {
        expectBlock(session, 0, y, 4, 'vine', 'scenario 9 vine intact')
      }
      for (let x = -2; x <= 2; x++) {
        for (let z = 5; z <= 8; z++) {
          expectBlock(session, x, 104, z, 'stone', 'scenario 9 platform intact')
        }
      }
      expect(minSampleY(session, mark)).toBeGreaterThanOrEqual(100 - 1e-6)
      expectNoCalcFailed(session, mark, 'scenario 9')
    })
  }, 120_000)

  test('scenario 10: dig through wall with iron pickaxe', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const player = session.bot.username
      const arena = digThroughWallArena(server, player)
      await prepareStart(session.bot, arena.start)
      await waitBlocks(session.bot, [
        [0, 100, 5, 'stone'],
        [0, 101, 5, 'stone'],
        [0, 102, 5, 'stone'],
        [-4, 100, 5, 'stone'],
        [24, 102, 5, 'stone'],
        [0, FLOOR_Y, 10, 'stone']
      ])
      await waitForItemCount(session.bot, 'iron_pickaxe', 1)
      setSettings(session, { allowBreak: true })

      const pickBefore = findItem(session.bot, 'iron_pickaxe')
      const durabilityBefore = (pickBefore?.durabilityUsed as number | null | undefined) ?? 0
      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(0, 100, 10))
      await waitForGoalReached(session, arena.goal, mark, {
        timeoutMs: 60_000,
        label: 'scenario 10 dig through'
      })
      assertAtGoal(session, arena.goal, 'scenario 10 dig through')
      expect(session.bot.health).toBeGreaterThan(0)

      // An opening of at least 2 wall blocks: some column x with feet+head air.
      let openingColumn: number | null = null
      let broken = 0
      for (let x = -4; x <= 24; x++) {
        const feet = blockNameAt(session, x, 100, 5)
        const head = blockNameAt(session, x, 101, 5)
        const above = blockNameAt(session, x, 102, 5)
        if (feet === 'air' && head === 'air') openingColumn = x
        if (feet !== 'stone') broken++
        if (head !== 'stone') broken++
        if (above !== 'stone') broken++
      }
      expect(openingColumn).not.toBeNull()
      expect(broken).toBeGreaterThanOrEqual(2)
      expect(broken).toBeLessThan(20) // whole wall not needlessly stripped

      // Far ends of the wall remain stone.
      for (const x of [-4, 24]) {
        for (let y = 100; y <= 102; y++) {
          expectBlock(session, x, y, 5, 'stone', 'scenario 10 far wall intact')
        }
      }

      // Pickaxe durability decreased.
      const pickAfter = findItem(session.bot, 'iron_pickaxe')
      expect(pickAfter).not.toBeNull()
      const durabilityAfter = (pickAfter?.durabilityUsed as number | null | undefined) ?? 0
      expect(durabilityAfter).toBeGreaterThan(durabilityBefore)
      expect(minSampleY(session, mark)).toBeGreaterThanOrEqual(100 - 1e-6)
      expectNoCalcFailed(session, mark, 'scenario 10')
    })
  }, 120_000)

  test('scenario 11: bridge place fills the 6-column gap with dirt', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const player = session.bot.username
      const arena = bridgePlaceArena(server, player)
      await prepareStart(session.bot, arena.start)
      await waitBlocks(session.bot, [
        [0, FLOOR_Y, 1, 'air'],
        [0, FLOOR_Y, 6, 'air'],
        [0, FLOOR_Y, 7, 'stone'],
        [0, FLOOR_Y, 10, 'stone'],
        [0, FLOOR_Y, 0, 'stone']
      ])
      await waitForItemCount(session.bot, 'dirt', 64)
      setSettings(session, { allowPlace: true, allowParkour: false, allowBreak: false })

      const dirtBefore = countItem(session.bot, 'dirt')
      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(0, 100, 10))
      await waitForGoalReached(session, arena.goal, mark, {
        timeoutMs: 60_000,
        label: 'scenario 11 bridge place'
      })
      assertAtGoal(session, arena.goal, 'scenario 11 bridge place')
      expect(session.bot.health).toBeGreaterThan(0)

      // Each gap column has a dirt block at y=99 connecting start to landing.
      let placedInGap = 0
      for (let z = 1; z <= 6; z++) {
        expectBlock(session, 0, FLOOR_Y, z, 'dirt', 'scenario 11 bridge column')
        for (let x = -4; x <= 24; x++) {
          if (blockNameAt(session, x, FLOOR_Y, z) === 'dirt') placedInGap++
        }
      }
      const dirtAfter = countItem(session.bot, 'dirt')
      expect(placedInGap).toBeGreaterThanOrEqual(6)
      expect(dirtBefore - dirtAfter).toBe(placedInGap)

      // Landing platform intact; outer gap columns stay air.
      for (let z = 7; z <= 12; z++) {
        for (let x = -4; x <= 24; x++) {
          expectBlock(session, x, FLOOR_Y, z, 'stone', 'scenario 11 landing intact')
        }
      }
      for (const x of [-4, 24]) {
        for (let z = 1; z <= 6; z++) {
          expectBlock(session, x, FLOOR_Y, z, 'air', 'scenario 11 outer gap stays air')
        }
      }
      expect(minSampleY(session, mark)).toBeGreaterThanOrEqual(100 - 1e-6)
      expectNoCalcFailed(session, mark, 'scenario 11')
    })
  }, 120_000)

  test('scenario 12: safe 4-block drop onto landing floor', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const player = session.bot.username
      const arena = safeDropArena(server, player)
      await prepareStart(session.bot, arena.start)
      await waitBlocks(session.bot, [
        [0, FLOOR_Y, 0, 'stone'],
        [0, 95, 8, 'stone'],
        [0, FLOOR_Y, 1, 'air']
      ])
      await waitForEmptyInventory(session.bot)
      setSettings(session, {
        maxFallHeightNoWater: arena.requiredSettings.maxFallHeightNoWater,
        allowBreak: false
      })

      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(
        new GoalBlock(arena.goal.x, arena.goal.y, arena.goal.z)
      )
      await waitForGoalReached(session, arena.goal, mark, {
        timeoutMs: 45_000,
        label: 'scenario 12 safe drop'
      })
      assertAtGoal(session, arena.goal, 'scenario 12 safe drop')
      expect(session.bot.health).toBeGreaterThan(0)
      expect(minSampleY(session, mark)).toBeGreaterThanOrEqual(95 - 1e-6)

      // Fall traversed from y=100 to y=96 without water or placed blocks.
      const samples = session.samples.slice(mark.samples)
      expect(samples.some(p => p.y >= 99.9)).toBe(true)
      for (let x = -1; x <= 1; x++) {
        for (let y = 94; y <= 100; y++) {
          for (let z = 0; z <= 10; z++) {
            const name = blockNameAt(session, x, y, z)
            if (name !== 'air' && name !== 'stone') {
              throw new Error(`scenario 12 unexpected block '${name}' at (${x},${y},${z})`)
            }
          }
        }
      }
      await waitForEmptyInventory(session.bot)
      expectNoCalcFailed(session, mark, 'scenario 12')
    })
  }, 120_000)

  test('scenario 13: water bucket drop lands safely with water placed', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const player = session.bot.username
      const arena = waterBucketDropArena(server, player)
      await prepareStart(session.bot, arena.start)
      await waitBlocks(session.bot, [
        [0, FLOOR_Y, 0, 'stone'],
        [0, 94, 8, 'stone'],
        [0, FLOOR_Y, 1, 'air']
      ])
      await waitForItemCount(session.bot, 'water_bucket', 1)
      setSettings(session, {
        maxFallHeightNoWater: 3,
        maxFallHeightBucket: 20,
        allowWaterBucketFall: true
      })

      const waterSeen = new Set<string>()
      const bucketStates = new Set<string>()
      const initialHealth = session.bot.health
      let minHealth = initialHealth
      expect(initialHealth).toBe(20)
      let observing = true
      session.baritone.getGameEventHandler().registerEventListener({
        onTick: () => {
          if (!observing) return
          minHealth = Math.min(minHealth, session.bot.health)
          const wb = countItem(session.bot, 'water_bucket')
          const bu = countItem(session.bot, 'bucket')
          bucketStates.add(`wb${wb}/bu${bu}`)
          for (let x = -2; x <= 2; x++) {
            for (let y = 94; y <= 97; y++) {
              for (let z = 0; z <= 10; z++) {
                if (blockNameAt(session, x, y, z) === 'water') waterSeen.add(`(${x},${y},${z})`)
              }
            }
          }
        }
      })
      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(
        new GoalBlock(arena.goal.x, arena.goal.y, arena.goal.z)
      )
      await waitForGoalReached(session, arena.goal, mark, {
        timeoutMs: 60_000,
        label: 'scenario 13 water bucket drop'
      })
      observing = false
      assertAtGoal(session, arena.goal, 'scenario 13 water bucket drop')
      // landing damage avoided: full health throughout the drop (no fall damage ticks)
      expect(minHealth).toBe(20)
      expect(session.bot.health).toBe(20)
      expect(minSampleY(session, mark)).toBeGreaterThanOrEqual(95 - 1e-6)

      // Water block observed at/around the landing column during the drop (the drop starts at
      // z=1, so the first landing column is (0,95,1)).
      const water: string[] = []
      for (let x = -2; x <= 2; x++) {
        for (let y = 94; y <= 97; y++) {
          for (let z = 6; z <= 10; z++) {
            if (blockNameAt(session, x, y, z) === 'water') water.push(`(${x},${y},${z})`)
          }
        }
      }
      console.log(`[scenario 13] finalWater=[${water.join(' ')}] seen=[${[...waterSeen].join(' ')}] buckets=[${[...bucketStates].join(',')}] health=${session.bot.health}`)
      expect(waterSeen.size).toBeGreaterThan(0)
      // Water bucket was consumed (empty bucket empties the slot) when the water was placed.
      expect(bucketStates.has('wb0/bu1')).toBe(true)
      // Upstream MovementFall then picks the placed water source back up on landing
      // (MovementFall.java lines 128-141: empty bucket + BucketPickup source + vy >= 0), so the
      // water_bucket returns to the inventory and the transient water drains away.
      expect(bucketStates.has('wb1/bu0')).toBe(true)
      expect(countItem(session.bot, 'water_bucket')).toBe(1)
      expect(minSampleY(session, mark)).toBeGreaterThanOrEqual(95 - 1e-6)
      expectNoCalcFailed(session, mark, 'scenario 13')
    })
  }, 120_000)

  test('scenario 15: goto command entry, relative coordinates and logs', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const player = session.bot.username
      const arena = clearArena(server, player)
      await prepareStart(session.bot, arena.start)
      await waitBlocks(session.bot, [
        [0, FLOOR_Y, 12, 'stone'],
        [0, FLOOR_Y, 0, 'stone']
      ])

      const mark1 = markSession(session)
      const command = session.baritone.getCommandManager().execute('goto 0 100 12')
      expect(command).not.toBeNull()
      expect(command?.getNames()).toContain('goto')
      expect(session.logs.slice(mark1.logs).some(l => l.message === 'Going to: GoalBlock{x=0,y=100,z=12}')).toBe(true)
      await waitForGoalReached(session, { x: 0, y: 100, z: 12 }, mark1, {
        timeoutMs: 30_000,
        label: 'scenario 15 goto'
      })
      assertAtGoal(session, { x: 0, y: 100, z: 12 }, 'scenario 15 goto')
      const errorLogs = session.logs.slice(mark1.logs).filter(l => l.level === 'error')
      expect(errorLogs).toEqual([])

      // Relative coordinates resolve from current feet (0,100,12) -> (0,100,0).
      const mark2 = markSession(session)
      const relative = session.baritone.getCommandManager().execute('goto ~ ~ ~-12')
      expect(relative).not.toBeNull()
      expect(session.logs.slice(mark2.logs).some(l => l.message === 'Going to: GoalBlock{x=0,y=100,z=0}')).toBe(true)
      await waitForGoalReached(session, { x: 0, y: 100, z: 0 }, mark2, {
        timeoutMs: 30_000,
        label: 'scenario 15 relative goto'
      })
      assertAtGoal(session, { x: 0, y: 100, z: 0 }, 'scenario 15 relative goto')
      expect(session.logs.slice(mark2.logs).filter(l => l.level === 'error')).toEqual([])
    })
  })

  test('scenario 15b: #goto via bot.chat with plugin chatControl enabled', async () => {
    await withBaritoneSession(server, { chatControl: true }, async (session) => {
      const player = session.bot.username
      const arena = clearArena(server, player)
      await prepareStart(session.bot, arena.start)
      await waitBlocks(session.bot, [
        [0, FLOOR_Y, 12, 'stone'],
        [0, FLOOR_Y, 0, 'stone']
      ])

      const mark = markSession(session)
      session.bot.chat('#goto 0 100 12')
      await waitFor(
        () => session.logs.slice(mark.logs).some(l => l.message === 'Going to: GoalBlock{x=0,y=100,z=12}'),
        5000,
        50
      )
      await waitForGoalReached(session, { x: 0, y: 100, z: 12 }, mark, {
        timeoutMs: 30_000,
        label: 'scenario 15b chat goto'
      })
      assertAtGoal(session, { x: 0, y: 100, z: 12 }, 'scenario 15b chat goto')
      expect(session.logs.slice(mark.logs).filter(l => l.level === 'error')).toEqual([])
    })
  })

  test('scenario 16: settings persistence through set/save/load and a fresh plugin instance', async () => {
    const dataDir = makeTempDataDir('baritone-settings-')
    try {
      const first = await startSession(server, { dataDir, cleanupDataDir: false })
      try {
        const setMark = markSession(first)
        const command = first.baritone.getCommandManager().execute('set allowParkour true')
        expect(command?.getNames()).toContain('set')
        expect(first.baritone.settings().allowParkour.value).toBe(true)
        expect(first.logs.slice(setMark.logs).some(l => l.message.includes('Successfully set allowParkour to true'))).toBe(true)

        const saveMark = markSession(first)
        first.baritone.getCommandManager().execute('set save')
        expect(first.logs.slice(saveMark.logs).some(l => l.message === 'Settings saved')).toBe(true)

        const settingsPath = join(dataDir, 'settings.txt')
        expect(existsSync(settingsPath)).toBe(true)
        const contents = readFileSync(settingsPath, 'utf8')
        const lines = contents.split(/\r?\n/).filter(line => line.trim().length > 0)
        expect(lines).toEqual(['allowParkour true'])
        expect(contents).not.toContain('allowBreak')
        expect(contents).not.toContain('allowSprint')
        expect(contents).not.toContain('maxFallHeightNoWater')

        // Mutate in memory without saving, then reload from disk.
        first.baritone.settings().allowParkour.value = false
        expect(first.baritone.settings().allowParkour.value).toBe(false)
        const loadMark = markSession(first)
        first.baritone.getCommandManager().execute('set load')
        expect(first.logs.slice(loadMark.logs).some(l => l.message === 'Settings reloaded from settings.txt')).toBe(true)
        expect(first.baritone.settings().allowParkour.value).toBe(true)
        expect(first.baritone.settings().allowParkourPlace.value).toBe(false)
        expect(first.baritone.settings().allowBreak.value).toBe(true)
        expect(first.baritone.settings().maxFallHeightNoWater.value).toBe(3)
      } finally {
        await closeSession(first)
      }

      // Fresh plugin instance with the same dataDir reads the saved value.
      const second = await startSession(server, { dataDir, cleanupDataDir: true })
      try {
        expect(second.baritone.settings().allowParkour.value).toBe(true)
        expect(second.baritone.settings().allowParkourPlace.value).toBe(false)
        expect(second.baritone.settings().allowBreak.value).toBe(true)
        expect(second.baritone.settings().maxFallHeightNoWater.value).toBe(3)
        expect(second.logs.some(l => l.message.includes('Unable to parse line'))).toBe(false)
        expect(second.logs.some(l => l.message.includes('Invalid syntax'))).toBe(false)
      } finally {
        await closeSession(second)
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true })
    }
  })

  test('scenario 17: changing goal mid-path reaches the new goal B', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const player = session.bot.username
      const arena = clearArena(server, player)
      await prepareStart(session.bot, arena.start)
      await waitBlocks(session.bot, [
        [0, FLOOR_Y, 20, 'stone'],
        [12, FLOOR_Y, 12, 'stone']
      ])

      const markA = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(0, 100, 20))
      await waitFor(
        () => {
          const p = session.bot.entity.position
          return session.baritone.getPathingBehavior().isPathing() &&
            Math.hypot(p.x - arena.start.x, p.z - arena.start.z) > 2.2
        },
        15_000,
        50
      )

      const markB = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(12, 100, 12))
      await waitForGoalReached(session, { x: 12, y: 100, z: 12 }, markB, {
        timeoutMs: 30_000,
        label: 'scenario 17 goal B'
      })
      assertAtGoal(session, { x: 12, y: 100, z: 12 }, 'scenario 17 goal B')

      // Does not continue to old goal A after reaching B.
      await sleep(1200)
      const p = session.bot.entity.position
      expect(Math.hypot(p.x - 12.5, p.z - 12.5)).toBeLessThan(1.5)
      expect(feetBlock(session.bot).z).toBeLessThan(19)
      expect(minSampleY(session, markA)).toBeGreaterThanOrEqual(100 - 1e-6)
      expectNoCalcFailed(session, markB, 'scenario 17')
    })
  }, 120_000)

  test('scenario 18: cancel mid-path stops and accepts the next goal', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const player = session.bot.username
      const arena = clearArena(server, player)
      await prepareStart(session.bot, arena.start)
      await waitBlocks(session.bot, [
        [0, FLOOR_Y, 20, 'stone'],
        [0, FLOOR_Y, 0, 'stone']
      ])

      const markRun = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(0, 100, 20))
      await waitFor(
        () => {
          const p = session.bot.entity.position
          return session.baritone.getPathingBehavior().isPathing() && p.z > 2.2 && p.z < 18
        },
        15_000,
        50
      )

      const cancelMark = markSession(session)
      const command = session.baritone.getCommandManager().execute('cancel')
      expect(command).not.toBeNull()
      expect(session.logs.slice(cancelMark.logs).some(l => l.message === 'ok canceled')).toBe(true)

      await waitFor(() => !session.baritone.getPathingBehavior().isPathing(), 3000, 50)
      expect(session.baritone.getPathingBehavior().getCurrent()).toBeNull()
      await waitFor(() => Math.hypot(session.bot.entity.velocity.x, session.bot.entity.velocity.z) < 0.03, 3000, 50)
      const stoppedAt = session.bot.entity.position.clone()
      await sleep(400)
      expect(session.bot.entity.position.distanceTo(stoppedAt)).toBeLessThan(0.1)
      expect(feetBlock(session.bot).z).toBeLessThan(19)
      expect(session.events.slice(markRun.events)).not.toContain(PathEvent.AT_GOAL)

      const recoveryMark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(0, 100, 0))
      await waitForGoalReached(session, { x: 0, y: 100, z: 0 }, recoveryMark, {
        timeoutMs: 30_000,
        label: 'scenario 18 recovery'
      })
      assertAtGoal(session, { x: 0, y: 100, z: 0 }, 'scenario 18 recovery')
      expectNoCalcFailed(session, recoveryMark, 'scenario 18 recovery')
    })
  }, 120_000)

  test('scenario 19: forcecancel mid-path clears worker state and accepts the next goal', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const player = session.bot.username
      const arena = clearArena(server, player)
      await prepareStart(session.bot, arena.start)
      await waitBlocks(session.bot, [
        [0, FLOOR_Y, 20, 'stone'],
        [0, FLOOR_Y, 0, 'stone']
      ])

      const markRun = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(0, 100, 20))
      await waitFor(
        () => {
          const p = session.bot.entity.position
          return session.baritone.getPathingBehavior().isPathing() && p.z > 2.2 && p.z < 18
        },
        15_000,
        50
      )

      const forceMark = markSession(session)
      const command = session.baritone.getCommandManager().execute('forcecancel')
      expect(command).not.toBeNull()
      expect(session.logs.slice(forceMark.logs).some(l => l.message === 'ok force canceled')).toBe(true)
      expect(session.baritone.getPathingBehavior().isPathing()).toBe(false)
      expect(session.baritone.getPathingBehavior().getInProgress()).toBeNull()
      expect(session.baritone.getPathingBehavior().getCurrent()).toBeNull()

      await waitFor(() => Math.hypot(session.bot.entity.velocity.x, session.bot.entity.velocity.z) < 0.03, 3000, 50)
      const stoppedAt = session.bot.entity.position.clone()
      await sleep(400)
      expect(session.bot.entity.position.distanceTo(stoppedAt)).toBeLessThan(0.1)
      expect(feetBlock(session.bot).z).toBeLessThan(19)
      expect(session.events.slice(markRun.events)).not.toContain(PathEvent.AT_GOAL)

      const recoveryMark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(0, 100, 0))
      await waitForGoalReached(session, { x: 0, y: 100, z: 0 }, recoveryMark, {
        timeoutMs: 30_000,
        label: 'scenario 19 recovery'
      })
      assertAtGoal(session, { x: 0, y: 100, z: 0 }, 'scenario 19 recovery')
      expect(session.baritone.getPathingBehavior().getCurrent()).toBeNull()
      expectNoCalcFailed(session, recoveryMark, 'scenario 19 recovery')
    })
  }, 120_000)
})
