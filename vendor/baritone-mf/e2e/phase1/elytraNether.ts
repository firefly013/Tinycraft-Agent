// Helpers for the Elytra E2E scenarios: sealed nether platforms built through server console
// commands, dimension-change waiters, and takeoff via mineflayer's `bot.elytraFly()`.
//
// Why `bot.elytraFly()` and not elytraAutoJump: upstream's client sends
// `entity_action start_fall_flying` from LocalPlayer.aiStep when the jump key is pressed while
// falling with an elytra. Mineflayer's physics plugin does not do that for `control.jump`; only
// `bot.elytraFly()` writes the action (mineflayer/lib/plugins/physics.js), so these tests drive
// the vanilla takeoff packet with it and then let Baritone steer the actual flight.
//
// Both the start platform and a landing platform at the flight destination are built so the
// landing search has a deterministic safe column in the destination chunk (its normal behavior
// scans the loaded chunks around the destination); for the far destination the landing platform
// is built while unloaded, so client-side chunks remain unloaded at path time.

import type { Bot } from 'mineflayer'
import { Vec3 } from 'vec3'
import type { BaritoneSession, PositionSample } from './support'
import { countItem } from './support'
import type { ServerHarness } from '../harness/server'
import { waitFor, waitForChunksAround, withTimeout } from './waiters'

/** Server world seed set through server.properties `level-seed`. */
export const NETHER_LEVEL_SEED = '12345'
/** Same seed as an integer for elytraNetherSeed. */
export const NETHER_SEED = 12345

export const NETHER_PLATFORM_Y = 114
export const NETHER_STAND_Y = 115
export const LANDING_PLATFORM_Y = 100
// view-distance 6 keeps the far destination chunk (x=140 -> chunk 8) unloaded at path time.
export const NETHER_VIEW_DISTANCE = 6
export const NETHER_START = { x: 0, y: NETHER_STAND_Y, z: 0 }
/** Loaded-range destination for the deterministic landing scenario. */
export const NETHER_NEAR_DESTINATION = { x: 64, y: 115, z: 0 }
export const NEAR_DESTINATION_CHUNK = { x: 4, z: 0 }
/** Far destination across unloaded chunks for the terrain-prediction scenario. */
export const NETHER_DESTINATION = { x: 140, y: 115, z: 0 }
export const DESTINATION_CHUNK = { x: 8, z: 0 }

export interface PositionLike {
  x: number
  y: number
  z: number
}

export interface NetherPathfinderContextLike {
  destroyed: boolean
  context: {
    hasChunk(x: number, z: number): boolean
    hasChunkFromCaller(x: number, z: number): boolean
    getChunk(x: number, z: number): { toBytes(): Uint8Array } | null
  }
  worker: {
    terminated: boolean
    worker: unknown
  }
  whenWritesDrained(): Promise<void>
}

export interface ElytraBehaviorLike {
  destination: PositionLike
  npfContext: NetherPathfinderContextLike
  pathManager: {
    getPath(): { size(): number }
  }
}

export interface ElytraProcessLike {
  behavior: ElytraBehaviorLike | null
  npfContext: NetherPathfinderContextLike | null
  state: string
  isActive(): boolean
  isLoaded(): boolean
  pathTo(destination: unknown): void
  getPath(): PositionLike[]
  currentDestination(): PositionLike | null
  resetState(): void
  repackChunks(): void
  onTick(calcFailed: boolean, isSafeToCancel: boolean): unknown
}

let markerCounter = 0

