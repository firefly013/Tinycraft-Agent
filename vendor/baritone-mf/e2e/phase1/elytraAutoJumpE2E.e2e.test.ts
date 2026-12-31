// Phase 1 E2E scenario for Elytra auto-jump takeoff against a real 1.21.4 vanilla server.
//
// The bot starts grounded on an overworld sky platform with elytraAutoJump=true and calls
// ElytraProcess.pathTo destination. Baritone's LOCATE_JUMP pathfinder walks to the platform edge
// and falls; GET_TO_JUMP/START_FLYING then forces JUMP while falling. The test NEVER calls
// bot.elytraFly() itself: the physics extension's LocalPlayer.aiStep bridge must translate the
// forced jump into entity_action start_fall_flying and enter vanilla fall-flying. The bot then
// flies to the destination platform with fireworks, lands ("Done :)"), and cleans up its worker.
//
// Also asserts the start_fall_flying packet shape on the wire, the observed LOCATE_JUMP /
// GET_TO_JUMP / START_FLYING states, flight progress, landing logs, no crash, and no error/path
// failure logs.

import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { ServerHarness } from '../harness/server'
import { countItem, loadBaritoneModule, setSettings, withBaritoneSession, type BaritoneSession } from './support'
import {
  collectLogProblems,
  collectPathProblems,
  hasLogMessage,
  summarizeFlightSamples,
  type ElytraProcessLike,
  type NetherPathfinderContextLike
} from './elytraNether'
import {
  AUTOJUMP_DESTINATION,
  AUTOJUMP_VIEW_DISTANCE,
  enterOverworldAutoJumpArena
} from './elytraAutoJumpArena'
import { waitFor } from './waiters'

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

