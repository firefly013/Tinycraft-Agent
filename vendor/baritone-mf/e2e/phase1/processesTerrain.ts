import { Vec3 } from 'vec3'
import type { ServerHarness } from '../harness/server'
import { clearArena, FLOOR_Y, STAND_Y } from './terrain'

/**
 * Arena builders for the process-command E2E scenarios (Mine/GetToBlock/Follow/Farm/Explore/
 * Backfill). They build on terrain.ts's clearArena convention: stone floor at y = FLOOR_Y,
 * player feet at y = STAND_Y, start (0, STAND_Y, 0), environment reset to peaceful survival.
 */

function setBlock(server: ServerHarness, pos: Vec3, block: string): void {
  server.sendCommand(`setblock ${pos.x} ${pos.y} ${pos.z} ${block}`)
}

export interface ProcessArena {
  start: Vec3
}

export function resetProcessArena(server: ServerHarness, player: string): ProcessArena {
  const arena = clearArena(server, player)
  // Remove stray non-player entities (e.g. naturally spawned passive mobs on the superflat
  // ground) so per-scenario entity scans and follows see only what the scenario spawns.
  server.sendCommand('kill @e[type=!player]')
  return { start: arena.start }
}

export interface MineOreArena extends ProcessArena {
  orePositions: Vec3[]
}

/**
 * Four iron ore blocks in two vertical columns above intact floor, reachable by shaft mining from
 * below (stand at x,z on the floor and mine upward). The floor is untouched so the bot can keep
 * standing grounded while mining.
 */
export function mineOreArena(server: ServerHarness, player: string): MineOreArena {
  const arena = clearArena(server, player)
  server.sendCommand('kill @e[type=!player]')
  const orePositions = [
    new Vec3(4, STAND_Y + 1, 6),
    new Vec3(5, STAND_Y + 1, 6),
    new Vec3(4, STAND_Y + 2, 6),
    new Vec3(5, STAND_Y + 2, 6)
  ]
  for (const pos of orePositions) {
    setBlock(server, pos, 'iron_ore')
  }
  server.sendCommand(`give ${player} iron_pickaxe 1`)
  return { start: arena.start, orePositions }
}

export interface BlockTargetArena extends ProcessArena {
  target: Vec3
}

/** Arena with a single target block placed one block above the floor. */
export function blockTargetArena(
  server: ServerHarness,
  player: string,
  block: string,
  pos: Vec3
): BlockTargetArena {
  const arena = clearArena(server, player)
  server.sendCommand('kill @e[type=!player]')
  setBlock(server, pos, block)
  return { start: arena.start, target: pos }
}

export interface FarmArena extends ProcessArena {
  /** Mature crop block (feet-space block y = STAND_Y) at (1, 100, 1). */
  matureCrop: Vec3
  /** Farmland block at floor level that becomes open once the mature block is harvested. */
  harvestedFarmland: Vec3
  /** Open farmland cell at floor level; its crop position is one block above. */
  openFarmland: Vec3
  /** Open farmland crop position (STAND_Y). */
  openCrop: Vec3
}

function buildFarmPatch(server: ServerHarness, player: string): void {
  clearArena(server, player)
  server.sendCommand('kill @e[type=!player]')
  // Random ticks are disabled so explicitly-placed crop states stay deterministic until
  // FarmProcess acts (bonemeal still grows its target directly). The caller restores the gamerule.
  server.sendCommand('gamerule randomTickSpeed 0')
  for (const x of [1, 2]) {
    setBlock(server, new Vec3(x, FLOOR_Y - 1, 1), 'stone')
    setBlock(server, new Vec3(x, FLOOR_Y, 1), 'farmland[moisture=7]')
  }
}

/**
 * A mature pumpkin at (1, 100, 1) on dirt, one open farmland at (2, 99, 1), pumpkin seeds and an
 * iron axe. Pumpkins are in FarmProcess's harvest table with a full-block shape, so
 * breaking and replanting (pumpkin_stem) exercise the real target interactions end to end.
 */