function arenaMarker(label: string): string {
  markerCounter += 1
  return `ELYTRA_ARENA_${label}_${markerCounter}_${Date.now()}`
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitForMarker(server: ServerHarness, marker: string, label: string): Promise<void> {
  await withTimeout(
    server.waitForConsoleLine(new RegExp(marker)),
    20_000,
    `server console marker for ${label}`
  )
}

async function waitForNetherChunksLoaded (
  server: ServerHarness,
  chunks: ReadonlyArray<readonly [number, number]>,
  y: number,
  label: string,
  timeoutMs: number = 30_000
): Promise<void> {
  if (chunks.length === 0) return
  const marker = arenaMarker('chunks')
  const conditions = chunks
    .map(([cx, cz]) => `if loaded ${cx * 16} ${y} ${cz * 16}`)
    .join(' ')
  const waitPromise = server.waitForConsoleLine(new RegExp(marker))
  const send = (): void => {
    if (server.isRunning) {
      server.sendCommand(`execute in minecraft:the_nether ${conditions} run say ${marker}`)
    }
  }
  send()
  const timer = setInterval(send, 300)
  try {
    await withTimeout(waitPromise, timeoutMs, label)
  } finally {
    clearInterval(timer)
  }
}

async function waitForConditionalBlock (
  server: ServerHarness,
  dimensionCommandPrefix: string,
  x: number,
  y: number,
  z: number,
  block: string,
  label: string
): Promise<void> {
  const marker = arenaMarker('block')
  server.sendCommand(
    `${dimensionCommandPrefix} if block ${x} ${y} ${z} minecraft:${block} run say ${marker}`
  )
  await waitForMarker(server, marker, label)
}

/**
 * Resets the player/environment, gives an elytra + 64 fireworks, builds:
 *   - the start platform: netherrack at y=114, clear air y=115..125 over x -8..24, z -8..24
 *   - a landing platform around (destinationX, 0): netherrack at y=100 over x ±24, z -16..32,
 *     clear air y=101..125 over x ±12, z -12..24 (the landing search's descent bubble)
 * via force-loaded chunks, verifies the blocks server-side, releases the force loads, and
 * teleports the bot onto the start platform. Returns once the dimension switch, chunks,
 * platform block, grounded state, world data and inventory are observed bot-side.
 */
export async function enterNetherArena (
  server: ServerHarness,
  session: BaritoneSession,
  destinationX: number
): Promise<void> {
  const bot = session.bot
  const player = bot.username

  const setupMarker = arenaMarker('setup')
  server.sendCommand('gamerule doDaylightCycle false')
  server.sendCommand('gamerule doWeatherCycle false')
  server.sendCommand('gamerule doMobSpawning false')
  server.sendCommand('time set day')
  server.sendCommand('weather clear')
  server.sendCommand('difficulty peaceful')
  server.sendCommand(`gamemode survival ${player}`)
  server.sendCommand(`effect clear ${player}`)
  server.sendCommand(`clear ${player}`)
  server.sendCommand(`item replace entity ${player} armor.chest with minecraft:elytra`)
  server.sendCommand(`give ${player} minecraft:firework_rocket 64`)
  server.sendCommand(`say ${setupMarker}`)
  await waitForMarker(server, setupMarker, 'player setup')

  const destMinX = destinationX - 24
  const destMaxX = destinationX + 24
  const clearMinX = destinationX - 12
  const clearMaxX = destinationX + 12
  const minForceloadX = -8
  const maxForceloadX = Math.max(24, destMaxX)
  const minForceloadZ = -16
  const maxForceloadZ = 32

  const buildMarker = arenaMarker('build')
  server.sendCommand(
    `execute in minecraft:the_nether run forceload add ${minForceloadX} ${minForceloadZ} ${maxForceloadX} ${maxForceloadZ}`
  )
  const chunksToLoad = new Map<string, [number, number]>()
  for (const [minX, maxX, minZ, maxZ] of [
    [-8, 24, -8, 24],
    [destMinX, destMaxX, -16, 32]
  ] as const) {
    for (let cx = minX >> 4; cx <= maxX >> 4; cx++) {
      for (let cz = minZ >> 4; cz <= maxZ >> 4; cz++) {
        chunksToLoad.set(`${cx},${cz}`, [cx, cz])
      }
    }
  }
  await waitForNetherChunksLoaded(
    server,
    [...chunksToLoad.values()],
    LANDING_PLATFORM_Y,
    `nether arena chunks for x=${destinationX}`
  )
  server.sendCommand('execute in minecraft:the_nether run fill -8 114 -8 24 114 24 minecraft:netherrack')
  server.sendCommand('execute in minecraft:the_nether run fill -8 115 -8 24 125 24 minecraft:air')
  server.sendCommand(
    `execute in minecraft:the_nether run fill ${destMinX} ${LANDING_PLATFORM_Y} -16 ${destMaxX} ${LANDING_PLATFORM_Y} 32 minecraft:netherrack`
  )
  server.sendCommand(
    `execute in minecraft:the_nether run fill ${clearMinX} ${LANDING_PLATFORM_Y + 1} -12 ${clearMaxX} 125 24 minecraft:air`
  )

  const netherExecute = 'execute in minecraft:the_nether'
  await waitForConditionalBlock(server, netherExecute, 0, NETHER_PLATFORM_Y, 0, 'netherrack', 'start platform')
  await waitForConditionalBlock(server, netherExecute, 0, 120, 0, 'air', 'start platform air')
  await waitForConditionalBlock(
    server,
    netherExecute,
    destinationX,
    LANDING_PLATFORM_Y,
    0,
    'netherrack',
    `landing platform at x=${destinationX}`
  )
  await waitForConditionalBlock(
    server,
    netherExecute,
    destinationX,
    LANDING_PLATFORM_Y + 15,
    0,
    'air',
    `landing platform air at x=${destinationX}`
  )
  await waitForConditionalBlock(
    server,
    netherExecute,
    destinationX,
    LANDING_PLATFORM_Y,
    2,
    'netherrack',
    `landing platform ring column at x=${destinationX}`
  )

  server.sendCommand(
    `execute in minecraft:the_nether run forceload remove ${minForceloadX} ${minForceloadZ} ${maxForceloadX} ${maxForceloadZ}`
  )
  server.sendCommand(`say ${buildMarker}`)
  await waitForMarker(server, buildMarker, 'nether platform fill')

  server.sendCommand(`execute in minecraft:the_nether run tp ${player} 0.5 ${NETHER_STAND_Y} 0.5`)

  await waitFor(() => (bot.game as unknown as { dimension?: string }).dimension === 'the_nether', 15_000)
  const game = bot.game as unknown as { minY?: number; height?: number }
  await waitFor(() => game.minY === 0 && game.height === 256, 5_000)
  await waitFor(
    () => Boolean(bot.world.getColumn(0, 0)) &&
      Boolean(bot.world.getColumn(1, 0)) &&
      Boolean(bot.world.getColumn(0, 1)),
    20_000
  )
  // Let the spawn-area chunks finish arriving so repackChunks has a deterministic start region.
  await waitForChunksAround(bot, NETHER_START.x, NETHER_START.z, 2, 20_000)
  await waitFor(() => bot.blockAt(new Vec3(NETHER_START.x, NETHER_PLATFORM_Y, NETHER_START.z))?.name === 'netherrack', 10_000)
  await waitFor(
    () => bot.entity.onGround === true &&
      Math.abs(bot.entity.position.y - NETHER_STAND_Y) < 0.5 &&
      Math.abs(bot.entity.position.x - 0.5) < 0.5 &&
      Math.abs(bot.entity.position.z - 0.5) < 0.5,
    10_000
  )
  await waitFor(() => Boolean(session.baritone.getWorldProvider().getCurrentWorld()), 5_000)
  await waitFor(
    () => {
      const world = session.baritone.getWorldProvider().getCurrentWorld() as unknown as {
        dimension?: { name?: string; logicalHeight?: number; minY?: number }
      } | null
      return world?.dimension?.name === 'nether' &&
        world.dimension.logicalHeight === 128 &&
        world.dimension.minY === 0
    },
    5_000
  )
  await waitFor(
    () => {
      const slots = (bot.inventory as unknown as { slots?: Array<{ name?: string } | null> }).slots
      return slots?.[6]?.name === 'elytra' && countItem(bot, 'firework_rocket') === 64
    },
    10_000
  )
}

/**
 * Teleports the bot above the start platform and starts fall flying through mineflayer's vanilla
 * `start_fall_flying` action ({@link Bot.elytraFly}). `elytraFly` rejects when called while the
 * server still considers the player grounded, so it is retried until the server marks the
 * player as fall-flying (`bot.entity.elytraFlying`).
 */
export async function takeoffWithElytra(server: ServerHarness, session: BaritoneSession): Promise<void> {
  const bot = session.bot
  const player = bot.username
  server.sendCommand(`execute in minecraft:the_nether run tp ${player} 0.5 125 0.5`)
  await waitFor(
    () => bot.entity.onGround === false && bot.entity.position.y < 124.5,
    5_000
  )

  const deadline = Date.now() + 8_000
  let lastError = ''
  while (Date.now() < deadline) {
    if (bot.entity.elytraFlying === true) return
    if (bot.entity.onGround === true) {
      throw new Error(
        `takeoffWithElytra: bot landed before fall-flying at ${JSON.stringify(bot.entity.position)}`
      )
    }
    try {
      await bot.elytraFly()
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
    }
    await sleep(150)
  }
  throw new Error(
    `takeoffWithElytra: bot did not enter fall-flying within 8000ms; pos=${JSON.stringify(bot.entity.position)} ` +
    `onGround=${String(bot.entity.onGround)} elytraFlying=${String(bot.entity.elytraFlying)} lastError=${lastError}`
  )
}

export interface FlightSampleSummary {
  minDistanceToGoal: number
  maxX: number
  tickGapsMs: number[]
}

export function summarizeFlightSamples(
  samples: readonly PositionSample[],
  goal: PositionLike
): FlightSampleSummary {
  let minDistanceToGoal = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  for (const sample of samples) {
    const dx = sample.x - goal.x
    const dz = sample.z - goal.z
    minDistanceToGoal = Math.min(minDistanceToGoal, Math.hypot(dx, dz))
    maxX = Math.max(maxX, sample.x)
  }
  const tickGapsMs: number[] = []
  for (let i = 1; i < samples.length; i++) {
    tickGapsMs.push(samples[i]!.t - samples[i - 1]!.t)
  }
  return { minDistanceToGoal, maxX, tickGapsMs }
}

export interface TickDurationSummary {
  count: number
  avgMs: number
  p50Ms: number
  p95Ms: number
  maxMs: number
}

export function summarizeDurations (durations: readonly number[]): TickDurationSummary {
  const sorted = [...durations].sort((a, b) => a - b)
  const count = sorted.length
  const at = (fraction: number): number =>
    count === 0 ? 0 : sorted[Math.min(count - 1, Math.floor(fraction * count))]!
  const sum = sorted.reduce((acc, value) => acc + value, 0)
  return {
    count,
    avgMs: count === 0 ? 0 : sum / count,
    p50Ms: at(0.5),
    p95Ms: at(0.95),
    maxMs: count === 0 ? 0 : sorted[count - 1]!
  }
}

/** Collects anything that should never appear in Baritone's log during a clean elytra run. */
export function collectLogProblems (session: BaritoneSession): string[] {
  const problems: string[] = []
  for (const record of session.logs) {
    if (record.level === 'error') {
      problems.push(`error log: ${record.message}`)
    }
    if (record.message.includes('An unhandled exception occurred')) {
      problems.push(`unhandled exception log: ${record.message}`)
    }
    if (
      record.message === 'Failed to compute path to destination' ||
      record.message === 'Failed to recompute segment' ||
      record.message === 'Failed to compute next segment'
    ) {
      problems.push(`path failure log: ${record.message}`)
    }
  }
  return problems
}

export function collectPathProblems (session: BaritoneSession): string[] {
  const problems: string[] = []
  for (const event of session.events) {
    const name = String(event)
    if (name === 'CALC_FAILED' || name === 'NEXT_CALC_FAILED') {
      problems.push(`path event: ${name}`)
    }
  }
  return problems
}

export function hasLogMessage (session: BaritoneSession, message: string): boolean {
  return session.logs.some(record => record.message === message)
}

export function hasLogContaining (session: BaritoneSession, text: string): boolean {
  return session.logs.some(record => record.message.includes(text))
}
