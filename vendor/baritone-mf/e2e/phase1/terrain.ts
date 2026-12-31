import { Vec3 } from 'vec3'
import type { ServerHarness } from '../harness/server'

/**
 * Fixed arena convention for Phase 1 E2E scenarios.
 *
 * All arenas live high above the default superflat ground so they do not depend on the world
 * generator preset. The stone floor top surface is block y = FLOOR_Y, so a standing player's feet
 * are at y = STAND_Y (a GoalBlock at (x, STAND_Y, z) matches the feet block). Every helper first
 * resets the environment and clears/rebuilds its region, so calling it repeatedly is idempotent.
 */
export const FLOOR_Y = 99
export const STAND_Y = FLOOR_Y + 1

export const ARENA_MIN_X = -4
export const ARENA_MAX_X = 24
export const ARENA_MIN_Z = -4
export const ARENA_MAX_Z = 24
export const ARENA_CLEAR_MIN_Y = 80
export const ARENA_CLEAR_MAX_Y = 112

const MAX_FILL_VOLUME = 30000

export interface BlockBox {
  min: Vec3
  max: Vec3
}

export interface ArenaResult {
  start: Vec3
  goal: Vec3
}

export interface ClearArenaResult {
  start: Vec3
  bounds: BlockBox
  floorY: number
}

export interface ObstacleWallArena extends ArenaResult {
  wall: BlockBox
}

export interface StepAscendArena extends ArenaResult {
  step: BlockBox
  stepHeight: number
}

export interface PillarArena extends ArenaResult {
  pillar: BlockBox
  pillarHeight: number
  blocksGiven: string
}

export interface ParkourGapArena extends ArenaResult {
  /** Blocks from the takeoff block to the landing block (Baritone MovementParkour distance). */
  stride: number
  /** Number of empty blocks between the takeoff and landing blocks (stride - 1). */
  airGap: number
  landing: Vec3
  gap: BlockBox
}

export interface ParkourPlaceArena extends ArenaResult {
  placeAt: Vec3
  support: Vec3
  landing: Vec3
  blocksGiven: string
  requiresAllowParkourPlace: boolean
}

export interface WaterPoolArena extends ArenaResult {
  pool: BlockBox
  water: BlockBox
  exit: Vec3
}

export interface LadderColumnArena extends ArenaResult {
  ladder: BlockBox
  platform: BlockBox
  height: number
}

export interface VineColumnArena extends ArenaResult {
  vine: BlockBox
  platform: BlockBox
  height: number
}

export interface DigThroughWallArena extends ArenaResult {
  wall: BlockBox
  wallBlock: string
  tool: string
}

export interface BridgePlaceArena extends ArenaResult {
  gap: BlockBox
  landing: Vec3
  bridgeCells: Vec3[]
  blocksGiven: string
  requiresAllowPlace: boolean
}

export interface SafeDropArena extends ArenaResult {
  dropHeight: number
  landingFloor: BlockBox
  /** Setting values the scenario must apply for Baritone to accept this drop as safe. */
  requiredSettings: { maxFallHeightNoWater: number }
}

export interface WaterBucketDropArena extends ArenaResult {
  dropHeight: number
  landingFloor: BlockBox
  itemGiven: string
  waterCell: Vec3
}

export interface LongDistanceLaneArena extends ArenaResult {
  distance: number
  lane: BlockBox
  floorY: number
}

const DEFAULT_START = new Vec3(0, STAND_Y, 0)

function fillBox(server: ServerHarness, min: Vec3, max: Vec3, block: string): void {
  const x1 = Math.min(min.x, max.x)
  const x2 = Math.max(min.x, max.x)
  const y1 = Math.min(min.y, max.y)
  const y2 = Math.max(min.y, max.y)
  const z1 = Math.min(min.z, max.z)
  const z2 = Math.max(min.z, max.z)
  const area = (x2 - x1 + 1) * (y2 - y1 + 1)
  const maxDepth = Math.max(1, Math.floor(MAX_FILL_VOLUME / area))
  for (let zStart = z1; zStart <= z2; zStart += maxDepth) {
    const zEnd = Math.min(z2, zStart + maxDepth - 1)
    server.sendCommand(`fill ${x1} ${y1} ${zStart} ${x2} ${y2} ${zEnd} ${block}`)
  }
}

function setBlock(server: ServerHarness, pos: Vec3, block: string): void {
  server.sendCommand(`setblock ${pos.x} ${pos.y} ${pos.z} ${block}`)
}

function teleport(server: ServerHarness, player: string, pos: Vec3): void {
  server.sendCommand(`tp ${player} ${pos.x} ${pos.y} ${pos.z}`)
}

function give(server: ServerHarness, player: string, item: string, count: number = 1): void {
  server.sendCommand(`give ${player} ${item} ${count}`)
}

