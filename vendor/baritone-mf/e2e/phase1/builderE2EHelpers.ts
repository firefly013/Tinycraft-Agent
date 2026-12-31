// Helpers for the real-server builder/selection E2E suite. Starts a fresh 1.21.4 server per
// test on a free port and stops it in a finally block; uses the shared support/terrain/waiters
// helpers without modifying them.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { Bot } from 'mineflayer'
import { byteArray, comp, int, short, writeUncompressed } from 'prismarine-nbt'
import { Vec3 } from 'vec3'
import { PathEvent } from '../../src/api/event/events/PathEvent'
import { ServerHarness } from '../harness/server'
import { clearArena } from './terrain'
import {
  countItem,
  markSession,
  prepareStart,
  type BaritoneSession,
  type SessionMark
} from './support'
import {
  isWithinBlock,
  waitFor,
  waitForBlockName,
  waitUntilGrounded
} from './waiters'

export async function withE2EServer (
  fn: (server: ServerHarness) => Promise<void>
): Promise<void> {
  const server = await ServerHarness.start({ version: '1.21.4' })
  try {
    await fn(server)
  } finally {
    await server.stop()
  }
}

/** Resets the shared Phase 1 arena, teleports the player to (0,100,0), and waits for readiness. */
export async function prepareBuilderArena (
  server: ServerHarness,
  bot: Bot
): Promise<void> {
  const arena = clearArena(server, bot.username)
  await prepareStart(bot, arena.start, arena.floorY)
}

export async function giveItems (
  server: ServerHarness,
  bot: Bot,
  items: ReadonlyArray<readonly [string, number]>
): Promise<void> {
  for (const [name, count] of items) {
    server.sendCommand(`give ${bot.username} minecraft:${name} ${count}`)
  }
  for (const [name, count] of items) {
    try {
      await waitFor(() => countItem(bot, name) >= count, 5000)
    } catch {
      throw new Error(
        `giveItems(${name} x${count}) timed out; inventory: ` +
        bot.inventory.items().map(item => `${item.name}x${item.count}`).join(', ')
      )
    }
  }
}

export async function setBlockAndWait (
  server: ServerHarness,
  bot: Bot,
  x: number,
  y: number,
  z: number,
  block: string
): Promise<void> {
  server.sendCommand(`setblock ${x} ${y} ${z} minecraft:${block}`)
  await waitForBlockName(bot, new Vec3(x, y, z), block)
}

export async function teleportAndWait (
  server: ServerHarness,
  bot: Bot,
  x: number,
  y: number,
  z: number
): Promise<void> {
  server.sendCommand(`tp ${bot.username} ${x} ${y} ${z}`)
  await waitFor(() => isWithinBlock(bot, x, y, z, 0.25), 5000)
  await waitUntilGrounded(bot)
}

export async function waitForBlocks (
  bot: Bot,
  checks: ReadonlyArray<readonly [number, number, number, string]>,
  timeoutMs: number = 10_000
): Promise<void> {
  const mismatch = (): string | null => {
    for (const [x, y, z, expected] of checks) {
      const actual = bot.blockAt(new Vec3(x, y, z))?.name ?? 'unloaded'
      if (actual !== expected) {
        return `(${x},${y},${z}) expected '${expected}', got '${actual}'`
      }
    }
    return null
  }
  try {
    await waitFor(() => mismatch() === null, timeoutMs)
  } catch {
    throw new Error(`waitForBlocks failed: ${mismatch() ?? 'unknown mismatch'}`)
  }
}

/**
 * Waits for BuilderProcess to log "Done building" and become inactive, then verifies no
 * CALC_FAILED path event was emitted since `mark`.
 */
export async function waitForBuilderDone (
  session: BaritoneSession,
  mark: SessionMark,
  label: string,
  timeoutMs: number = 60_000
): Promise<void> {
  const builder = session.baritone.getBuilderProcess()
  try {
    await waitFor(() => {
      const done = session.logs
        .slice(mark.logs)
        .some(record => record.message === 'Done building')
      return done && !builder.isActive()
    }, timeoutMs)
  } catch (error) {
    const recentLogs = session.logs
      .slice(mark.logs)
      .map(record => `${record.level}: ${record.message}`)
      .slice(-25)
    const failed = session.events.slice(mark.events).filter(event => event === PathEvent.CALC_FAILED)
    throw new Error(
      `${label}: builder did not finish within ${timeoutMs}ms; active=${String(builder.isActive())}, ` +
      `paused=${String(builder.isPaused())}, calcFailed=${failed.length}, logs=[${recentLogs.join(' | ')}]`,
      { cause: error }
    )
  }
  const failed = session.events.slice(mark.events).filter(event => event === PathEvent.CALC_FAILED)
  if (failed.length > 0) {
    throw new Error(`${label}: CALC_FAILED emitted ${failed.length} time(s)`)
  }
}

export interface TempGameLayout {
  parent: string
  dataDir: string
  schematicsDir: string
  cleanup(): void
}

/** Creates <parent>/data as the plugin dataDir (game directory resolves to <parent>) and <parent>/schematics. */
export function createTempGameLayout (): TempGameLayout {
  const parent = mkdtempSync(join(tmpdir(), 'baritone-builder-e2e-'))
  const dataDir = join(parent, 'data')
  const schematicsDir = join(parent, 'schematics')
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(schematicsDir, { recursive: true })
  return {
    parent,
    dataDir,
    schematicsDir,
    cleanup: () => rmSync(parent, { recursive: true, force: true })
  }
}

export function assertLayoutMatchesDataDir (layout: TempGameLayout): void {
  if (dirname(layout.dataDir) !== layout.parent) {
    throw new Error(`layout dataDir parent mismatch: ${layout.dataDir} vs ${layout.parent}`)
  }
}

function signedBytes (bytes: number[]): number[] {
  return bytes.map(value => {
    const v = value & 0xFF
    return v > 127 ? v - 256 : v
  })
}

function encodeVarInt (value: number): number[] {
  const out: number[] = []
  let v = value >>> 0
  while ((v & ~0x7F) !== 0) {
    out.push((v & 0x7F) | 0x80)
    v >>>= 7
  }
  out.push(v)
  return out
}

/**
 * Writes a gzip-compressed Sponge schematic (version 2). `states` is indexed in Sponge block
 * data order `(y * length + z) * width + x` and contains block-state strings such as
 * "minecraft:stone" or "minecraft:oak_stairs[facing=east]".
 */
export function writeSpongeSchematic (
  filePath: string,
  opts: {
    width: number
    height: number
    length: number
    states: readonly string[]
  }
): void {
  const expected = opts.width * opts.height * opts.length
  if (opts.states.length !== expected) {
    throw new Error(`sponge schematic states length ${opts.states.length} != ${expected}`)
  }
  const palette = new Map<string, number>()
  const blockData: number[] = []
  for (const state of opts.states) {
    let index = palette.get(state)
    if (index === undefined) {
      index = palette.size
      palette.set(state, index)
    }
    blockData.push(...encodeVarInt(index))
  }
  const paletteEntries: Record<string, ReturnType<typeof int>> = {}
  for (const [state, index] of palette) {
    paletteEntries[state] = int(index)
  }
  const root = comp({
    Version: int(2),
    Width: short(opts.width),
    Height: short(opts.height),
    Length: short(opts.length),
    Palette: comp(paletteEntries as never),
    BlockData: byteArray(signedBytes(blockData)) as never
  })
  const buffer = gzipSync(writeUncompressed({ ...root, name: '' } as never, 'big'))
  writeFileSync(filePath, buffer)
}

