// Overworld sky arena for the Elytra auto-jump takeoff E2E.
//
// The bot starts grounded on a 1-block-thick platform at y=200 with a large air drop around it.
// A catch floor at y=30 (feet level y=31) gives Baritone's auto-jump walk-off pathfinder a
// deterministic MovementFall to GoalYLevel(31) while leaving the area around the start platform
// open. A landing platform at the destination (x=64, y=170) with a cleared descent bubble makes
// the landing search deterministic once the flight arrives.
//
// All structures are built through server console commands, verified server-side with conditional
// `execute if block` markers while the chunks are force-loaded, then the force loads are released
// and the bot is teleported onto the start platform.

import { Vec3 } from 'vec3'
import type { BaritoneSession } from './support'
import { countItem } from './support'
import type { ServerHarness } from '../harness/server'
import { waitFor, waitForChunksAround, withTimeout } from './waiters'

export const AUTOJUMP_VIEW_DISTANCE = 6
export const AUTOJUMP_START_PLATFORM_Y = 200
export const AUTOJUMP_STAND_Y = 201
export const AUTOJUMP_START = { x: 0, y: AUTOJUMP_STAND_Y, z: 0 }
export const AUTOJUMP_CATCH_FLOOR_Y = 30
export const AUTOJUMP_DESTINATION = { x: 64, y: 185, z: 0 }
export const AUTOJUMP_LANDING_PLATFORM_Y = 170

let markerCounter = 0

function arenaMarker (label: string): string {
  markerCounter += 1
  return `AUTOJUMP_ARENA_${label}_${markerCounter}_${Date.now()}`
}

async function waitForMarker (server: ServerHarness, marker: string, label: string): Promise<void> {
  await withTimeout(
    server.waitForConsoleLine(new RegExp(marker)),
    20_000,
    `server console marker for ${label}`
  )
}

async function waitForChunksLoaded (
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
      server.sendCommand(`execute ${conditions} run say ${marker}`)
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

async function waitForBlock (
  server: ServerHarness,
  x: number,
  y: number,
  z: number,
  block: string,
  label: string
): Promise<void> {
  const marker = arenaMarker('block')
  server.sendCommand(`execute if block ${x} ${y} ${z} minecraft:${block} run say ${marker}`)
  await waitForMarker(server, marker, label)
}

/**
 * Resets the player/environment, gives an elytra + 64 fireworks, builds the sky arena described in
 * the file header, teleports the bot to (0.5, 201, 0.5), and waits until the bot observes the
 * dimension data, chunks, platform blocks, grounded state, world data and inventory.
 */
export async function enterOverworldAutoJumpArena (
  server: ServerHarness,
  session: BaritoneSession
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

  const minForceloadX = -32
  const maxForceloadX = 88
  const minForceloadZ = -32
  const maxForceloadZ = 40
  server.sendCommand(`forceload add ${minForceloadX} ${minForceloadZ} ${maxForceloadX} ${maxForceloadZ}`)

  const chunksToLoad: Array<[number, number]> = []
  for (let cx = minForceloadX >> 4; cx <= maxForceloadX >> 4; cx++) {
    for (let cz = minForceloadZ >> 4; cz <= maxForceloadZ >> 4; cz++) {
      chunksToLoad.push([cx, cz])
    }
  }
  await waitForChunksLoaded(
    server,
    chunksToLoad,
    AUTOJUMP_START_PLATFORM_Y,
    'overworld auto-jump arena chunks'
  )

  // Start platform (feet stand at y=201), open air above it, catch floor at y=30, landing
  // platform at the destination (feet level around y=185) plus a cleared landing bubble.
  server.sendCommand(`fill -8 ${AUTOJUMP_START_PLATFORM_Y} -8 24 ${AUTOJUMP_START_PLATFORM_Y} 24 minecraft:stone`)
  server.sendCommand(`fill -8 ${AUTOJUMP_STAND_Y} -8 24 220 24 minecraft:air`)
  server.sendCommand(
    `fill ${minForceloadX} ${AUTOJUMP_CATCH_FLOOR_Y} ${minForceloadZ} ` +
    `${maxForceloadX} ${AUTOJUMP_CATCH_FLOOR_Y} ${maxForceloadZ} minecraft:stone`
  )
  server.sendCommand(
    `fill 40 ${AUTOJUMP_LANDING_PLATFORM_Y} -16 88 ${AUTOJUMP_LANDING_PLATFORM_Y} 32 minecraft:stone`
  )
  server.sendCommand(
    `fill 52 ${AUTOJUMP_LANDING_PLATFORM_Y + 1} -12 76 195 24 minecraft:air`
  )
  const buildMarker = arenaMarker('build')
  server.sendCommand(`say ${buildMarker}`)
  await waitForMarker(server, buildMarker, 'overworld arena fill')

  await waitForBlock(server, 0, AUTOJUMP_START_PLATFORM_Y, 0, 'stone', 'start platform')
  await waitForBlock(server, 0, AUTOJUMP_STAND_Y + 5, 0, 'air', 'start platform air')
  await waitForBlock(server, 0, AUTOJUMP_CATCH_FLOOR_Y, 0, 'stone', 'catch floor')
  await waitForBlock(server, -9, AUTOJUMP_CATCH_FLOOR_Y, 0, 'stone', 'catch floor west')
  await waitForBlock(
    server,
    AUTOJUMP_DESTINATION.x,
    AUTOJUMP_LANDING_PLATFORM_Y,
    0,
    'stone',
    'landing platform'
  )
  await waitForBlock(
    server,
    AUTOJUMP_DESTINATION.x,
    AUTOJUMP_DESTINATION.y,
    0,
    'air',
    'landing platform air'
  )

  server.sendCommand(`forceload remove ${minForceloadX} ${minForceloadZ} ${maxForceloadX} ${maxForceloadZ}`)
  server.sendCommand(`tp ${player} 0.5 ${AUTOJUMP_STAND_Y} 0.5`)

  const game = bot.game as unknown as {
    dimension?: string
    minY?: number
    height?: number
  }
  await waitFor(() => game.dimension === 'overworld', 15_000)
  await waitFor(() => game.minY === -64 && game.height === 384, 5_000)
  await waitForChunksAround(bot, AUTOJUMP_START.x, AUTOJUMP_START.z, 1, 20_000)
  await waitForChunksAround(bot, AUTOJUMP_DESTINATION.x, AUTOJUMP_DESTINATION.z, 1, 20_000)
  await waitFor(
    () => bot.blockAt(new Vec3(0, AUTOJUMP_START_PLATFORM_Y, 0))?.name === 'stone',
    10_000
  )
  await waitFor(
    () => bot.entity.onGround === true &&
      Math.abs(bot.entity.position.y - AUTOJUMP_STAND_Y) < 0.5 &&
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
      return world?.dimension?.name === 'overworld' &&
        world.dimension.logicalHeight === 384 &&
        world.dimension.minY === -64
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
  await waitFor(() => bot.entity.elytraFlying !== true, 5_000)
}