function resetEnvironment(server: ServerHarness, player: string): void {
  server.sendCommand('gamerule doDaylightCycle false')
  server.sendCommand('gamerule doWeatherCycle false')
  server.sendCommand('gamerule doMobSpawning false')
  server.sendCommand('time set day')
  server.sendCommand('weather clear')
  server.sendCommand('difficulty peaceful')
  server.sendCommand(`gamemode survival ${player}`)
  server.sendCommand(`effect clear ${player}`)
  server.sendCommand(`clear ${player}`)
}

function resetArena(server: ServerHarness, player: string): void {
  resetEnvironment(server, player)
  fillBox(
    server,
    new Vec3(ARENA_MIN_X, ARENA_CLEAR_MIN_Y, ARENA_MIN_Z),
    new Vec3(ARENA_MAX_X, ARENA_CLEAR_MAX_Y, ARENA_MAX_Z),
    'air'
  )
  fillBox(
    server,
    new Vec3(ARENA_MIN_X, FLOOR_Y, ARENA_MIN_Z),
    new Vec3(ARENA_MAX_X, FLOOR_Y, ARENA_MAX_Z),
    'stone'
  )
}

function arenaBounds(): BlockBox {
  return {
    min: new Vec3(ARENA_MIN_X, ARENA_CLEAR_MIN_Y, ARENA_MIN_Z),
    max: new Vec3(ARENA_MAX_X, ARENA_CLEAR_MAX_Y, ARENA_MAX_Z)
  }
}

function box(min: Vec3, max: Vec3): BlockBox {
  return { min, max }
}

export function clearArena(server: ServerHarness, player: string): ClearArenaResult {
  resetArena(server, player)
  teleport(server, player, DEFAULT_START)
  return { start: DEFAULT_START.clone(), bounds: arenaBounds(), floorY: FLOOR_Y }
}

export function obstacleWallArena(server: ServerHarness, player: string): ObstacleWallArena {
  resetArena(server, player)
  const start = new Vec3(0, STAND_Y, 0)
  const goal = new Vec3(0, STAND_Y, 12)
  const wall = box(new Vec3(-4, STAND_Y, 6), new Vec3(2, STAND_Y + 1, 6))
  fillBox(server, wall.min, wall.max, 'stone')
  teleport(server, player, start)
  return { start, goal, wall }
}

export function stepAscendArena(server: ServerHarness, player: string): StepAscendArena {
  resetArena(server, player)
  const start = new Vec3(0, STAND_Y, 0)
  const goal = new Vec3(0, STAND_Y + 1, 10)
  const step = box(
    new Vec3(ARENA_MIN_X, STAND_Y, 5),
    new Vec3(ARENA_MAX_X, STAND_Y, ARENA_MAX_Z)
  )
  fillBox(server, step.min, step.max, 'stone')
  teleport(server, player, start)
  return { start, goal, step, stepHeight: 1 }
}

export function pillarArena(server: ServerHarness, player: string): PillarArena {
  resetArena(server, player)
  const start = new Vec3(0, STAND_Y, 2)
  const goal = new Vec3(0, STAND_Y + 2, 8)
  const pillar = box(new Vec3(-3, STAND_Y, 6), new Vec3(3, STAND_Y + 1, 12))
  fillBox(server, pillar.min, pillar.max, 'stone')
  give(server, player, 'dirt', 64)
  teleport(server, player, start)
  return { start, goal, pillar, pillarHeight: 2, blocksGiven: 'dirt' }
}

/**
 * Builds a full-width gap. `stride` is the jump distance in blocks from the takeoff block to the
 * landing block: stride 2/3/4 means 1/2/3 empty blocks of air, matching Baritone MovementParkour.
 */
export function parkourGapArena(
  server: ServerHarness,
  player: string,
  stride: 2 | 3 | 4
): ParkourGapArena {
  if (stride !== 2 && stride !== 3 && stride !== 4) {
    throw new RangeError(`parkour stride must be 2, 3 or 4, got ${String(stride)}`)
  }
  resetArena(server, player)
  const start = new Vec3(0, STAND_Y, 0)
  const landing = new Vec3(0, STAND_Y, stride)
  const goal = new Vec3(0, STAND_Y, stride + 2)
  const gap = box(
    new Vec3(ARENA_MIN_X, ARENA_CLEAR_MIN_Y, 1),
    new Vec3(ARENA_MAX_X, FLOOR_Y, stride - 1)
  )
  fillBox(server, new Vec3(ARENA_MIN_X, FLOOR_Y, 1), new Vec3(ARENA_MAX_X, FLOOR_Y, stride - 1), 'air')
  teleport(server, player, start)
  return {
    start,
    goal,
    stride,
    airGap: stride - 1,
    landing,
    gap
  }
}

