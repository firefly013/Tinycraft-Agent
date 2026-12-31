// Shared helpers for the extended real-server E2E suites (commands/goals, extra movements,
// extra processes, reliability). Reuses the Phase 1 support/waiters helpers.

import type { Bot } from 'mineflayer'
import { Vec3 } from 'vec3'
import { PathEvent } from '../../src/api/event/events/PathEvent'
import type { ServerHarness } from '../harness/server'
import { clearArena, FLOOR_Y, STAND_Y } from './terrain'
import type { BaritoneSession, SessionMark } from './support'
import { waitFor, waitForBlockName, waitForChunksAround, waitUntilGrounded, isWithinBlock } from './waiters'

export { FLOOR_Y, STAND_Y }

export function sleep (ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function messagesSince (session: BaritoneSession, mark: SessionMark): string[] {
  return session.logs.slice(mark.logs).map(record => record.message)
}

export function hasLogSince (session: BaritoneSession, mark: SessionMark, substring: string): boolean {
  return messagesSince(session, mark).some(message => message.includes(substring))
}

export function hasExactLogSince (session: BaritoneSession, mark: SessionMark, text: string): boolean {
  return messagesSince(session, mark).some(message => message === text)
}

export async function waitForLog (
  session: BaritoneSession,
  mark: SessionMark,
  substring: string,
  timeoutMs: number,
  label: string
): Promise<void> {
  try {
    await waitFor(() => hasLogSince(session, mark, substring), timeoutMs)
  } catch (error) {
    throw new Error(
      `${label}: log '${substring}' not seen within ${timeoutMs}ms; logs=[${messagesSince(session, mark)
        .slice(-15)
        .join(' | ')}]: ${(error as Error).message}`,
      { cause: error }
    )
  }
}

export function assertNoUnhandled (session: BaritoneSession, mark: SessionMark, label: string): void {
  const bad = messagesSince(session, mark).filter(message =>
    message.includes('An unhandled exception occurred')
  )
  if (bad.length > 0) {
    throw new Error(`${label}: unhandled command exception logged: ${bad.join(' | ')}`)
  }
}

export function assertNoCalcFailed (session: BaritoneSession, mark: SessionMark, label: string): void {
  const events = session.events.slice(mark.events)
  const failed = events.filter(
    event => event === PathEvent.CALC_FAILED || event === PathEvent.NEXT_CALC_FAILED
  )
  if (failed.length > 0) {
    throw new Error(
      `${label}: CALC_FAILED/NEXT_CALC_FAILED emitted ${failed.length} time(s); events=[${events.join(', ')}] ` +
      `logs=[${messagesSince(session, mark).slice(-12).join(' | ')}]`
    )
  }
}

export function blockNameAt (bot: Bot, pos: Vec3): string {
  return bot.blockAt(pos)?.name ?? 'unloaded'
}

export function blockPropsAt (bot: Bot, pos: Vec3): Record<string, unknown> {
  const block = bot.blockAt(pos)
  if (block === null || block === undefined) return {}
  return (block as unknown as { getProperties?: () => Record<string, unknown> }).getProperties?.() ?? {}
}

export function describeBot (session: BaritoneSession): string {
  const p = session.bot.entity.position
  return `pos=(${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}) onGround=${String(session.bot.entity.onGround)} ` +
    `health=${String(session.bot.health)} logs=[${session.logs.slice(-10).map(l => l.message).join(' | ')}]`
}

export async function waitForIdle (session: BaritoneSession, timeoutMs: number, label: string): Promise<void> {
  const pb = session.baritone.getPathingBehavior()
  const cgp = session.baritone.getCustomGoalProcess()
  try {
    await waitFor(() => !pb.isPathing() && pb.getCurrent() === null && pb.getInProgress() === null && !cgp.isActive(), timeoutMs)
  } catch (error) {
    throw new Error(`${label}: pathing did not become idle: ${describeBot(session)}`, { cause: error })
  }
}

/** Polls until the bot stops moving (position change over `windowMs` below maxDistance). */
export async function waitUntilStill (
  bot: Bot,
  timeoutMs: number,
  label: string,
  windowMs: number = 500
): Promise<void> {
  const start = Date.now()
  let last = bot.entity.position.clone()
  let lastChange = Date.now()
  while (Date.now() - start < timeoutMs) {
    await sleep(50)
    const now = bot.entity.position
    if (now.distanceTo(last) > 0.05) {
      last = now.clone()
      lastChange = Date.now()
    } else if (Date.now() - lastChange >= windowMs) {
      return
    }
  }
  throw new Error(`${label}: bot did not stop moving within ${timeoutMs}ms (pos=${bot.entity.position.toString()})`)
}

/** Resets the shared arena, clears entities, teleports the player and waits until ready. */
export async function prepareArena (
  server: ServerHarness,
  bot: Bot,
  options: { yawDeg?: number, clearEntities?: boolean } = {}
): Promise<{ start: Vec3; goal: Vec3 }> {
  clearArena(server, bot.username)
  if (options.clearEntities === true) {
    server.sendCommand('kill @e[type=!player]')
  }
  const yawDeg = options.yawDeg ?? 0
  server.sendCommand(`tp ${bot.username} 0.5 ${STAND_Y} 0.5 ${yawDeg} 0`)
  await waitForChunksAround(bot, 0, 0)
  await waitForBlockName(bot, new Vec3(0, FLOOR_Y, 0), 'stone')
  await waitFor(() => isWithinBlock(bot, 0, STAND_Y, 0, 0.25), 5000)
  await waitUntilGrounded(bot)
  await waitFor(() => {
    const yRot = sessionYRot(bot)
    return Math.abs(yRot - yawDeg) < 5 || Math.abs(Math.abs(yRot - yawDeg) - 360) < 5
  }, 3000).catch(() => {
    // Server teleport yaw updates are best-effort; callers that depend on facing set it explicitly.
  })
  return { start: new Vec3(0, STAND_Y, 0), goal: new Vec3(0, STAND_Y, 12) }
}

function sessionYRot (bot: Bot): number {
  const yawRad = (bot.entity as unknown as { yaw: number }).yaw
  return 180 - yawRad * (180 / Math.PI)
}

/** Sets the local player's Notchian yaw (degrees: 0 = south, 90 = west, 180 = north, -90 = east). */
export async function setPlayerYRot (bot: Bot, yRotDegrees: number): Promise<void> {
  const yawRad = Math.PI - yRotDegrees * (Math.PI / 180)
  await bot.look(yawRad, 0, true)
  // bot.look snaps entity.yaw to a mouse-sensitivity step; align the client value exactly so
  // Baritone's Direction.fromYRot sees the requested quadrant.
  ;(bot.entity as unknown as { yaw: number }).yaw = yawRad
  await sleep(100)
  await waitFor(() => Math.abs((((sessionYRot(bot) - yRotDegrees) % 360) + 540) % 360 - 180) < 5, 2000)
}
