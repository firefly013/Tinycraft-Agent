// Extended real-server E2E coverage for untested commands and goal types:
// goal/path/proc/eta, thisway/axis, invert, pause/resume/paused, tunnel (GoalStrictDirection and
// BuilderProcess clearArea), repack+find cache, command error paths, set/reset/toggle, goto
// blacklist and chatControl beyond #goto.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import {
  FLOOR_Y,
  STAND_Y,
  assertNoCalcFailed,
  assertNoUnhandled,
  blockNameAt,
  describeBot,
  hasExactLogSince,
  hasLogSince,
  messagesSince,
  prepareArena,
  setPlayerYRot,
  sleep,
  waitForIdle,
  waitForLog,
  waitUntilStill
} from './extendedHelpers'
import { giveItems } from './builderE2EHelpers'
import { ServerHarness } from '../harness/server'
import {
  assertAtGoal,
  markSession,
  setSettings,
  waitForGoalReached,
  waitForItemCount,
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

function goalGetToBlockInGoal (
  feet: { x: number, y: number, z: number },
  target: { x: number, y: number, z: number }
): boolean {
  const dx = Math.abs(feet.x - target.x)
  const dy = feet.y - target.y
  const dz = Math.abs(feet.z - target.z)
  return dx + Math.abs(dy < 0 ? dy + 1 : dy) + dz <= 1
}

function isOnAnyAxis (feet: { x: number, y: number, z: number }, axisHeight: number): boolean {
  return feet.y === axisHeight && (feet.x === 0 || feet.z === 0 || Math.abs(feet.x) === Math.abs(feet.z))
}

describe('commands and goals E2E (real 1.21.4 server)', () => {
  let server: ServerHarness

  beforeAll(async () => {
    server = await ServerHarness.start({ version: '1.21.4' })
  }, 180_000)

  afterAll(async () => {
    await server.stop()
  })

  test('goal, path, proc and eta command flow across GoalBlock, GoalXZ and GoalYLevel', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot)
      const cm = session.baritone.getCommandManager()
      const cgp = session.baritone.getCustomGoalProcess()
      const pb = session.baritone.getPathingBehavior()
      const allMark = markSession(session)

      let mark = markSession(session)
      cm.execute('path')
      expect(hasLogSince(session, mark, 'No goal set')).toBe(true)
      expect(cgp.getGoal()).toBeNull()

      mark = markSession(session)
      cm.execute('goal 4 100 8')
      expect(hasLogSince(session, mark, 'Goal: GoalBlock{x=4,y=100,z=8}')).toBe(true)
      const blockGoal = cgp.getGoal()
      expect(blockGoal?.toString()).toBe('GoalBlock{x=4,y=100,z=8}')
      expect(blockGoal).toMatchObject({ x: 4, y: 100, z: 8 })
      // `goal` sets the goal without starting pathing.
      await sleep(400)
      expect(pb.isPathing()).toBe(false)
      expect(blockGoal!.isInGoal(4, 100, 8)).toBe(true)

      mark = markSession(session)
      cm.execute('path')
      expect(hasLogSince(session, mark, 'Now pathing')).toBe(true)
      await waitFor(() => pb.isPathing(), 10_000)

      // proc and eta report the controlling process and ETA while pathing.
      mark = markSession(session)
      cm.execute('proc')
      await waitForLog(session, mark, 'Display name: Custom Goal', 5000, 'proc while pathing')
      expect(hasLogSince(session, mark, 'Class: CustomGoalProcess')).toBe(true)
      expect(hasLogSince(session, mark, 'Last command:')).toBe(true)
      cm.execute('eta')
      await waitForLog(session, mark, 'Next segment:', 5000, 'eta while pathing')
      expect(hasLogSince(session, mark, 'Goal:')).toBe(true)

      await waitForGoalReached(session, { x: 4, y: 100, z: 8 }, mark, {
        timeoutMs: 30_000,
        label: 'goto via goal+path'
      })
      assertAtGoal(session, { x: 4, y: 100, z: 8 }, 'goal+path arrival')

      // With no process in control, proc and eta both reject with the upstream error.
      await sleep(150)
      mark = markSession(session)
      cm.execute('proc')
      expect(hasLogSince(session, mark, 'No process in control')).toBe(true)
      mark = markSession(session)
      cm.execute('eta')
      expect(hasLogSince(session, mark, 'No process in control')).toBe(true)

      // GoalXZ via two coordinates, then path to it.
      mark = markSession(session)
      cm.execute('goal 0 20')
      expect(hasLogSince(session, mark, 'Goal: GoalXZ{x=0,z=20}')).toBe(true)
      const xzGoal = cgp.getGoal()
      expect(xzGoal?.toString()).toBe('GoalXZ{x=0,z=20}')
      expect(xzGoal).toMatchObject({ x: 0, z: 20 })
      mark = markSession(session)
      cm.execute('path')
      await waitForGoalReached(session, { x: 0, y: 100, z: 20 }, mark, {
        timeoutMs: 30_000,
        label: 'GoalXZ path'
      })
      assertAtGoal(session, { x: 0, y: 100, z: 20 }, 'GoalXZ arrival')

      // Single coordinate is a Y-level goal; no arguments targets the current feet block.
      mark = markSession(session)
      cm.execute('goal 100')
      expect(hasLogSince(session, mark, 'Goal: GoalYLevel{y=100}')).toBe(true)
      expect(cgp.getGoal()?.toString()).toBe('GoalYLevel{y=100}')

      mark = markSession(session)
      cm.execute('goal ~ ~ ~5')
      expect(hasLogSince(session, mark, 'Goal: GoalBlock{x=0,y=100,z=25}')).toBe(true)
      expect(cgp.getGoal()?.toString()).toBe('GoalBlock{x=0,y=100,z=25}')

      mark = markSession(session)
      cm.execute('goal')
      expect(hasLogSince(session, mark, 'Goal: GoalBlock{x=0,y=100,z=20}')).toBe(true)

      mark = markSession(session)
      cm.execute('goal reset')
      expect(hasLogSince(session, mark, 'Cleared goal')).toBe(true)
      expect(cgp.getGoal()).toBeNull()
      mark = markSession(session)
      cm.execute('goal clear')
      expect(hasLogSince(session, mark, 'There was no goal to clear')).toBe(true)
      assertNoUnhandled(session, allMark, 'goal flow')
    })
  }, 90_000)

  test('thisway faces south and axis paths to the nearest axis at axisHeight', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot)
      await setPlayerYRot(bot, 0)
      const cm = session.baritone.getCommandManager()
      const cgp = session.baritone.getCustomGoalProcess()

      const mark = markSession(session)
      cm.execute('thisway 6')
      expect(hasLogSince(session, mark, 'Goal: GoalXZ{x=0,z=6}')).toBe(true)
      const goal = cgp.getGoal()
      expect(goal?.toString()).toBe('GoalXZ{x=0,z=6}')
      expect(goal).toMatchObject({ x: 0, z: 6 })
      cm.execute('path')
      await waitForGoalReached(session, { x: 0, y: 100, z: 6 }, mark, {
        timeoutMs: 20_000,
        label: 'thisway 6'
      })
      assertAtGoal(session, { x: 0, y: 100, z: 6 }, 'thisway arrival')

      // Axis: set axisHeight to the arena level, move off-axis, then path to the nearest axis.
      setSettings(session, { axisHeight: STAND_Y })
      server.sendCommand(`tp ${bot.username} 4.5 ${STAND_Y} 2.5 0 0`)
      await waitForChunksAround(bot, 4, 2)
      await waitFor(() => isWithinBlock(bot, 4, STAND_Y, 2, 0.25), 5000)
      await waitUntilGrounded(bot)

      const axisMark = markSession(session)
      cm.execute('axis')
      expect(hasLogSince(session, axisMark, 'Goal: GoalAxis')).toBe(true)
      expect(cgp.getGoal()?.toString()).toBe('GoalAxis')
      cm.execute('path')
      const pb = session.baritone.getPathingBehavior()
      try {
        await waitFor(() => {
          const feet = feetPos(bot)
          return isOnAnyAxis(feet, STAND_Y) && !pb.isPathing() && pb.getCurrent() === null && !cgp.isActive()
        }, 25_000)
      } catch (error) {
        throw new Error(
          `axis goal not reached: feet=${JSON.stringify(feetPos(bot))} ` +
          `pathing=${String(pb.isPathing())} active=${String(cgp.isActive())} ${describeBot(session)}`,
          { cause: error }
        )
      }
      expect(isOnAnyAxis(feetPos(bot), STAND_Y)).toBe(true)
      assertNoCalcFailed(session, axisMark, 'axis path')
      assertNoUnhandled(session, axisMark, 'axis path')
    })
  }, 60_000)

  test('invert paths away from the goal and invertering twice restores the original goal', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot)
      const cm = session.baritone.getCommandManager()
      const cgp = session.baritone.getCustomGoalProcess()
      const pb = session.baritone.getPathingBehavior()

      cm.execute('goal 0 100 10')
      let mark = markSession(session)
      cm.execute('invert')
      expect(hasLogSince(session, mark, 'Goal: GoalInverted{GoalBlock{x=0,y=100,z=10}}')).toBe(true)
      const inverted = cgp.getGoal()
      expect(inverted?.toString()).toBe('GoalInverted{GoalBlock{x=0,y=100,z=10}}')
      const invertedOrigin = (inverted as { origin?: { toString(): string } } | null)?.origin
      expect(invertedOrigin?.toString()).toBe('GoalBlock{x=0,y=100,z=10}')
      try {
        await waitFor(() => {
          const p = bot.entity.position
          return p.z < -2.5 || Math.abs(p.x) > 2.5
        }, 20_000)
      } catch (error) {
        throw new Error(`invert did not path away from the origin goal: ${describeBot(session)}`, { cause: error })
      }
      expect(inverted!.isInGoal(0, 100, 10)).toBe(false)

      cm.execute('cancel')
      await waitForIdle(session, 5000, 'cancel inverted path')
      await waitUntilStill(bot, 5000, 'after cancel')

      // Double inversion restores the original GoalBlock and paths to it.
      await prepareArena(server, bot)
      cm.execute('goal 0 100 8')
      cm.execute('invert')
      expect(cgp.getGoal()?.toString()).toBe('GoalInverted{GoalBlock{x=0,y=100,z=8}}')
      cm.execute('invert')
      const restored = cgp.getGoal()
      expect(restored?.toString()).toBe('GoalBlock{x=0,y=100,z=8}')
      expect(restored).toMatchObject({ x: 0, y: 100, z: 8 })
      mark = markSession(session)
      await waitForGoalReached(session, { x: 0, y: 100, z: 8 }, mark, {
        timeoutMs: 25_000,
        label: 'double invert restored goal'
      })
      assertAtGoal(session, { x: 0, y: 100, z: 8 }, 'double invert arrival')
      assertNoCalcFailed(session, mark, 'double invert')
      assertNoUnhandled(session, mark, 'double invert')
      expect(pb.isPathing()).toBe(false)
    })
  }, 60_000)

  test('pause stops movement mid-path, paused reports state, pause twice errors and resume reaches the goal', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot)
      const cm = session.baritone.getCommandManager()
      const pb = session.baritone.getPathingBehavior()
      const cgp = session.baritone.getCustomGoalProcess()

      const mark = markSession(session)
      cgp.setGoalAndPath(new GoalBlock(0, 100, 20))
      await waitFor(() => pb.isPathing() && bot.entity.position.z > 2, 15_000)

      cm.execute('pause')
      expect(hasLogSince(session, mark, 'Paused')).toBe(true)
      cm.execute('paused')
      expect(hasLogSince(session, mark, 'Baritone is paused')).toBe(true)
      cm.execute('pause')
      expect(hasLogSince(session, mark, 'Already paused')).toBe(true)
      await waitUntilStill(bot, 6000, 'paused bot')
      const pausedAt = bot.entity.position.clone()
      expect(pausedAt.z).toBeLessThan(19.5)
      expect(cgp.getGoal()?.toString()).toBe('GoalBlock{x=0,y=100,z=20}')
      await sleep(500)
      expect(bot.entity.position.distanceTo(pausedAt)).toBeLessThan(0.4)

      cm.execute('resume')
      expect(hasLogSince(session, mark, 'Resumed')).toBe(true)
      await waitForGoalReached(session, { x: 0, y: 100, z: 20 }, mark, {
        timeoutMs: 30_000,
        label: 'resumed path'
      })
      assertAtGoal(session, { x: 0, y: 100, z: 20 }, 'resumed arrival')

      const after = markSession(session)
      cm.execute('resume')
      expect(hasLogSince(session, after, 'Not paused')).toBe(true)
      cm.execute('paused')
      expect(hasLogSince(session, after, 'Baritone is not paused')).toBe(true)
      assertNoCalcFailed(session, mark, 'pause/resume')
      assertNoUnhandled(session, mark, 'pause/resume')
    })
  }, 60_000)

  test('tunnel command without arguments digs a straight 1x2 corridor in the facing direction', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot)
      await setPlayerYRot(bot, 0)
      // Enclosed 2-high corridor: a 2-thick stone wall ahead plus a stone ceiling at y=102 so
      // the only way south is a 1x2 tunnel at the bot's current level (no jumping over the wall).
      server.sendCommand(`fill -4 ${STAND_Y + 2} 0 24 ${STAND_Y + 2} 12 stone`)
      server.sendCommand(`fill -4 ${STAND_Y} 5 24 ${STAND_Y + 1} 6 stone`)
      await waitForBlockName(bot, new Vec3(0, STAND_Y, 5), 'stone')
      await waitForBlockName(bot, new Vec3(0, STAND_Y + 1, 6), 'stone')
      await giveItems(server, bot, [['iron_pickaxe', 1]])
      await waitForItemCount(bot, 'iron_pickaxe', 1)

      const cm = session.baritone.getCommandManager()
      const cgp = session.baritone.getCustomGoalProcess()
      const mark = markSession(session)
      cm.execute('tunnel')
      expect(hasLogSince(session, mark, 'Goal: GoalStrictDirection')).toBe(true)
      const goal = cgp.getGoal()
      expect(goal?.toString()).toContain('GoalStrictDirection{')
      expect(goal).toMatchObject({ x: 0, y: STAND_Y, z: 0, dx: 0, dz: 1 })

      try {
        await waitFor(() => bot.entity.position.z > 7, 45_000)
      } catch (error) {
        throw new Error(
          `tunnel did not pass the wall: feet=${JSON.stringify(feetPos(bot))} ` +
          `blocks z=5=[${blockNameAt(bot, new Vec3(0, STAND_Y, 5))},${blockNameAt(bot, new Vec3(0, STAND_Y + 1, 5))}] ` +
          `z=6=[${blockNameAt(bot, new Vec3(0, STAND_Y, 6))},${blockNameAt(bot, new Vec3(0, STAND_Y + 1, 6))}] ` +
          `${describeBot(session)}`,
          { cause: error }
        )
      }
      cm.execute('cancel')
      await waitForIdle(session, 5000, 'cancel tunnel')
      await waitUntilStill(bot, 5000, 'tunnel stop')

      // Straight 1x2 corridor through both wall layers at x=0; floor and nearby side blocks intact.
      for (const z of [5, 6]) {
        expect(blockNameAt(bot, new Vec3(0, STAND_Y, z))).toBe('air')
        expect(blockNameAt(bot, new Vec3(0, STAND_Y + 1, z))).toBe('air')
        expect(blockNameAt(bot, new Vec3(0, FLOOR_Y, z))).toBe('stone')
      }
      expect(blockNameAt(bot, new Vec3(2, STAND_Y, 5))).toBe('stone')
      expect(blockNameAt(bot, new Vec3(-2, STAND_Y, 6))).toBe('stone')
      expect(blockNameAt(bot, new Vec3(0, STAND_Y + 2, 5))).toBe('stone')
      expect(blockNameAt(bot, new Vec3(0, STAND_Y + 2, 6))).toBe('stone')
      expect(bot.health).toBeGreaterThan(0)
      assertNoUnhandled(session, mark, 'tunnel')
    })
  }, 90_000)

  test('tunnel with dimensions clears the area in front through BuilderProcess', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot)
      await setPlayerYRot(bot, 0)
      // Box for `tunnel 2 1 3` facing south from feet (0,100,0): x=0, y=100..101, z=0..3.
      // Put stone at z=2..3 (must be cleared), a marker at z=4 (outside the box) and x=1.
      server.sendCommand(`fill 0 ${STAND_Y} 2 0 ${STAND_Y + 1} 4 stone`)
      server.sendCommand(`fill 1 ${STAND_Y} 2 1 ${STAND_Y + 1} 3 stone`)
      await waitForBlockName(bot, new Vec3(0, STAND_Y, 2), 'stone')
      await waitForBlockName(bot, new Vec3(0, STAND_Y + 1, 3), 'stone')
      await giveItems(server, bot, [['iron_pickaxe', 1]])
      await waitForItemCount(bot, 'iron_pickaxe', 1)

      const cm = session.baritone.getCommandManager()
      const builder = session.baritone.getBuilderProcess()
      const mark = markSession(session)
      cm.execute('tunnel 2 1 3')
      expect(hasLogSince(session, mark, 'Creating a tunnel 2 block(s) high, 1 block(s) wide, and 3 block(s) deep')).toBe(true)
      await waitForLog(session, mark, 'Done building', 60_000, 'tunnel clear area')
      expect(builder.isActive()).toBe(false)

      for (const y of [STAND_Y, STAND_Y + 1]) {
        for (const z of [2, 3]) {
          expect(blockNameAt(bot, new Vec3(0, y, z))).toBe('air')
        }
      }
      expect(blockNameAt(bot, new Vec3(0, STAND_Y, 4))).toBe('stone')
      expect(blockNameAt(bot, new Vec3(0, STAND_Y + 1, 4))).toBe('stone')
      expect(blockNameAt(bot, new Vec3(1, STAND_Y, 2))).toBe('stone')
      expect(blockNameAt(bot, new Vec3(1, STAND_Y + 1, 3))).toBe('stone')
      expect(blockNameAt(bot, new Vec3(0, FLOOR_Y, 2))).toBe('stone')
      assertNoCalcFailed(session, mark, 'tunnel clear area')
      assertNoUnhandled(session, mark, 'tunnel clear area')
    })
  }, 90_000)

  test('repack caches loaded chunks and find reports a cached tracked block', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot)
      const chestPos = new Vec3(6, STAND_Y, 4)
      server.sendCommand(`setblock ${chestPos.x} ${chestPos.y} ${chestPos.z} chest`)
      await waitForBlockName(bot, chestPos, 'chest')

      const cm = session.baritone.getCommandManager()
      const mark = markSession(session)
      cm.execute('repack')
      expect(hasLogSince(session, mark, 'Queued ')).toBe(true)
      expect(hasLogSince(session, mark, ' chunks for repacking')).toBe(true)
      const queuedMatch = messagesSince(session, mark).join('\n').match(/Queued (\d+) chunks for repacking/)
      expect(queuedMatch).not.toBeNull()
      expect(Number(queuedMatch![1])).toBeGreaterThan(0)

      const cachedWorld = session.baritone.getWorldProvider().getCurrentWorld()!.getCachedWorld()
      try {
        await waitFor(() => cachedWorld.getLocationsOf('chest', 100, 0, 0, 4)
          .some(pos => pos.getX() === chestPos.x && pos.getY() === chestPos.y && pos.getZ() === chestPos.z), 15_000)
      } catch (error) {
        throw new Error(
          `chest was not cached after repack: locations=${cachedWorld.getLocationsOf('chest', 100, 0, 0, 4)
            .map(pos => pos.toString()).join(',')} ${describeBot(session)}`,
          { cause: error }
        )
      }

      const findMark = markSession(session)
      cm.execute('find chest')
      expect(hasLogSince(session, findMark, 'x=6,y=100,z=4')).toBe(true)
      const missMark = markSession(session)
      cm.execute('find diamond_block')
      expect(hasLogSince(session, missMark, 'No positions known, are you sure the blocks are cached?')).toBe(true)
      assertNoUnhandled(session, mark, 'repack+find')
    })
  }, 45_000)

  test('surface says already at surface in the open and targets the block above when one is overhead', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot)
      const cm = session.baritone.getCommandManager()
      const cgp = session.baritone.getCustomGoalProcess()

      let mark = markSession(session)
      cm.execute('surface')
      expect(hasLogSince(session, mark, 'Already at surface')).toBe(true)

      // The flat test world's sea level is -63, so any normal standing position above ground is
      // above sea level. The scan branch therefore runs when the block directly above the
      // player's feet (head cell y=101) is non-air: surface targets the cell above that block.
      server.sendCommand(`setblock 0 ${STAND_Y + 1} 0 stone`)
      await waitForBlockName(bot, new Vec3(0, STAND_Y + 1, 0), 'stone')
      mark = markSession(session)
      cm.execute('surface')
      expect(hasLogSince(session, mark, 'Going to: GoalBlock{x=0,y=102,z=0}')).toBe(true)
      expect(cgp.getGoal()?.toString()).toBe('GoalBlock{x=0,y=102,z=0}')
      cm.execute('cancel')
      await sleep(100)
      server.sendCommand(`setblock 0 ${STAND_Y + 1} 0 air`)
      await waitForBlockName(bot, new Vec3(0, STAND_Y + 1, 0), 'air')
      assertNoUnhandled(session, markSession(session), 'surface command')
    })
  }, 30_000)

  test('misc commands: help, version, render, gc, click, blacklist and explorefilter error paths', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot)
      const cm = session.baritone.getCommandManager()
      const allMark = markSession(session)
      let mark = markSession(session)

      cm.execute('help')
      expect(hasLogSince(session, mark, 'All Baritone commands (clickable):')).toBe(true)
      mark = markSession(session)
      cm.execute('help goto')
      expect(hasLogSince(session, mark, 'goto - Go to a coordinate or block')).toBe(true)
      expect(hasLogSince(session, mark, 'Click to return to the help menu')).toBe(true)
      mark = markSession(session)
      cm.execute('help nosuchcommand')
      expect(hasLogSince(session, mark, 'Command not found: nosuchcommand')).toBe(true)

      mark = markSession(session)
      cm.execute('version')
      expect(hasLogSince(session, mark, 'You are running Baritone v0.1.0')).toBe(true)

      mark = markSession(session)
      cm.execute('render')
      expect(hasLogSince(session, mark, 'The render command is not applicable in this headless port')).toBe(true)

      mark = markSession(session)
      cm.execute('gc')
      expect(hasLogSince(session, mark, 'ok called System.gc()')).toBe(true)

      mark = markSession(session)
      cm.execute('click')
      expect(hasLogSince(session, mark, 'openClick is not available')).toBe(true)

      mark = markSession(session)
      cm.execute('blacklist')
      expect(hasLogSince(session, mark, 'GetToBlockProcess is not currently active')).toBe(true)

      expect(cm.execute('schematica')).toBeNull()

      const dir = mkdtempSync(join(tmpdir(), 'baritone-explorefilter-'))
      try {
        const valid = join(dir, 'filter.json')
        const invalid = join(dir, 'broken.json')
        writeFileSync(valid, JSON.stringify([{ x: 0, z: 0 }, { x: 1, z: 2 }]))
        writeFileSync(invalid, '{ this is not json')

        mark = markSession(session)
        cm.execute(`explorefilter ${join(dir, 'missing.json')}`)
        expect(hasLogSince(session, mark, 'File not found')).toBe(true)

        mark = markSession(session)
        cm.execute(`explorefilter ${invalid}`)
        expect(hasLogSince(session, mark, 'Invalid JSON syntax')).toBe(true)

        mark = markSession(session)
        cm.execute(`explorefilter ${valid} invert`)
        expect(hasLogSince(session, mark, 'Explore filter applied. Inverted: true')).toBe(true)

        mark = markSession(session)
        cm.execute(`explorefilter ${valid}`)
        expect(hasLogSince(session, mark, 'Explore filter applied. Inverted: false')).toBe(true)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
      assertNoUnhandled(session, allMark, 'misc commands')
    })
  }, 45_000)

  test('set command shows, changes, toggles, resets and validates settings with modified/reset aliases', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot)
      const cm = session.baritone.getCommandManager()
      const settings = session.baritone.settings() as unknown as Record<string, { value: unknown }>
      const allMark = markSession(session)
      let mark = markSession(session)

      cm.execute('set allowSprint')
      expect(hasLogSince(session, mark, 'Value of setting allowSprint:')).toBe(true)
      expect(hasExactLogSince(session, mark, 'true')).toBe(true)

      mark = markSession(session)
      cm.execute('set allowSprint false')
      expect(hasLogSince(session, mark, 'Successfully set allowSprint to false')).toBe(true)
      expect(hasLogSince(session, mark, 'Old value: true')).toBe(true)
      expect(settings.allowSprint!.value).toBe(false)

      mark = markSession(session)
      cm.execute('modified')
      expect(hasLogSince(session, mark, 'All modified settings:')).toBe(true)
      expect(messagesSince(session, mark).some(m => m.startsWith('allowSprint (Boolean)'))).toBe(true)

      mark = markSession(session)
      cm.execute('set toggle allowSprint')
      expect(hasLogSince(session, mark, 'Toggled setting allowSprint to true')).toBe(true)
      expect(settings.allowSprint!.value).toBe(true)

      mark = markSession(session)
      cm.execute('set allowSprint false')
      expect(settings.allowSprint!.value).toBe(false)
      mark = markSession(session)
      cm.execute('reset allowSprint')
      expect(hasLogSince(session, mark, 'Successfully reset allowSprint to true')).toBe(true)
      expect(settings.allowSprint!.value).toBe(true)

      mark = markSession(session)
      cm.execute('set allowParkour true')
      expect(settings.allowParkour!.value).toBe(true)
      mark = markSession(session)
      cm.execute('reset all')
      expect(hasLogSince(session, mark, 'All settings have been reset to their default values')).toBe(true)
      expect(settings.allowParkour!.value).toBe(false)
      expect(settings.allowSprint!.value).toBe(true)

      mark = markSession(session)
      cm.execute('reset')
      expect(hasLogSince(session, mark, "Please specify 'all' as an argument")).toBe(true)

      mark = markSession(session)
      cm.execute('set maxFallHeightNoWater abc')
      expect(hasLogSince(session, mark, 'Error at argument #2: Expected a valid value')).toBe(true)
      expect(settings.maxFallHeightNoWater!.value).toBe(3)

      mark = markSession(session)
      cm.execute('set notarealsetting true')
      expect(hasLogSince(session, mark, 'Error at argument #1: Expected a valid setting')).toBe(true)

      // Boolean settings can be toggled by plain chatControl-style bare setting name too.
      mark = markSession(session)
      cm.execute('set allowSprint')
      expect(hasExactLogSince(session, mark, 'true')).toBe(true)
      assertNoUnhandled(session, allMark, 'set command')
    })
  }, 45_000)

  test('goto blacklist skips the closest chest and opens the farther second chest', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot, { clearEntities: true })
      const nearPos = new Vec3(4, STAND_Y, 2)
      const farPos = new Vec3(4, STAND_Y, 8)
      server.sendCommand(`setblock ${nearPos.x} ${nearPos.y} ${nearPos.z} chest`)
      server.sendCommand(`setblock ${farPos.x} ${farPos.y} ${farPos.z} chest`)
      await waitForBlockName(bot, nearPos, 'chest')
      await waitForBlockName(bot, farPos, 'chest')

      let openedWindow: { id?: number } | null = null
      const onWindowOpen = (...args: unknown[]): void => {
        openedWindow = (args[0] as { id?: number } | undefined) ?? null
      }
      ;(bot as unknown as { on(event: string, fn: (...args: unknown[]) => void): void }).on('windowOpen', onWindowOpen)

      const cm = session.baritone.getCommandManager()
      const getToBlock = session.baritone.getGetToBlockProcess()
      const mark = markSession(session)
      expect(cm.execute('goto chest')).not.toBeNull()
      await waitFor(() => getToBlock.isActive(), 5000)

      // Wait for the async scan to know the chests, then blacklist the closest one.
      let blacklisted = false
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline && !blacklisted) {
        const attempt = markSession(session)
        cm.execute('blacklist')
        blacklisted = hasLogSince(session, attempt, 'Blacklisted closest instances')
        if (!blacklisted) await sleep(100)
      }
      expect(blacklisted).toBe(true)

      try {
        await waitFor(() => {
          return openedWindow !== null && !getToBlock.isActive() && bot.entity.onGround === true &&
            goalGetToBlockInGoal(feetPos(bot), farPos)
        }, 30_000)
      } catch (error) {
        throw new Error(
          `blacklisted goto did not open far chest: opened=${String(openedWindow !== null)} ` +
          `active=${String(getToBlock.isActive())} feet=${JSON.stringify(feetPos(bot))} ${describeBot(session)}`,
          { cause: error }
        )
      }
      expect(goalGetToBlockInGoal(feetPos(bot), farPos)).toBe(true)
      expect(goalGetToBlockInGoal(feetPos(bot), nearPos)).toBe(false)
      expect((openedWindow as { id?: number } | null)?.id).not.toBe(0)
      assertNoCalcFailed(session, mark, 'blacklist goto')
      assertNoUnhandled(session, mark, 'blacklist goto')

      ;(bot as unknown as { removeListener(event: string, fn: (...args: unknown[]) => void): void })
        .removeListener('windowOpen', onWindowOpen)
      const currentWindow = (bot as unknown as { currentWindow?: { id: number } | null }).currentWindow
      if (currentWindow !== null && currentWindow !== undefined) {
        await (bot as unknown as { closeWindow(window: unknown): Promise<void> }).closeWindow(currentWindow)
      }
    })
  }, 60_000)

  test('chatControl handles #help, unknown #commands, bare commands and passes ordinary chat through', async () => {
    await withBaritoneSession(server, { chatControl: true }, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot)
      const client = (bot as unknown as { _client: { write: (name: string, params: unknown) => unknown } })._client
      const originalWrite = client.write.bind(client)
      const allMark = markSession(session)
      const chatPackets: Array<{ name: string, params: unknown }> = []
      client.write = (name: string, params: unknown): unknown => {
        if (name.includes('chat')) chatPackets.push({ name, params })
        return originalWrite(name, params)
      }
      try {
        let mark = markSession(session)
        bot.chat('#version')
        await waitForLog(session, mark, 'You are running Baritone v0.1.0', 5000, 'chatControl #version')
        expect(hasLogSince(session, mark, '> version')).toBe(true)
        expect(chatPackets).toHaveLength(0)

        mark = markSession(session)
        bot.chat('#definitelynotacommand')
        await waitForLog(session, mark, 'Command not found: definitelynotacommand', 5000, 'chatControl unknown')
        expect(chatPackets).toHaveLength(0)

        // Bare setting/command names work when chatControl is enabled.
        mark = markSession(session)
        bot.chat('version')
        await waitForLog(session, mark, 'You are running Baritone v0.1.0', 5000, 'chatControl bare version')
        expect(chatPackets).toHaveLength(0)

        bot.chat('hello from the bot')
        await waitFor(() => chatPackets.length === 1, 5000)
        expect(chatPackets).toHaveLength(1)
        assertNoUnhandled(session, allMark, 'chatControl')
      } finally {
        client.write = originalWrite
      }
    })
  }, 45_000)
})
