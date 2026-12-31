// Shared harness for the Phase 1 E2E acceptance scenarios.
//
// The plugin under test is loaded from the built bundle (dist/index.js) because the path worker
// entry resolves relative to the bundle's import.meta.url (dist/worker/pathWorker.mjs). Run
// `npm run build` before executing these tests. Types and pure data classes (GoalBlock, PathEvent)
// come from src; the runtime plugin module is imported lazily with a type-only cast to src.

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Bot } from 'mineflayer'
import { Vec3 } from 'vec3'
import { PathEvent } from '../../src/api/event/events/PathEvent'
import type { Baritone } from '../../src/core/Baritone'
import type { LogRecord } from '../../src/mineflayer/logger'
import type { Settings } from '../../src/api/Settings'
import { BotHarness, disconnectBot } from '../harness/bot'
import type { ServerHarness } from '../harness/server'
import { FLOOR_Y } from './terrain'
import {
  isWithinBlock,
  waitFor,
  waitForBlockName,
  waitForChunksAround,
  waitUntilGrounded
} from './waiters'

export type BaritoneModule = typeof import('../../src/index')

let modulePromise: Promise<BaritoneModule> | null = null

/** Loads the built plugin bundle (dist/index.js). Requires `npm run build` first. */
export async function loadBaritoneModule(): Promise<BaritoneModule> {
  if (modulePromise === null) {
    const distPath = fileURLToPath(new URL('../../dist/index.js', import.meta.url))
    if (!existsSync(distPath)) {
      throw new Error(
        `baritone-mf: ${distPath} is missing; run \`npm run build\` before running the e2e suite`
      )
    }
    modulePromise = import(/* @vite-ignore */ pathToFileURL(distPath).href) as Promise<BaritoneModule>
  }
  return modulePromise
}

export interface PositionSample {
  t: number
  x: number
  y: number
  z: number
  onGround: boolean
  isSprinting: boolean
  isSwimming: boolean
  isInWater: boolean
}

export interface SessionOptions {
  username?: string
  dataDir?: string
  /** Enables the plugin's optional chat-command wiring (bot.chat interception). Default false. */
  chatControl?: boolean
  /** Remove the temporary dataDir on close (default true; false when reusing a dir across sessions). */
  cleanupDataDir?: boolean
}

export interface BaritoneSession {
  bot: Bot
  baritone: Baritone
  dataDir: string
  logs: LogRecord[]
  events: PathEvent[]
  eventTimes: number[]
  samples: PositionSample[]
  cleanupDataDir: boolean
}

export interface SessionMark {
  events: number
  logs: number
  samples: number
}

export function makeTempDataDir(prefix: string = 'baritone-e2e-'): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

let sessionCounter = 0

export async function startSession(
  server: ServerHarness,
  options: SessionOptions = {}
): Promise<BaritoneSession> {
  const mod = await loadBaritoneModule()
  const dataDir = options.dataDir ?? makeTempDataDir()
  const logs: LogRecord[] = []
  const events: PathEvent[] = []
  const eventTimes: number[] = []
  const samples: PositionSample[] = []
  const username = options.username ?? `E2E${String(++sessionCounter).padStart(2, '0')}`

  const bot = await BotHarness.connect({
    port: server.port,
    username,
    setup: (b) => {
      const plugin = mod.createBaritonePlugin({
        dataDir,
        chatControl: options.chatControl ?? false,
        logger: (level, message) => {
          logs.push({ level: level as LogRecord['level'], message })
        }
      })
      b.loadPlugin(plugin)
    }
  })

  const baritone = (bot as unknown as { baritone: Baritone }).baritone
  const session: BaritoneSession = {
    bot,
    baritone,
    dataDir,
    logs,
    events,
    eventTimes,
    samples,
    cleanupDataDir: options.cleanupDataDir ?? true
  }

  baritone.getGameEventHandler().registerEventListener({
    onPathEvent: (event) => {
      events.push(event)
      eventTimes.push(Date.now())
    },
    onTick: () => {
      const p = bot.entity.position
      samples.push({
        t: Date.now(),
        x: p.x,
        y: p.y,
        z: p.z,
        onGround: bot.entity.onGround === true,
        isSprinting: (bot.entity as unknown as { isSprinting?: boolean }).isSprinting === true,
        isSwimming: (bot.entity as unknown as { isSwimming?: boolean }).isSwimming === true,
        isInWater: (bot.entity as unknown as { isInWater?: boolean }).isInWater === true
      })
    }
  })

  return session
}