export function farmPumpkinArena(server: ServerHarness, player: string): FarmArena {
  buildFarmPatch(server, player)
  const matureCrop = new Vec3(1, STAND_Y, 1)
  const harvestedFarmland = new Vec3(1, FLOOR_Y, 1)
  const openFarmland = new Vec3(2, FLOOR_Y, 1)
  const openCrop = new Vec3(2, STAND_Y, 1)
  // Pumpkins grow on dirt beside a stem; keep the block under the fruit as dirt so harvesting
  // (and walking through the cell) cannot trample it into dirt like farmland would.
  setBlock(server, harvestedFarmland, 'dirt')
  setBlock(server, matureCrop, 'pumpkin')
  server.sendCommand(`give ${player} pumpkin_seeds 8`)
  server.sendCommand(`give ${player} iron_axe 1`)
  return { start: new Vec3(0, STAND_Y, 0), matureCrop, harvestedFarmland, openFarmland, openCrop }
}

/** One open farmland at (2, 99, 1) and wheat seeds to plant it. */
export function farmWheatPlantingArena(server: ServerHarness, player: string): FarmArena {
  buildFarmPatch(server, player)
  const matureCrop = new Vec3(1, STAND_Y, 1)
  const harvestedFarmland = new Vec3(1, FLOOR_Y, 1)
  const openFarmland = new Vec3(2, FLOOR_Y, 1)
  const openCrop = new Vec3(2, STAND_Y, 1)
  setBlock(server, new Vec3(1, FLOOR_Y, 1), 'stone')
  server.sendCommand(`give ${player} wheat_seeds 4`)
  return { start: new Vec3(0, STAND_Y, 0), matureCrop, harvestedFarmland, openFarmland, openCrop }
}

/**
 * An immature cocoa pod (age 0) on the east face of a jungle log at (1, 100, 1), with bone meal
 * in the inventory. Cocoa is in FarmProcess's harvest table and is bonemealable, and unlike
 * wheat/carrots its collision shape is non-empty in prismarine-block, so the targeting ray
 * trace can hit it. The caller disables replantCrops so the scenario isolates bonemeal/harvest
 * without jungle-log replanting goals.
 */
export function farmCocoaArena(server: ServerHarness, player: string): FarmArena {
  clearArena(server, player)
  server.sendCommand('kill @e[type=!player]')
  server.sendCommand('gamerule randomTickSpeed 0')
  const logPos = new Vec3(1, STAND_Y, 1)
  const crop = new Vec3(0, STAND_Y, 1)
  setBlock(server, logPos, 'jungle_log')
  setBlock(server, crop, 'cocoa[age=0,facing=east]')
  server.sendCommand(`give ${player} bone_meal 4`)
  return {
    start: new Vec3(0, STAND_Y, 0),
    matureCrop: crop,
    harvestedFarmland: new Vec3(0, FLOOR_Y, 1),
    openFarmland: new Vec3(0, FLOOR_Y, 1),
    openCrop: crop
  }
}

export interface ExploreGroundArena {
  /** Feet position on the natural superflat ground after teleport. */
  start: Vec3
  /** Grass block top cell of the superflat ground. */
  groundBlock: Vec3
}

/**
 * Explore runs on the natural superflat ground (grass top block y = -61, feet y = -60) rather
 * than the floating stone arena, so the bot can path toward far uncached chunks indefinitely
 * without falling off an arena edge. Also disables mob spawning and resets the environment.
 */
export function exploreGroundArena(server: ServerHarness, player: string): ExploreGroundArena {
  server.sendCommand('gamerule doDaylightCycle false')
  server.sendCommand('gamerule doWeatherCycle false')
  server.sendCommand('gamerule doMobSpawning false')
  server.sendCommand('time set day')
  server.sendCommand('weather clear')
  server.sendCommand('difficulty peaceful')
  server.sendCommand(`gamemode survival ${player}`)
  server.sendCommand(`effect clear ${player}`)
  server.sendCommand(`clear ${player}`)
  server.sendCommand(`tp ${player} 0 -59 0`)
  return {
    start: new Vec3(0.5, -60, 0.5),
    groundBlock: new Vec3(0, -61, 0)
  }
}

export function giveItem(server: ServerHarness, player: string, item: string, count: number = 1): void {
  server.sendCommand(`give ${player} ${item} ${count}`)
}
