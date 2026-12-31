// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/goals/Goal.java
// Shared support for the TypeScript goal port: the worker-safe codec registry, the active
// settings consulted by goal heuristics, and coordinate/JSON helpers.

import { BlockPos } from '../../utils/BlockPos'
import { Settings } from '../../Settings'
import type { WorldLike } from '../../utils/WorldLike'
import type { Goal, GoalJSON } from './Goal'

/** Optional extension for goals whose isInGoal depends on the world (LOS, placement faces...). */
export interface WorldAwareGoal extends Goal {
  isInGoalWithWorld(x: number, y: number, z: number, world: WorldLike): boolean
}

/** Evaluates a goal against a world when it supports world-aware evaluation. */
export function goalIsInGoal (
  goal: Goal,
  x: number,
  y: number,
  z: number,
  world?: WorldLike | null
): boolean {
  if (world !== undefined && world !== null) {
    const aware = goal as Partial<WorldAwareGoal>
    if (typeof aware.isInGoalWithWorld === 'function') {
      return aware.isInGoalWithWorld(x, y, z, world)
    }
  }
  return goal.isInGoal(x, y, z)
}

// A Symbol.for-backed map keeps codec registrations shared between module copies in the
// same thread. The built worker bundle carries its own goalSupport instance while a user's
// workerSetupModule may import the main package entry (another copy); without a shared
// registry, registerGoalCodec calls from the setup module would never reach the worker's
// goalFromJSON.
const CODECS_KEY = Symbol.for('baritone-mf.goalCodecs')
type GoalCodec = (json: GoalJSON) => Goal

function goalCodecs (): Map<string, GoalCodec> {
  const host = globalThis as unknown as Record<symbol, unknown>
  const existing = host[CODECS_KEY]
  if (existing instanceof Map) {
    return existing as Map<string, GoalCodec>
  }
  if (existing !== undefined) {
    throw new Error('Global goal codec registry is not a Map')
  }
  const codecs = new Map<string, GoalCodec>()
  host[CODECS_KEY] = codecs
  return codecs
}

export function registerGoalCodec (type: string, fromJSON: GoalCodec): void {
  if (typeof type !== 'string' || type.length === 0) {
    throw new Error('Goal codec type must be a non-empty string')
  }
  goalCodecs().set(type, fromJSON)
}

export function goalFromJSON (json: GoalJSON): Goal {
  if (json === null || typeof json !== 'object' || Array.isArray(json) || typeof json.type !== 'string') {
    throw new Error('Invalid goal JSON: expected an object with a string type')
  }
  const codec = goalCodecs().get(json.type)
  if (codec === undefined) {
    throw new Error(`Unknown goal type: ${json.type}`)
  }
  return codec(json)
}

let activeSettings: Settings | undefined

/**
 * Sets the settings instance consulted by goal heuristics (GoalXZ costHeuristic, GoalAxis
 * axisHeight, and coordinate censoring in toString). Upstream reads BaritoneAPI.getSettings();
 * the TypeScript port keeps Settings per Baritone instance, so the owning instance sets it here.
 */
export function setGoalSettings (settings: Settings): void {
  activeSettings = settings
}

export function getGoalSettings (): Settings {
  return activeSettings ??= new Settings()
}

/**
 * Runs `fn` with `settings` as the goal settings, restoring the previous binding afterwards.
 * The port keeps Settings per Baritone instance while upstream Goal methods read the global
 * BaritoneAPI settings (frozen Goal contract). The main thread wraps every Baritone entry point
 * (tick handler, command execution) in withGoalSettings, and each path worker sets its own
 * settings once at startup (one worker per Baritone), so goal heuristics and censoring always
 * see the owning bot's settings.
 */
export function withGoalSettings<T> (settings: Settings, fn: () => T): T {
  const prev = activeSettings
  activeSettings = settings
  try {
    return fn()
  } finally {
    activeSettings = prev
  }
}

export function maybeCensor (coord: number): string {
  if (getGoalSettings().censorCoordinates.value) {
    return '<censored>'
  }
  return String(coord)
}

/** Resolves the BlockPos convenience overloads to bare coordinates. */
export function resolvePosition (
  x: number | BlockPos,
  y?: number,
  z?: number
): [number, number, number] {
  if (typeof x === 'number') {
    return [x, y!, z!]
  }
  return [x.x, x.y, x.z]
}

export function goalEquals (a: Goal, b: Goal): boolean {
  const equals = (a as { equals?: (o: unknown) => boolean }).equals
  if (typeof equals === 'function') {
    return equals.call(a, b)
  }
  return a === b
}

export function jsonNumber (json: GoalJSON, key: string): number {
  const value = json[key]
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Invalid ${json.type} JSON: ${key} must be a finite number`)
  }
  return value
}

export function jsonNullableNumber (json: GoalJSON, key: string): number | null {
  const value = json[key]
  if (value === null) {
    return null
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Invalid ${json.type} JSON: ${key} must be a finite number or null`)
  }
  return value
}

export function jsonString (json: GoalJSON, key: string): string {
  const value = json[key]
  if (typeof value !== 'string') {
    throw new Error(`Invalid ${json.type} JSON: ${key} must be a string`)
  }
  return value
}

export function jsonArray (json: GoalJSON, key: string): unknown[] {
  const value = json[key]
  if (!Array.isArray(value)) {
    throw new Error(`Invalid ${json.type} JSON: ${key} must be an array`)
  }
  return value
}

function readBlockPos (value: unknown, context: string): BlockPos {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${context}: expected a BlockPos object`)
  }
  const pos = value as Record<string, unknown>
  if (
    typeof pos.x !== 'number' || !Number.isFinite(pos.x) ||
    typeof pos.y !== 'number' || !Number.isFinite(pos.y) ||
    typeof pos.z !== 'number' || !Number.isFinite(pos.z)
  ) {
    throw new Error(`Invalid ${context}: expected numeric x, y and z`)
  }
  return new BlockPos(pos.x, pos.y, pos.z)
}

export function jsonBlockPositions (json: GoalJSON, key: string): BlockPos[] {
  return jsonArray(json, key).map((value, index) =>
    readBlockPos(value, `${json.type}.${key}[${index}]`)
  )
}

export function jsonGoal (json: GoalJSON, key: string): Goal {
  const value = json[key]
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${json.type} JSON: ${key} must be a goal object`)
  }
  return goalFromJSON(value as GoalJSON)
}

export function jsonGoals (json: GoalJSON, key: string): Goal[] {
  return jsonArray(json, key).map((value, index) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`Invalid ${json.type} JSON: ${key}[${index}] must be a goal object`)
    }
    return goalFromJSON(value as GoalJSON)
  })
}