export async function closeSession(session: BaritoneSession): Promise<void> {
  try {
    session.baritone.getPathingBehavior().forceCancel()
  } catch {
    // Shutdown already began (bot ended) or worker gone; disconnect below still runs.
  }
  try {
    await disconnectBot(session.bot)
  } finally {
    if (session.cleanupDataDir) {
      rmSync(session.dataDir, { recursive: true, force: true })
    }
  }
}

export async function withBaritoneSession(
  server: ServerHarness,
  options: SessionOptions,
  fn: (session: BaritoneSession) => Promise<void>
): Promise<void> {
  const session = await startSession(server, options)
  try {
    await fn(session)
  } finally {
    await closeSession(session)
  }
}

export function markSession(session: BaritoneSession): SessionMark {
  return {
    events: session.events.length,
    logs: session.logs.length,
    samples: session.samples.length
  }
}

type SettingName = keyof Settings & string

/**
 * Applies settings through the command manager (same code path users invoke with `set`), and
 * verifies each setting took the expected value.
 */
export function setSettings(
  session: BaritoneSession,
  values: Partial<Record<SettingName, string | number | boolean>>
): void {
  const settings = session.baritone.settings() as unknown as Record<string, { value: unknown }>
  for (const [name, value] of Object.entries(values)) {
    const command = session.baritone.getCommandManager().execute(`set ${name} ${String(value)}`)
    if (command === null) {
      throw new Error(`set ${name} ${String(value)}: command manager returned null`)
    }
    const setting = settings[name]
    if (setting === undefined) {
      throw new Error(`set ${name}: setting not found on Settings`)
    }
    if (setting.value !== value) {
      throw new Error(
        `set ${name} ${String(value)} left value ${String(setting.value)}; logs: ${session.logs
          .slice(-4)
          .map(l => l.message)
          .join(' | ')}`
      )
    }
  }
}

export interface FeetBlock {
  x: number
  y: number
  z: number
}

/** Baritone's playerFeet block position (position + 0.1251 Y offset, floored). */
export function feetBlock(bot: Bot): FeetBlock {
  const p = bot.entity.position
  return {
    x: Math.floor(p.x),
    y: Math.floor(p.y + 0.1251),
    z: Math.floor(p.z)
  }
}

export function isAtFeetBlock(bot: Bot, goal: { x: number; y: number; z: number }): boolean {
  const feet = feetBlock(bot)
  return feet.x === goal.x && feet.y === goal.y && feet.z === goal.z
}

/** Waits for chunks, floor, teleport position, and grounded state after a terrain helper. */
export async function prepareStart(
  bot: Bot,
  start: Vec3,
  floorY: number = FLOOR_Y
): Promise<void> {
  await waitForChunksAround(bot, start.x, start.z)
  await waitForBlockName(bot, new Vec3(start.x, floorY, start.z), 'stone')
  await waitFor(() => isWithinBlock(bot, start.x, start.y, start.z, 0.2), 5000)
  await waitUntilGrounded(bot)
}

/** Waits until every listed block reports the expected name in the bot's world. */
export async function waitBlocks(
  bot: Bot,
  checks: ReadonlyArray<readonly [number, number, number, string]>,
  timeoutMs: number = 10_000
): Promise<void> {
  for (const [x, y, z, name] of checks) {
    await waitForBlockName(bot, new Vec3(x, y, z), name, timeoutMs)
  }
}

export interface ArrivalOptions {
  timeoutMs?: number
  label?: string
}

export interface ArrivalResult {
  /** Which upstream arrival path fired: PathingBehavior AT_GOAL or CustomGoalProcess preempt. */
  via: 'AT_GOAL' | 'CANCELED'
  feet: FeetBlock
}

function summarizeEvents(events: readonly PathEvent[]): string {
  const counts = new Map<PathEvent, number>()
  for (const event of events) {
    counts.set(event, (counts.get(event) ?? 0) + 1)
  }
  return [...counts.entries()].map(([event, count]) => `${event}x${count}`).join(', ') || '<none>'
}

/**
 * Waits for Baritone to stop pathing at `goal` on the ground.
 *
 * Upstream 1.21.4 arrival semantics (see report): CustomGoalProcess#onTick detects
 * `goal.isInGoal(playerFeet) && goal.isInGoal(pathStart)` in PathingControlManager#preTick and
 * returns CANCEL_AND_SET_GOAL after onLostControl clears the goal; PathingControlManager then
 * calls cancelSegmentIfSafe() -> secretInternalSegmentCancel(), so the terminal event is
 * CANCELED (with the "Pathing complete" notification) rather than PathingBehavior's AT_GOAL,
 * which only fires when PathExecutor finishes inside tickPath without preTick catching arrival.
 * Both paths are accepted here; the goal block, grounded state, and stopped pathing are always
 * required.
 */
