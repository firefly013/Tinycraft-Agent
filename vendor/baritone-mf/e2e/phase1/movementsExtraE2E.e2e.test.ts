// Extended real-server E2E coverage for movement/physics edge cases not exercised by the Phase 1
// scenarios: flat diagonal movement, downward shaft mining, bottom slab walkway, wooden door
// opening via right-click, soul sand and ice strips, and falling into a deep water pool.

import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { Vec3 } from 'vec3'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import { ServerHarness } from '../harness/server'
import {
  FLOOR_Y,
  STAND_Y,
  assertNoCalcFailed,
  assertNoUnhandled,
  blockNameAt,
  blockPropsAt,
  describeBot,
  prepareArena
} from './extendedHelpers'
import { giveItems } from './builderE2EHelpers'
import {
  assertAtGoal,
  markSession,
  setSettings,
  waitForGoalReached,
  waitForItemCount,
  withBaritoneSession
} from './support'
import { waitForBlockName } from './waiters'

describe('extra movement and physics E2E (real 1.21.4 server)', () => {
  let server: ServerHarness

  beforeAll(async () => {
    server = await ServerHarness.start({ version: '1.21.4' })
  }, 180_000)

  afterAll(async () => {
    await server.stop()
  })

  test('diagonal flat goal walks diagonally across an open floor', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot)
      const goal = { x: 8, y: STAND_Y, z: 8 }
      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(goal.x, goal.y, goal.z))
      await waitForGoalReached(session, goal, mark, { timeoutMs: 25_000, label: 'diagonal goal' })
      assertAtGoal(session, goal, 'diagonal arrival')
      // Floor intact and the walked path stayed on the arena surface.
      for (const [x, z] of [[4, 4], [8, 8], [2, 2], [6, 6]] as const) {
        expect(blockNameAt(bot, new Vec3(x, FLOOR_Y, z))).toBe('stone')
      }
      expect(session.samples.slice(mark.samples).some(s => s.x > 0 && s.z > 0)).toBe(true)
      assertNoCalcFailed(session, mark, 'diagonal')
      assertNoUnhandled(session, mark, 'diagonal')
    })
  }, 45_000)

  test('downward goal digs a straight 4-block shaft and lands on the platform floor', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot)
      // Thick stone platform under the start so the 4-block shaft stays inside the arena.
      server.sendCommand(`fill -2 94 -2 2 98 2 stone`)
      await waitForBlockName(bot, new Vec3(0, 94, 0), 'stone')
      await waitForBlockName(bot, new Vec3(0, FLOOR_Y, 0), 'stone')
      await giveItems(server, bot, [['iron_pickaxe', 1]])
      await waitForItemCount(bot, 'iron_pickaxe', 1)

      const goal = { x: 0, y: STAND_Y - 4, z: 0 }
      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(goal.x, goal.y, goal.z))
      try {
        await waitForGoalReached(session, goal, mark, { timeoutMs: 35_000, label: 'downward shaft' })
      } catch (error) {
        const shaft = [99, 98, 97, 96, 95].map(y => `${y}:${blockNameAt(bot, new Vec3(0, y, 0))}`).join(',')
        throw new Error(`downward shaft failed: shaft=${shaft} ${describeBot(session)}`, { cause: error })
      }
      assertAtGoal(session, goal, 'downward arrival')
      for (let y = STAND_Y - 1; y >= goal.y; y--) {
        expect(blockNameAt(bot, new Vec3(0, y, 0))).toBe('air')
      }
      expect(blockNameAt(bot, new Vec3(0, goal.y - 1, 0))).toBe('stone')
      expect(bot.health).toBeGreaterThan(0)
      assertNoCalcFailed(session, mark, 'downward shaft')
      assertNoUnhandled(session, mark, 'downward shaft')
    })
  }, 60_000)

  test('bottom slab walkway is traversed by stepping up onto the half blocks', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot)
      // Full-width 8-block-deep bottom slab strip across the arena at y=100.
      server.sendCommand(`fill -4 ${STAND_Y} 1 24 ${STAND_Y} 8 smooth_stone_slab[type=bottom]`)
      await waitForBlockName(bot, new Vec3(0, STAND_Y, 1), 'smooth_stone_slab')
      await waitForBlockName(bot, new Vec3(0, STAND_Y, 8), 'smooth_stone_slab')
      expect(blockPropsAt(bot, new Vec3(0, STAND_Y, 1)).type).toBe('bottom')

      const goal = { x: 0, y: STAND_Y, z: 12 }
      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(goal.x, goal.y, goal.z))
      try {
        await waitForGoalReached(session, goal, mark, { timeoutMs: 35_000, label: 'slab walkway' })
      } catch (error) {
        const strip = Array.from({ length: 8 }, (_, i) =>
          blockNameAt(bot, new Vec3(0, STAND_Y, i + 1))).join(',')
        throw new Error(`slab walkway failed: strip=${strip} ${describeBot(session)}`, { cause: error })
      }
      assertAtGoal(session, goal, 'slab walkway arrival')
      for (let z = 1; z <= 8; z++) {
        expect(blockNameAt(bot, new Vec3(0, STAND_Y, z))).toBe('smooth_stone_slab')
        expect(blockNameAt(bot, new Vec3(0, FLOOR_Y, z))).toBe('stone')
      }
      // While crossing, the bot's feet rise above the floor (slab top is 0.5 higher).
      const maxY = Math.max(...session.samples.slice(mark.samples).map(s => s.y))
      expect(maxY).toBeGreaterThan(STAND_Y + 0.3)
      expect(bot.health).toBeGreaterThan(0)
      assertNoCalcFailed(session, mark, 'slab walkway')
      assertNoUnhandled(session, mark, 'slab walkway')
    })
  }, 60_000)

  test('closed wooden door in a full-width wall is opened by right-click and crossed', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot)
      server.sendCommand(`fill -4 ${STAND_Y} 5 24 ${STAND_Y + 1} 5 stone`)
      server.sendCommand(`setblock 0 ${STAND_Y} 5 oak_door[facing=north,half=lower,hinge=left,open=false,powered=false]`)
      server.sendCommand(`setblock 0 ${STAND_Y + 1} 5 oak_door[facing=north,half=upper,hinge=left,open=false,powered=false]`)
      await waitForBlockName(bot, new Vec3(0, STAND_Y, 5), 'oak_door')
      await waitForBlockName(bot, new Vec3(0, STAND_Y + 1, 5), 'oak_door')
      expect(blockPropsAt(bot, new Vec3(0, STAND_Y, 5)).open).toBe(false)
      setSettings(session, { allowBreak: false, allowPlace: false, allowParkour: false })

      const goal = { x: 0, y: STAND_Y, z: 10 }
      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(goal.x, goal.y, goal.z))
      try {
        await waitForGoalReached(session, goal, mark, { timeoutMs: 35_000, label: 'door wall' })
      } catch (error) {
        const lower = blockPropsAt(bot, new Vec3(0, STAND_Y, 5))
        throw new Error(`door wall failed: doorOpen=${String(lower.open)} ${describeBot(session)}`, { cause: error })
      }
      assertAtGoal(session, goal, 'door arrival')
      expect(blockPropsAt(bot, new Vec3(0, STAND_Y, 5)).open).toBe(true)
      expect(blockNameAt(bot, new Vec3(1, STAND_Y, 5))).toBe('stone')
      expect(blockNameAt(bot, new Vec3(-1, STAND_Y + 1, 5))).toBe('stone')
      expect(blockNameAt(bot, new Vec3(0, FLOOR_Y, 5))).toBe('stone')
      assertNoCalcFailed(session, mark, 'door wall')
      assertNoUnhandled(session, mark, 'door wall')
    })
  }, 60_000)

  test('closed oak fence gate in a wall is opened by right-click and crossed', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot)
      server.sendCommand(`fill -4 ${STAND_Y} 5 24 ${STAND_Y + 1} 5 stone`)
      server.sendCommand(`setblock 0 ${STAND_Y} 5 air`)
      // Fence gate collision is 1.5 blocks tall, so clear the cell above the gate too.
      server.sendCommand(`setblock 0 ${STAND_Y + 1} 5 air`)
      server.sendCommand(`setblock 0 ${STAND_Y} 5 oak_fence_gate[facing=north,open=false]`)
      await waitForBlockName(bot, new Vec3(0, STAND_Y, 5), 'oak_fence_gate')
      expect(blockPropsAt(bot, new Vec3(0, STAND_Y, 5)).open).toBe(false)
      setSettings(session, { allowBreak: false, allowPlace: false, allowParkour: false })

      const goal = { x: 0, y: STAND_Y, z: 10 }
      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(goal.x, goal.y, goal.z))
      try {
        await waitForGoalReached(session, goal, mark, { timeoutMs: 35_000, label: 'fence gate wall' })
      } catch (error) {
        const gate = blockPropsAt(bot, new Vec3(0, STAND_Y, 5))
        throw new Error(`fence gate wall failed: gateOpen=${String(gate.open)} ${describeBot(session)}`, { cause: error })
      }
      assertAtGoal(session, goal, 'fence gate arrival')
      expect(blockPropsAt(bot, new Vec3(0, STAND_Y, 5)).open).toBe(true)
      expect(blockNameAt(bot, new Vec3(1, STAND_Y, 5))).toBe('stone')
      expect(blockNameAt(bot, new Vec3(-1, STAND_Y + 1, 5))).toBe('stone')
      expect(blockNameAt(bot, new Vec3(0, FLOOR_Y, 5))).toBe('stone')
      assertNoCalcFailed(session, mark, 'fence gate wall')
      assertNoUnhandled(session, mark, 'fence gate wall')
    })
  }, 60_000)

  test('soul sand strip is traversed without getting stuck', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot)
      server.sendCommand(`fill -4 ${FLOOR_Y} 1 24 ${FLOOR_Y} 8 soul_sand`)
      await waitForBlockName(bot, new Vec3(0, FLOOR_Y, 1), 'soul_sand')
      await waitForBlockName(bot, new Vec3(0, FLOOR_Y, 8), 'soul_sand')

      const goal = { x: 0, y: STAND_Y, z: 12 }
      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(goal.x, goal.y, goal.z))
      try {
        await waitForGoalReached(session, goal, mark, { timeoutMs: 35_000, label: 'soul sand strip' })
      } catch (error) {
        throw new Error(`soul sand strip failed: ${describeBot(session)}`, { cause: error })
      }
      assertAtGoal(session, goal, 'soul sand arrival')
      for (let z = 1; z <= 8; z++) {
        expect(blockNameAt(bot, new Vec3(0, FLOOR_Y, z))).toBe('soul_sand')
      }
      expect(bot.health).toBeGreaterThan(0)
      assertNoCalcFailed(session, mark, 'soul sand')
      assertNoUnhandled(session, mark, 'soul sand')
    })
  }, 60_000)

  test('ice strip is crossed by sprint-sliding without overshooting the goal', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot)
      server.sendCommand(`fill -4 ${FLOOR_Y} 1 24 ${FLOOR_Y} 8 ice`)
      await waitForBlockName(bot, new Vec3(0, FLOOR_Y, 1), 'ice')
      await waitForBlockName(bot, new Vec3(0, FLOOR_Y, 8), 'ice')

      const goal = { x: 0, y: STAND_Y, z: 12 }
      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(goal.x, goal.y, goal.z))
      try {
        await waitForGoalReached(session, goal, mark, { timeoutMs: 35_000, label: 'ice strip' })
      } catch (error) {
        throw new Error(`ice strip failed: ${describeBot(session)}`, { cause: error })
      }
      assertAtGoal(session, goal, 'ice arrival')
      for (let z = 1; z <= 8; z++) {
        expect(blockNameAt(bot, new Vec3(0, FLOOR_Y, z))).toBe('ice')
      }
      expect(bot.health).toBeGreaterThan(0)
      assertNoCalcFailed(session, mark, 'ice strip')
      assertNoUnhandled(session, mark, 'ice strip')
    })
  }, 60_000)

  test('falls off a ledge into a deep water pool and walks out onto the lower shore', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot)
      // Upper ledge floor y=99 exists for z<=0. Remove it for z=1..4 so the only route is a
      // 6-block fall into a 3-deep still pool at y=91..93 (water surface y=94). The pool is
      // fully walled (solid block under the ledge at z=0, side walls at x=-4/24, and a solid
      // shore block from y=90..93 for z=5..12 whose top surface y=94 is level with the water
      // surface), so the water does not flow and stays a valid still-water drop.
      server.sendCommand(`fill -4 ${FLOOR_Y} 1 24 ${FLOOR_Y} 4 air`)
      server.sendCommand(`fill -4 90 1 24 90 4 stone`)
      server.sendCommand(`fill -4 91 0 24 93 0 stone`)
      server.sendCommand(`fill -4 91 1 -4 93 4 stone`)
      server.sendCommand(`fill 24 91 1 24 93 4 stone`)
      server.sendCommand(`fill -3 91 1 23 93 4 water`)
      server.sendCommand(`fill -4 90 5 24 93 12 stone`)
      await waitForBlockName(bot, new Vec3(0, 91, 2), 'water')
      await waitForBlockName(bot, new Vec3(0, 93, 8), 'stone')

      const goal = { x: 0, y: 94, z: 8 }
      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(goal.x, goal.y, goal.z))
      try {
        await waitForGoalReached(session, goal, mark, { timeoutMs: 35_000, label: 'water fall' })
      } catch (error) {
        const water = blockNameAt(bot, new Vec3(0, 91, 2))
        const samples = session.samples.slice(mark.samples).filter(s => s.z > 0.5 && s.z < 4.5)
        throw new Error(
          `water fall failed: water=${water} poolSamples=${JSON.stringify(samples.slice(0, 6))} ${describeBot(session)}`,
          { cause: error }
        )
      }
      assertAtGoal(session, goal, 'water fall arrival')
      expect(bot.health).toBe(20)
      // The bot actually passed through the pool cells (z 1..4, y 91..94) on the way down.
      const poolSamples = session.samples.slice(mark.samples).filter(s =>
        s.z > 0.5 && s.z < 4.5 && s.x > -0.5 && s.x < 1.5 && s.y > 90.5 && s.y < 96)
      expect(poolSamples.length).toBeGreaterThan(0)
      expect(poolSamples.some(s => s.isInWater || s.isSwimming)).toBe(true)
      for (let z = 1; z <= 4; z++) {
        for (let y = 91; y <= 93; y++) {
          expect(blockNameAt(bot, new Vec3(0, y, z))).toBe('water')
        }
      }
      expect(blockNameAt(bot, new Vec3(0, 93, 8))).toBe('stone')
      assertNoCalcFailed(session, mark, 'water fall')
      assertNoUnhandled(session, mark, 'water fall')
    })
  }, 60_000)
})
