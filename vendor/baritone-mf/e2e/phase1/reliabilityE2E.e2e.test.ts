// Real-server reliability scenarios: player death/respawn with a DEATH waypoint, an obstacle
// placed mid-path forcing a replan, and rapid goal switching ending in a stable arrival.

import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import { PathEvent } from '../../src/api/event/events/PathEvent'
import { ServerHarness } from '../harness/server'
import {
  STAND_Y,
  assertNoCalcFailed,
  assertNoUnhandled,
  blockNameAt,
  describeBot,
  prepareArena,
  sleep,
  waitForIdle,
  waitForLog,
  waitUntilStill
} from './extendedHelpers'
import {
  assertAtGoal,
  markSession,
  setSettings,
  waitForGoalReached,
  withBaritoneSession
} from './support'
import {
  isWithinBlock,
  waitFor,
  waitForBlockName,
  waitForChunksAround,
  waitUntilGrounded
} from './waiters'

function feetPos (bot: Bot): { x: number, y: number, z: number } {
  const p = bot.entity.position
  return { x: Math.floor(p.x), y: Math.floor(p.y + 0.1251), z: Math.floor(p.z) }
}

describe('reliability E2E (real 1.21.4 server)', () => {
  let server: ServerHarness

  beforeAll(async () => {
    server = await ServerHarness.start({ version: '1.21.4' })
  }, 180_000)

  afterAll(async () => {
    await server.stop()
  })

  test('death saves a DEATH waypoint, cancels/clears the path and accepts a new goal after respawn', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot, { clearEntities: true })
      const cm = session.baritone.getCommandManager()
      const pb = session.baritone.getPathingBehavior()
      const cgp = session.baritone.getCustomGoalProcess()

      let deathFeet: { x: number, y: number, z: number } | null = null
      const diedPromise = new Promise<void>((resolve) => {
        bot.once('death', () => {
          deathFeet = feetPos(bot)
          resolve()
        })
      })
      const respawnedPromise = new Promise<void>((resolve) => {
        bot.once('spawn', () => resolve())
      })

      const mark = markSession(session)
      cgp.setGoalAndPath(new GoalBlock(0, STAND_Y, 20))
      await waitFor(() => pb.isPathing() && bot.entity.position.z > 2, 15_000)
      server.sendCommand(`kill ${bot.username}`)

      try {
        await Promise.race([
          diedPromise,
          sleep(10_000).then(() => { throw new Error(`bot did not die: ${describeBot(session)}`) })
        ])
        await Promise.race([
          respawnedPromise,
          sleep(15_000).then(() => { throw new Error(`bot did not respawn: ${describeBot(session)}`) })
        ])
      } catch (error) {
        throw new Error(`death/respawn failed: ${(error as Error).message} logs=[${session.logs
          .slice(mark.logs).map(l => l.message).join(' | ')}]`)
      }
      await waitFor(() => bot.entity.position.y < 0, 10_000).catch(() => { /* spawn height checked below */ })
      expect(deathFeet).not.toBeNull()
      await waitForLog(session, mark, 'Death position saved.', 5000, 'death waypoint log')

      const world = session.baritone.getWorldProvider().getCurrentWorld()
      expect(world).not.toBeNull()
      const deathWaypoints = [...world!.getWaypoints().getAllWaypoints()]
        .filter(waypoint => waypoint.getTag().name === 'DEATH')
      expect(deathWaypoints.length).toBeGreaterThanOrEqual(1)
      const saved = deathWaypoints[deathWaypoints.length - 1]!
      expect(saved.getName()).toBe('death')
      expect(saved.getLocation().getX()).toBe(deathFeet!.x)
      expect(saved.getLocation().getY()).toBe(deathFeet!.y)
      expect(saved.getLocation().getZ()).toBe(deathFeet!.z)

      // Pathing must be recoverable after respawn: cancel any leftover state, return to the
      // arena, and reach a new goal.
      cm.execute('cancel')
      try {
        await waitForIdle(session, 8000, 'after death cancel')
      } catch {
        session.baritone.getPathingBehavior().forceCancel()
        await waitForIdle(session, 8000, 'after death forceCancel')
      }
      server.sendCommand(`tp ${bot.username} 0.5 ${STAND_Y} 0.5`)
      await waitForChunksAround(bot, 0, 0)
      await waitFor(() => isWithinBlock(bot, 0, STAND_Y, 0, 0.3), 5000)
      await waitUntilGrounded(bot)
      await waitForBlockName(bot, new Vec3(0, STAND_Y - 1, 0), 'stone')

      const afterMark = markSession(session)
      cgp.setGoalAndPath(new GoalBlock(0, STAND_Y, 12))
      await waitForGoalReached(session, { x: 0, y: STAND_Y, z: 12 }, afterMark, {
        timeoutMs: 30_000,
        label: 'post-respawn path'
      })
      assertAtGoal(session, { x: 0, y: STAND_Y, z: 12 }, 'post-respawn arrival')
      assertNoCalcFailed(session, afterMark, 'post-respawn path')
      assertNoUnhandled(session, mark, 'death/respawn')
      expect((bot as unknown as { isAlive?: boolean }).isAlive).toBe(true)
      expect(bot.health).toBe(20)
    })
  }, 90_000)

  test('wall placed across the path mid-walk triggers a replan and a detour without breaking it', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot, { clearEntities: true })
      setSettings(session, { allowBreak: false, allowParkour: false })
      const pb = session.baritone.getPathingBehavior()
      const cgp = session.baritone.getCustomGoalProcess()

      const mark = markSession(session)
      cgp.setGoalAndPath(new GoalBlock(0, STAND_Y, 20))
      await waitFor(() => pb.isPathing() && bot.entity.position.z > 2 && bot.entity.position.z < 8, 15_000)
      const beforeWall = session.events.slice(mark.events).filter(e => e === PathEvent.CALC_STARTED).length

      // Wall spans x=-4..2 at z=10 leaving the open side x>=3, like scenario 2, but placed only
      // after the bot is already walking toward the goal.
      server.sendCommand(`fill -4 ${STAND_Y} 10 2 ${STAND_Y + 1} 10 stone`)
      await waitForBlockName(bot, new Vec3(0, STAND_Y, 10), 'stone')

      try {
        await waitForGoalReached(session, { x: 0, y: STAND_Y, z: 20 }, mark, {
          timeoutMs: 45_000,
          label: 'mid-path wall detour'
        })
      } catch (error) {
        throw new Error(
          `mid-path wall detour failed: feet=${JSON.stringify(feetPos(bot))} ` +
          `wall(0,100,10)=${blockNameAt(bot, new Vec3(0, STAND_Y, 10))} ${describeBot(session)}`,
          { cause: error }
        )
      }
      assertAtGoal(session, { x: 0, y: STAND_Y, z: 20 }, 'mid-path wall arrival')
      for (const x of [-4, -2, 0, 2]) {
        expect(blockNameAt(bot, new Vec3(x, STAND_Y, 10))).toBe('stone')
        expect(blockNameAt(bot, new Vec3(x, STAND_Y + 1, 10))).toBe('stone')
      }
      const calcStarts = session.events.slice(mark.events).filter(e => e === PathEvent.CALC_STARTED).length
      expect(calcStarts).toBeGreaterThan(beforeWall)
      assertNoUnhandled(session, mark, 'mid-path wall')
    })
  }, 90_000)

  test('rapid goal switching leaves no stale goal and reaches the final goal cleanly', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot, { clearEntities: true })
      const pb = session.baritone.getPathingBehavior()
      const cgp = session.baritone.getCustomGoalProcess()
      const mark = markSession(session)

      const targets = [
        [0, STAND_Y, 10],
        [10, STAND_Y, 0],
        [8, STAND_Y, 8],
        [-4, STAND_Y, 6],
        [6, STAND_Y, 12],
        [-2, STAND_Y, 14],
        [12, STAND_Y, 6]
      ] as const
      for (const [x, y, z] of targets) {
        cgp.setGoalAndPath(new GoalBlock(x, y, z))
        await sleep(120)
      }
      cgp.setGoalAndPath(new GoalBlock(0, STAND_Y, 12))
      await waitForGoalReached(session, { x: 0, y: STAND_Y, z: 12 }, mark, {
        timeoutMs: 35_000,
        label: 'final rapid-switch goal'
      })
      assertAtGoal(session, { x: 0, y: STAND_Y, z: 12 }, 'rapid-switch final arrival')
      await waitUntilStill(bot, 5000, 'rapid-switch settle')
      await sleep(500)
      expect(bot.entity.position.distanceTo(new Vec3(0.5, STAND_Y, 12.5))).toBeLessThan(1.5)
      expect(pb.isPathing()).toBe(false)
      expect(cgp.isActive()).toBe(false)
      assertNoUnhandled(session, mark, 'rapid goal switch')
    })
  }, 75_000)
})
