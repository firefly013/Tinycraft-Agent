// Helpers shared by the selection / waypoints / persistence / dimension E2E scenarios.

import { readFileSync } from 'node:fs'
import type { Bot } from 'mineflayer'
import { Vec3 } from 'vec3'
import { PathEvent } from '../../src/api/event/events/PathEvent'
import { ByteReader } from '../../src/cache/CacheFiles'
import type { IWaypoint } from '../../src/api/cache/IWaypoint'
import type { WorldData } from '../../src/cache/WorldData'
import type { LogRecord } from '../../src/mineflayer/logger'
import type { ServerHarness } from '../harness/server'
import type { BaritoneSession, SessionMark } from './support'
import { waitFor } from './waiters'

let syncCounter = 0

/**
 * Sends a unique `say` marker and waits for it to appear on the server console. Everything sent
 * before the marker has been processed by the server tick thread when this resolves.
 */
export async function syncServer (server: ServerHarness, label: string = 'SYNC'): Promise<string> {
  const token = `BARITE_${label}_${Date.now()}_${++syncCounter}`
  server.sendCommand(`say ${token}`)
  return await server.waitForConsoleLine(new RegExp(token))
}

/** Sends server console commands and waits until the server has processed all of them. */
export async function runServerCommands (
  server: ServerHarness,
  commands: readonly string[],
  label: string = 'CMD'
): Promise<void> {
  for (const command of commands) {
    server.sendCommand(command)
  }
  await syncServer(server, label)
}

export function blockNameAt (bot: Bot, x: number, y: number, z: number): string {
  const block = bot.blockAt(new Vec3(x, y, z))
  return block?.name ?? 'unloaded'
}

export function expectBlock (
  bot: Bot,
  x: number,
  y: number,
  z: number,
  expected: string,
  label: string
): void {
  const actual = blockNameAt(bot, x, y, z)
  if (actual !== expected) {
    throw new Error(`${label}: block at (${x},${y},${z}) expected '${expected}', got '${actual}'`)
  }
}

export async function waitForBlocks (
  bot: Bot,
  checks: ReadonlyArray<readonly [number, number, number, string]>,
  timeoutMs: number = 30_000,
  label: string = 'blocks'
): Promise<void> {
  try {
    await waitFor(
      () => checks.every(([x, y, z, name]) => blockNameAt(bot, x, y, z) === name),
      timeoutMs,
      100
    )
  } catch (error) {
    const observed = checks.map(([x, y, z, name]) => `(${x},${y},${z}) expected ${name} got ${blockNameAt(bot, x, y, z)}`)
    throw new Error(`${label}: blocks not reached: ${observed.join('; ')}: ${(error as Error).message}`)
  }
}

export function logsSince (
  session: BaritoneSession,
  mark: SessionMark,
  predicate?: (record: LogRecord) => boolean
): LogRecord[] {
  const slice = session.logs.slice(mark.logs)
  return predicate === undefined ? slice : slice.filter(predicate)
}

export function hasLogSince (
  session: BaritoneSession,
  mark: SessionMark,
  message: string
): boolean {
  return session.logs.slice(mark.logs).some(record => record.message === message)
}

export function hasLogContainingSince (
  session: BaritoneSession,
  mark: SessionMark,
  substring: string
): boolean {
  return session.logs.slice(mark.logs).some(record => record.message.includes(substring))
}

export async function waitForLog (
  session: BaritoneSession,
  mark: SessionMark,
  message: string,
  timeoutMs: number = 5000
): Promise<void> {
  try {
    await waitFor(() => hasLogSince(session, mark, message), timeoutMs, 50)
  } catch (error) {
    const recent = session.logs.slice(mark.logs).map(record => `${record.level}: ${record.message}`).slice(-15)
    throw new Error(
      `waitForLog(${JSON.stringify(message)}) timed out: recent logs=[${recent.join(' | ')}]: ${(error as Error).message}`
    )
  }
}

export function assertNoCalcFailed (
  session: BaritoneSession,
  mark: SessionMark,
  label: string
): void {
  const failed = session.events.slice(mark.events).filter(
    event => event === PathEvent.CALC_FAILED || event === PathEvent.NEXT_CALC_FAILED
  )
  if (failed.length > 0) {
    throw new Error(`${label}: CALC_FAILED/NEXT_CALC_FAILED emitted ${failed.length} time(s)`)
  }
}

export function assertNoErrorLogs (session: BaritoneSession, label: string): void {
  const bad = session.logs.filter(
    record =>
      record.level === 'error' ||
      record.message.includes('An unhandled exception occurred') ||
      record.message.includes('failed to terminate old')
  )
  if (bad.length > 0) {
    throw new Error(
      `${label}: unexpected error logs: ${bad.map(record => `${record.level}: ${record.message}`).join(' | ')}`
    )
  }
}

