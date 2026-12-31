import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { Vec3 } from 'vec3'
import { PathEvent } from '../../src/api/event/events/PathEvent'
import { GoalBlock } from '../../src/api/pathing/goals'
import { ServerHarness } from '../harness/server'
import { FLOOR_Y, longDistanceLaneArena } from './terrain'
import {
  assertAtGoal,
  feetBlock,
  markSession,
  prepareStart,
  setSettings,
  waitForGoalReached,
  withBaritoneSession
} from './support'
import { waitFor } from './waiters'

function blockNameAt(session: { bot: { blockAt(pos: Vec3): { name: string } | null } }, x: number, y: number, z: number): string {
  return session.bot.blockAt(new Vec3(x, y, z))?.name ?? 'unloaded'
}

function summarizeEvents(events: readonly PathEvent[]): string {
  const counts = new Map<PathEvent, number>()
  for (const event of events) counts.set(event, (counts.get(event) ?? 0) + 1)
  return [...counts.entries()].map(([event, count]) => `${event}x${count}`).join(', ')
}

describe('phase 1 E2E scenario 14 (view-distance=3)', () => {
  let server: ServerHarness

  beforeAll(async () => {
    server = await ServerHarness.start({
      version: '1.21.4',
      properties: { 'view-distance': '3', 'simulation-distance': '3' }
    })
  }, 180_000)

  afterAll(async () => {
    await server.stop()
  })

  test('scenario 14: long distance across unloaded chunks reaches the far goal', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      const player = bot.username
      const arena = longDistanceLaneArena(server, player, 240)
      await prepareStart(bot, arena.start)

      // The goal chunk (z=240 -> chunk z=15) must be unloaded when the goal is set.
      await waitFor(() => !bot.world.getColumn(0, 15), 15_000, 100)
      expect(bot.world.getColumn(0, 15)).toBeFalsy()

      setSettings(session, { allowSprint: true, simplifyUnloadedYCoord: true })
      expect(blockNameAt(session, 0, FLOOR_Y, 0)).toBe('stone')

      const loadedFarColumns = new Set<string>()
      const onChunkLoad = (corner: { x: number; z: number }): void => {
        const chunkZ = Math.floor(corner.z / 16)
        if (chunkZ >= 4) {
          loadedFarColumns.add(`${Math.floor(corner.x / 16)},${chunkZ}`)
        }
      }
      ;(bot as unknown as { on(event: string, fn: (...args: any[]) => void): void }).on('chunkColumnLoad', onChunkLoad)

      // Observe that the lane floor under the bot stays stone the whole way (chunks load ahead
      // as the bot walks; no falling through unloaded chunks, no block placed/broken on the lane).
      const floorIssues: string[] = []
      session.baritone.getGameEventHandler().registerEventListener({
        onTick: () => {
          const feet = feetBlock(bot)
          if (feet.z >= 0 && feet.z <= 248) {
            const block = bot.blockAt(new Vec3(feet.x, FLOOR_Y, feet.z))
            if (block === null || block.name !== 'stone') {
              if (floorIssues.length < 20) {
                floorIssues.push(`(${feet.x},${FLOOR_Y},${feet.z})=${block?.name ?? 'unloaded'}`)
              }
            }
          }
        }
      })

      const mark = markSession(session)
      session.baritone.getCustomGoalProcess().setGoalAndPath(
        new GoalBlock(arena.goal.x, arena.goal.y, arena.goal.z)
      )
      const startedAt = Date.now()
      const arrival = await waitForGoalReached(session, arena.goal, mark, {
        timeoutMs: 120_000,
        label: 'scenario 14 long distance'
      })
      const elapsedMs = Date.now() - startedAt
      assertAtGoal(session, arena.goal, 'scenario 14 long distance')

      const samples = session.samples.slice(mark.samples)
      expect(samples.some(sample => sample.isSprinting)).toBe(true)
      const minY = samples.reduce((min, sample) => Math.min(min, sample.y), Number.POSITIVE_INFINITY)
      expect(minY).toBeGreaterThanOrEqual(100 - 1e-6)
      // Stays inside the 9-wide lane (x -4..4 blocks) and traverses the whole distance.
      expect(samples.every(sample => sample.x >= -4.5 && sample.x <= 5.5)).toBe(true)
      expect(samples.some(sample => sample.z >= 200)).toBe(true)
      expect(loadedFarColumns.size).toBeGreaterThan(0)
      expect(bot.world.getColumn(0, 15)).toBeTruthy()
      expect(blockNameAt(session, 0, FLOOR_Y, 240)).toBe('stone')
      expect(floorIssues).toEqual([])

      // Lane floor unchanged in the loaded goal region.
      for (let x = -4; x <= 4; x++) {
        for (let z = 224; z <= 248; z++) {
          const name = blockNameAt(session, x, FLOOR_Y, z)
          if (name !== 'stone') {
            throw new Error(`scenario 14 lane floor changed at (${x},${FLOOR_Y},${z}): ${name}`)
          }
        }
      }

      // Path events show segmented planning / recalculation across unloaded chunks.
      const events = session.events.slice(mark.events)
      expect(events).toContain(PathEvent.CALC_STARTED)
      expect(events).toContain(PathEvent.CALC_FINISHED_NOW_EXECUTING)
      const segmented = events.includes(PathEvent.NEXT_SEGMENT_CALC_STARTED) ||
        events.includes(PathEvent.CONTINUING_ONTO_PLANNED_NEXT) ||
        events.includes(PathEvent.SPLICING_ONTO_NEXT_EARLY) ||
        events.includes(PathEvent.PATH_FINISHED_NEXT_STILL_CALCULATING)
      expect(segmented).toBe(true)
      expect(events.filter(event => event === PathEvent.CALC_FAILED)).toEqual([])

      ;(bot as unknown as { removeListener(event: string, fn: (...args: any[]) => void): void }).removeListener('chunkColumnLoad', onChunkLoad)
      console.log(
        `[scenario 14] via=${arrival.via} elapsedMs=${elapsedMs} samples=${samples.length} ` +
        `farChunksLoaded=${loadedFarColumns.size} events=[${summarizeEvents(events)}]`
      )
    })
  }, 170_000)
})