export async function waitForGoalReached(
  session: BaritoneSession,
  goal: { x: number; y: number; z: number },
  mark: SessionMark,
  options: ArrivalOptions = {}
): Promise<ArrivalResult> {
  const timeoutMs = options.timeoutMs ?? 30_000
  const label = options.label ?? `goal (${goal.x},${goal.y},${goal.z})`
  const bot = session.bot
  const pb = session.baritone.getPathingBehavior()
  const cgp = session.baritone.getCustomGoalProcess()
  const check = (): ArrivalResult | null => {
    const atGoal = isAtFeetBlock(bot, goal) && bot.entity.onGround === true
    if (!atGoal) return null
    if (pb.isPathing() || pb.getCurrent() !== null || cgp.isActive()) return null
    const newEvents = session.events.slice(mark.events)
    const atGoalEvent = newEvents.includes(PathEvent.AT_GOAL)
    const canceled = newEvents.includes(PathEvent.CANCELED)
    const complete = session.logs.slice(mark.logs).some(l => l.message === 'Pathing complete')
    if (atGoalEvent) {
      return { via: 'AT_GOAL', feet: feetBlock(bot) }
    }
    if (canceled && complete) {
      return { via: 'CANCELED', feet: feetBlock(bot) }
    }
    return null
  }
  try {
    return await waitFor(check, timeoutMs)
  } catch (error) {
    const p = bot.entity.position
    const recentLogs = session.logs.slice(mark.logs).map(l => `${l.level}: ${l.message}`).slice(-12)
    const current = pb.getCurrent()
    throw new Error(
      `${label} not reached within ${timeoutMs}ms: pos=(${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}), ` +
      `feet=${JSON.stringify(feetBlock(bot))}, onGround=${String(bot.entity.onGround)}, ` +
      `isPathing=${String(pb.isPathing())}, current=${current === null ? 'null' : 'present'}, ` +
      `inProgress=${pb.getInProgress() === null ? 'null' : 'present'}, customGoalActive=${String(cgp.isActive())}, ` +
      `events=[${summarizeEvents(session.events.slice(mark.events))}], logs=[${recentLogs.join(' | ')}]`
    )
  }
}

export function assertAtGoal(
  session: BaritoneSession,
  goal: { x: number; y: number; z: number },
  message: string
): void {
  const feet = feetBlock(session.bot)
  if (feet.x !== goal.x || feet.y !== goal.y || feet.z !== goal.z || session.bot.entity.onGround !== true) {
    const p = session.bot.entity.position
    throw new Error(
      `${message}: expected grounded feet block (${goal.x},${goal.y},${goal.z}), got feet=${JSON.stringify(feet)} ` +
      `onGround=${String(session.bot.entity.onGround)} pos=(${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)})`
    )
  }
}

/** Counts items of the given name in the bot's inventory (all windows: main + hotbar). */
export function countItem(bot: Bot, name: string): number {
  let total = 0
  for (const item of bot.inventory.items()) {
    if (item.name === name) total += item.count
  }
  return total
}

/** Returns the first inventory item matching `name`, or null. */
export function findItem(bot: Bot, name: string) {
  for (const item of bot.inventory.items()) {
    if (item.name === name) return item
  }
  return null
}

export async function waitForItemCount(bot: Bot, name: string, count: number, timeoutMs: number = 5000): Promise<void> {
  try {
    await waitFor(() => countItem(bot, name) === count, timeoutMs)
  } catch {
    throw new Error(
      `waitForItemCount(${name}=${count}) timed out; inventory: ${bot.inventory
        .items()
        .map(item => `${item.name}x${item.count}`)
        .join(', ') || '<empty>'}`
    )
  }
}

export async function waitForEmptyInventory(bot: Bot, timeoutMs: number = 5000): Promise<void> {
  try {
    await waitFor(() => bot.inventory.items().length === 0, timeoutMs)
  } catch {
    throw new Error(
      `waitForEmptyInventory timed out; inventory: ${bot.inventory
        .items()
        .map(item => `${item.name}x${item.count}`)
        .join(', ')}`
    )
  }
}

/** Waits until the bot is idle (not pathing/done) and clears any active goal. */
export function cancelEverything(session: BaritoneSession): void {
  session.baritone.getPathingBehavior().forceCancel()
}

export { PathEvent, FLOOR_Y }