export interface WorkerClientState {
  worker: unknown | null
}

/** Path worker client instance for the current world (private field read for lifecycle assertions). */
export function pathWorkerClient (session: BaritoneSession): WorkerClientState {
  const client = (session.baritone as unknown as { pathWorker?: WorkerClientState | null }).pathWorker ?? null
  if (client === null) {
    throw new Error('pathWorker is null')
  }
  return client
}

export function packerClient (session: BaritoneSession): WorkerClientState {
  const client = (session.baritone as unknown as { packerClient?: WorkerClientState | null }).packerClient ?? null
  if (client === null) {
    throw new Error('packerClient is null')
  }
  return client
}

export function assertDimensionDirectoryTail (directory: string, tail: string, label: string): void {
  const normalized = directory.replaceAll('\\', '/')
  if (!normalized.endsWith(`/minecraft/${tail}`)) {
    throw new Error(`${label}: expected world directory to end with /minecraft/${tail}, got ${directory}`)
  }
}

// The plugin under test runs from the built bundle, so its WaypointTag instances are not the
// same object identities as the src imports; filter via the tag's public name instead of getByTag().
export function waypointsByTagName (world: WorldData, tagName: string): IWaypoint[] {
  return [...world.getWaypoints().getAllWaypoints()].filter(waypoint => waypoint.getTag().name === tagName)
}

export interface WaypointFileEntry {
  name: string
  timestamp: number
  x: number
  y: number
  z: number
}

export interface WaypointFileSummary {
  magic: bigint
  count: bigint
  entries: WaypointFileEntry[]
}

/** Parses the upstream DataOutputStream waypoint format written to `<tag>.mp4`. */
export function readWaypointFile (filePath: string): WaypointFileSummary {
  const input = new ByteReader(readFileSync(filePath))
  const magic = input.readLong()
  const count = input.readLong()
  const entries: WaypointFileEntry[] = []
  for (let i = 0; i < Number(count); i++) {
    const name = input.readUTF()
    const timestamp = Number(input.readLong())
    const x = input.readInt()
    const y = input.readInt()
    const z = input.readInt()
    entries.push({ name, timestamp, x, y, z })
  }
  return { magic, count, entries }
}

export interface BotGameState {
  dimension?: string
  minY?: number
  height?: number
}

export function botGameState (session: BaritoneSession): BotGameState {
  return session.bot.game as unknown as BotGameState
}

export interface DimensionExpectation {
  /** mineflayer bot.game.dimension value (without the minecraft: namespace). */
  gameDimension: string
  minY: number
  height: number
  /** Baritone DimensionInfo fields. */
  name: 'overworld' | 'nether' | 'end'
  logicalHeight: number
  directoryTail: string
}

export async function waitForGameDimension (
  session: BaritoneSession,
  expected: DimensionExpectation,
  timeoutMs: number = 15_000
): Promise<void> {
  const bot = session.bot
  const label = `${expected.gameDimension} (minY ${expected.minY}, height ${expected.height})`
  try {
    await waitFor(() => {
      const game = bot.game as unknown as { dimension?: string; minY?: number; height?: number }
      return game.dimension === expected.gameDimension &&
        game.minY === expected.minY &&
        game.height === expected.height
    }, timeoutMs, 50)
  } catch (error) {
    const game = bot.game as unknown as { dimension?: string; minY?: number; height?: number }
    const p = bot.entity.position
    throw new Error(
      `bot.game never became ${label}: got dimension=${String(game.dimension)} minY=${String(game.minY)} ` +
      `height=${String(game.height)} pos=(${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}): ${(error as Error).message}`
    )
  }
}

export async function waitForWorldDimension (
  session: BaritoneSession,
  expected: { name: 'overworld' | 'nether' | 'end'; logicalHeight: number; minY: number },
  timeoutMs: number = 10_000
): Promise<WorldData> {
  const provider = session.baritone.getWorldProvider()
  try {
    return await waitFor(() => {
      const world = provider.getCurrentWorld()
      if (world === null) return null
      return world.dimension.name === expected.name &&
        world.dimension.logicalHeight === expected.logicalHeight &&
        world.dimension.minY === expected.minY
        ? world
        : null
    }, timeoutMs, 50)
  } catch (error) {
    const world = provider.getCurrentWorld()
    throw new Error(
      `world provider never became ${expected.name} ${expected.logicalHeight}/${expected.minY}: ` +
      `got ${world === null ? 'null' : JSON.stringify(world.dimension)}: ${(error as Error).message}`
    )
  }
}