describe('phase 1 E2E elytra auto-jump takeoff (real 1.21.4 server)', () => {
  let server: ServerHarness

  beforeAll(async () => {
    server = await ServerHarness.start({
      version: '1.21.4',
      properties: {
        'level-seed': '12345',
        'view-distance': String(AUTOJUMP_VIEW_DISTANCE),
        'simulation-distance': String(AUTOJUMP_VIEW_DISTANCE)
      }
    })
  }, 120_000)

  afterAll(async () => {
    await server.stop()
  })

  test('grounded pathTo auto-jumps and starts fall-flying through the physics bridge without bot.elytraFly', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      const mod = await loadBaritoneModule()
      await enterOverworldAutoJumpArena(server, session)

      setSettings(session, {
        elytraTermsAccepted: true,
        elytraAutoJump: true,
        elytraPredictTerrain: false,
        elytraChatSpam: false
      })

      const elytra = session.baritone.getElytraProcess() as unknown as ElytraProcessLike
      const client = bot._client as unknown as { write: (name: string, params: any) => unknown }
      const originalWrite = client.write.bind(client)
      const startFallFlyingPackets: Array<{ t: number; params: any }> = []
      const statesSeen = new Set<string>()
      const originalOnTick = elytra.onTick.bind(elytra)
      let fireworkEvents = 0
      ;(bot as unknown as { on(event: string, fn: (...args: any[]) => void): void })
        .on('usedFirework', () => { fireworkEvents++ })

      try {
        client.write = (name: string, params: any): unknown => {
          if (name === 'entity_action' && params?.actionId === 'start_fall_flying') {
            startFallFlyingPackets.push({ t: Date.now(), params })
          }
          return originalWrite(name, params)
        }
        elytra.onTick = (calcFailed: boolean, isSafeToCancel: boolean): unknown => {
          statesSeen.add(elytra.state)
          try {
            return originalOnTick(calcFailed, isSafeToCancel)
          } finally {
            statesSeen.add(elytra.state)
          }
        }

        expect(elytra.isActive()).toBe(false)
        expect(bot.entity.onGround).toBe(true)
        expect(bot.entity.elytraFlying).not.toBe(true)
        expect(startFallFlyingPackets).toEqual([])
        const fireworkCountBefore = countItem(bot, 'firework_rocket')
        expect(fireworkCountBefore).toBe(64)
        const sampleMark = session.samples.length

        elytra.pathTo(new mod.BlockPos(
          AUTOJUMP_DESTINATION.x,
          AUTOJUMP_DESTINATION.y,
          AUTOJUMP_DESTINATION.z
        ))
        expect(elytra.isActive()).toBe(true)

        // Wait for the bridge-driven takeoff (no bot.elytraFly call anywhere in this test).
        try {
          await waitFor(() => bot.entity.elytraFlying === true, 60_000)
        } catch (error) {
          const pos = bot.entity.position
          const recentLogs = session.logs.slice(-12).map(record => `${record.level}:${record.message}`).join(' | ')
          throw new Error(
            'auto-jump takeoff: bot did not enter fall-flying within 60000ms; ' +
            `pos=(${pos.x.toFixed(2)},${pos.y.toFixed(2)},${pos.z.toFixed(2)}) ` +
            `onGround=${String(bot.entity.onGround)} state=${elytra.state} statesSeen=[${[...statesSeen].join(',')}] ` +
            `startPackets=${startFallFlyingPackets.length} logs=[${recentLogs}]`,
            { cause: error }
          )
        }
        expect(bot.entity.onGround).toBe(false)
        expect(startFallFlyingPackets.length).toBe(1)
        const startPacket = startFallFlyingPackets[0]!.params
        expect(startPacket.actionId).toBe('start_fall_flying')
        expect(startPacket.entityId).toBe((bot.entity as unknown as { id?: number }).id)
        expect(startPacket.jumpBoost).toBe(0)
        const pathPoints = elytra.getPath().length
        expect(pathPoints).toBeGreaterThan(2)
        const flightNpf = elytra.behavior!.npfContext

        await waitForElytraStopped(session, elytra, 60_000, 'elytra auto-jump')
        await waitFor(() => bot.entity.onGround === true && bot.entity.elytraFlying === false, 5_000)
        const sampleSummary = summarizeFlightSamples(
          session.samples.slice(sampleMark),
          AUTOJUMP_DESTINATION
        )

        expect(elytra.isActive()).toBe(false)
        expect(elytra.behavior).toBeNull()
        expect(elytra.npfContext).toBeNull()
        expect(bot.entity.elytraFlying).toBe(false)
        expect(bot.entity.onGround).toBe(true)
        expect(bot.health).toBeGreaterThan(0)
        expect(statesSeen.has('LOCATE_JUMP')).toBe(true)
        expect(statesSeen.has('GET_TO_JUMP')).toBe(true)
        expect(statesSeen.has('START_FLYING')).toBe(true)
        expect(hasLogMessage(session, 'Path complete, searching for safe landing spot...')).toBe(true)
        expect(hasLogMessage(session, 'Found potential landing spot.')).toBe(true)
        expect(hasLogMessage(session, 'Above the landing spot, landing...')).toBe(true)
        expect(hasLogMessage(session, 'Done :)')).toBe(true)
        expect(fireworkEvents).toBeGreaterThan(0)
        const fireworkCountAfter = countItem(bot, 'firework_rocket')
        expect(fireworkCountAfter).toBeLessThan(fireworkCountBefore)
        expect(sampleSummary.minDistanceToGoal).toBeLessThan(20)
        expect(sampleSummary.maxX).toBeGreaterThan(40)
        expect(startFallFlyingPackets.length).toBe(1)
        expect(collectLogProblems(session)).toEqual([])
        expect(collectPathProblems(session)).toEqual([])
        await waitForNpfDestroyed(flightNpf)

        console.log(
          `[elytra autoJump] startPackets=${startFallFlyingPackets.length} ` +
          `states=${[...statesSeen].join(',')} ` +
          `minDist=${sampleSummary.minDistanceToGoal.toFixed(2)} ` +
          `maxX=${sampleSummary.maxX.toFixed(1)} ` +
          `fireworksUsed=${fireworkCountBefore - fireworkCountAfter} ` +
          `fireworkEvents=${fireworkEvents} pathPoints=${pathPoints}`
        )
      } finally {
        client.write = originalWrite
        elytra.onTick = originalOnTick
      }
    })
  }, 170_000)
})

async function waitForNpfDestroyed (npf: NetherPathfinderContextLike): Promise<void> {
  await waitFor(
    () => npf.destroyed && npf.worker.terminated && npf.worker.worker === null,
    5_000
  )
}