export function parkourPlaceArena(server: ServerHarness, player: string): ParkourPlaceArena {
  resetArena(server, player)
  const start = new Vec3(0, STAND_Y, 0)
  const goal = new Vec3(0, STAND_Y, 10)
  const placeAt = new Vec3(0, FLOOR_Y, 4)
  const support = new Vec3(0, FLOOR_Y - 1, 4)
  const landing = new Vec3(0, STAND_Y, 7)
  fillBox(server, new Vec3(ARENA_MIN_X, FLOOR_Y, 1), new Vec3(ARENA_MAX_X, FLOOR_Y, 6), 'air')
  setBlock(server, support, 'stone')
  give(server, player, 'dirt', 64)
  teleport(server, player, start)
  return {
    start,
    goal,
    placeAt,
    support,
    landing,
    blocksGiven: 'dirt',
    requiresAllowParkourPlace: true
  }
}

export function waterPoolArena(server: ServerHarness, player: string): WaterPoolArena {
  resetArena(server, player)
  const start = new Vec3(0, STAND_Y, 0)
  const goal = new Vec3(0, STAND_Y, 12)
  const exit = new Vec3(0, STAND_Y, 9)
  const pool = box(
    new Vec3(ARENA_MIN_X, FLOOR_Y - 2, 4),
    new Vec3(ARENA_MAX_X, FLOOR_Y, 8)
  )
  const water = box(
    new Vec3(ARENA_MIN_X, FLOOR_Y - 1, 4),
    new Vec3(ARENA_MAX_X, FLOOR_Y, 8)
  )
  fillBox(
    server,
    new Vec3(ARENA_MIN_X, FLOOR_Y - 2, 4),
    new Vec3(ARENA_MAX_X, FLOOR_Y - 2, 8),
    'stone'
  )
  fillBox(server, water.min, water.max, 'water')
  teleport(server, player, start)
  return { start, goal, pool, water, exit }
}

export function ladderColumnArena(server: ServerHarness, player: string): LadderColumnArena {
  resetArena(server, player)
  const start = new Vec3(0, STAND_Y, 0)
  const goal = new Vec3(0, STAND_Y + 5, 6)
  const ladder = box(new Vec3(0, STAND_Y, 4), new Vec3(0, STAND_Y + 4, 4))
  const platform = box(new Vec3(-2, STAND_Y + 4, 5), new Vec3(2, STAND_Y + 4, 8))
  fillBox(server, new Vec3(0, STAND_Y, 5), new Vec3(0, STAND_Y + 3, 5), 'stone')
  fillBox(server, platform.min, platform.max, 'stone')
  // The support column is south (z=5) of the ladder block; vanilla LadderBlock FACING points
  // away from its backing wall, so a wall on the south side is attached by facing=north.
  fillBox(server, ladder.min, ladder.max, 'ladder[facing=north]')
  teleport(server, player, start)
  return { start, goal, ladder, platform, height: 5 }
}

export function vineColumnArena(server: ServerHarness, player: string): VineColumnArena {
  resetArena(server, player)
  const start = new Vec3(0, STAND_Y, 0)
  const goal = new Vec3(0, STAND_Y + 5, 6)
  const vine = box(new Vec3(0, STAND_Y, 4), new Vec3(0, STAND_Y + 4, 4))
  const platform = box(new Vec3(-2, STAND_Y + 4, 5), new Vec3(2, STAND_Y + 4, 8))
  fillBox(server, new Vec3(0, STAND_Y, 5), new Vec3(0, STAND_Y + 3, 5), 'stone')
  fillBox(server, platform.min, platform.max, 'stone')
  fillBox(server, vine.min, vine.max, 'vine[south=true]')
  teleport(server, player, start)
  return { start, goal, vine, platform, height: 5 }
}

export function digThroughWallArena(server: ServerHarness, player: string): DigThroughWallArena {
  resetArena(server, player)
  const start = new Vec3(0, STAND_Y, 0)
  const goal = new Vec3(0, STAND_Y, 10)
  const wall = box(new Vec3(ARENA_MIN_X, STAND_Y, 5), new Vec3(ARENA_MAX_X, STAND_Y + 2, 5))
  fillBox(server, wall.min, wall.max, 'stone')
  give(server, player, 'iron_pickaxe', 1)
  teleport(server, player, start)
  return { start, goal, wall, wallBlock: 'stone', tool: 'iron_pickaxe' }
}

export function bridgePlaceArena(server: ServerHarness, player: string): BridgePlaceArena {
  resetArena(server, player)
  const start = new Vec3(0, STAND_Y, 0)
  const goal = new Vec3(0, STAND_Y, 10)
  const landing = new Vec3(0, STAND_Y, 7)
  const gap = box(
    new Vec3(ARENA_MIN_X, ARENA_CLEAR_MIN_Y, 1),
    new Vec3(ARENA_MAX_X, FLOOR_Y, 6)
  )
  fillBox(server, new Vec3(ARENA_MIN_X, FLOOR_Y, 1), new Vec3(ARENA_MAX_X, FLOOR_Y, 6), 'air')
  const bridgeCells: Vec3[] = []
  for (let z = 1; z <= 6; z++) bridgeCells.push(new Vec3(0, FLOOR_Y, z))
  give(server, player, 'dirt', 64)
  teleport(server, player, start)
  return { start, goal, gap, landing, bridgeCells, blocksGiven: 'dirt', requiresAllowPlace: true }
}

/**
 * Builds a start ledge and a lower landing floor `dropHeight` blocks down.
 * A 4-block drop needs `maxFallHeightNoWater >= 4` (Baritone's default is 3).
 */
export function safeDropArena(
  server: ServerHarness,
  player: string,
  dropHeight: number = 4
): SafeDropArena {
  if (!Number.isInteger(dropHeight) || dropHeight < 1) {
    throw new RangeError(`dropHeight must be a positive integer, got ${String(dropHeight)}`)
  }
  resetArena(server, player)
  const landingY = FLOOR_Y - dropHeight
  const start = new Vec3(0, STAND_Y, 0)
  const goal = new Vec3(0, landingY + 1, 8)
  const landingFloor = box(
    new Vec3(ARENA_MIN_X, landingY, 1),
    new Vec3(ARENA_MAX_X, landingY, ARENA_MAX_Z)
  )
  fillBox(server, new Vec3(ARENA_MIN_X, FLOOR_Y, 1), new Vec3(ARENA_MAX_X, FLOOR_Y, ARENA_MAX_Z), 'air')
  fillBox(server, landingFloor.min, landingFloor.max, 'stone')
  teleport(server, player, start)
  return {
    start,
    goal,
    dropHeight,
    landingFloor,
    requiredSettings: { maxFallHeightNoWater: dropHeight }
  }
}

export function waterBucketDropArena(
  server: ServerHarness,
  player: string,
  dropHeight: number = 5
): WaterBucketDropArena {
  if (!Number.isInteger(dropHeight) || dropHeight < 1) {
    throw new RangeError(`dropHeight must be a positive integer, got ${String(dropHeight)}`)
  }
  resetArena(server, player)
  const landingY = FLOOR_Y - dropHeight
  const start = new Vec3(0, STAND_Y, 0)
  const goal = new Vec3(0, landingY + 1, 8)
  const landingFloor = box(
    new Vec3(ARENA_MIN_X, landingY, 1),
    new Vec3(ARENA_MAX_X, landingY, ARENA_MAX_Z)
  )
  fillBox(server, new Vec3(ARENA_MIN_X, FLOOR_Y, 1), new Vec3(ARENA_MAX_X, FLOOR_Y, ARENA_MAX_Z), 'air')
  fillBox(server, landingFloor.min, landingFloor.max, 'stone')
  give(server, player, 'water_bucket', 1)
  teleport(server, player, start)
  return {
    start,
    goal,
    dropHeight,
    landingFloor,
    itemGiven: 'water_bucket',
    waterCell: new Vec3(0, landingY + 1, 8)
  }
}

/**
 * Builds a straight 9-wide lane from z = -8 through `distance + 8`, force-loading the chunks while
 * filling and then releasing them so they unload naturally while the bot walks.
 */
export function longDistanceLaneArena(
  server: ServerHarness,
  player: string,
  distance: number = 240
): LongDistanceLaneArena {
  if (!Number.isInteger(distance) || distance < 1) {
    throw new RangeError(`distance must be a positive integer, got ${String(distance)}`)
  }
  resetEnvironment(server, player)
  const minX = -4
  const maxX = 4
  const minZ = -8
  const maxZ = distance + 8
  const clearMinY = ARENA_CLEAR_MIN_Y
  const clearMaxY = ARENA_CLEAR_MAX_Y - 4
  server.sendCommand(`forceload add ${minX} ${minZ} ${maxX} ${maxZ}`)
  fillBox(
    server,
    new Vec3(minX, clearMinY, minZ),
    new Vec3(maxX, clearMaxY, maxZ),
    'air'
  )
  const lane = box(
    new Vec3(minX, FLOOR_Y, minZ),
    new Vec3(maxX, FLOOR_Y, maxZ)
  )
  fillBox(server, lane.min, lane.max, 'stone')
  server.sendCommand(`forceload remove ${minX} ${minZ} ${maxX} ${maxZ}`)
  const start = new Vec3(0, STAND_Y, 0)
  const goal = new Vec3(0, STAND_Y, distance)
  teleport(server, player, start)
  return { start, goal, distance, lane, floorY: FLOOR_Y }
}
