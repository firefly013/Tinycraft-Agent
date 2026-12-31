// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/WorldProvider.java
// and net.minecraft.world.level.dimension.DimensionType for the vanilla 1.21.4 built-in dimensions.

export type DimensionName = 'overworld' | 'nether' | 'end'

export interface DimensionInfo {
  readonly name: DimensionName
  /**
   * DimensionType#logicalHeight(): the height used in the world data directory name
   * and the nether roof check in CachedChunk.
   */
  readonly logicalHeight: number
  /** DimensionType#minY(): the world y of the bottom block layer. */
  readonly minY: number
}

export const OVERWORLD: DimensionInfo = Object.freeze({ name: 'overworld', logicalHeight: 384, minY: -64 })
export const NETHER: DimensionInfo = Object.freeze({ name: 'nether', logicalHeight: 128, minY: 0 })
export const END: DimensionInfo = Object.freeze({ name: 'end', logicalHeight: 256, minY: 0 })

/**
 * DimensionType#height(): the number of block layers stored in a CachedChunk.
 * This differs from logicalHeight in the nether (256 vs 128).
 */
export function worldHeight (dimension: DimensionInfo): number {
  switch (dimension.name) {
    case 'overworld':
      return 384
    case 'nether':
      return 256
    case 'end':
      return 256
  }
}

/** DimensionType#hasCeiling() */
export function hasCeiling (dimension: DimensionInfo): boolean {
  return dimension.name === 'nether'
}

/** DimensionType#natural() */
export function isNatural (dimension: DimensionInfo): boolean {
  return dimension.name === 'overworld'
}

/** DimensionType#ultraWarm() */
export function isUltraWarm (dimension: DimensionInfo): boolean {
  return dimension.name === 'nether'
}

/**
 * Vanilla 1.21.4 NoiseGeneratorSettings sea_level for the built-in dimensions
 * (overworld 63, nether 32, end 63). Servers can customise this per world; the
 * mineflayer adapter reports the actual value from the login/respawn SpawnInfo.
 */
export function dimensionSeaLevel (name: DimensionName): number {
  switch (name) {
    case 'overworld':
      return 63
    case 'nether':
      return 32
    case 'end':
      return 63
  }
}

/** DimensionType#effectsLocation() == BuiltinDimensionTypes.END_EFFECTS */
export function hasEndEffects (dimension: DimensionInfo): boolean {
  return dimension.name === 'end'
}

export interface DimensionResourceLocation {
  /** The resource location namespace, e.g. "minecraft". */
  readonly namespace: string
  /** The upstream dimension path, e.g. "overworld", "the_nether", "the_end". */
  readonly path: string
  readonly name: DimensionName
}

const DIMENSION_PATHS: Readonly<Record<string, { name: DimensionName; path: string }>> = {
  overworld: { name: 'overworld', path: 'overworld' },
  the_nether: { name: 'nether', path: 'the_nether' },
  nether: { name: 'nether', path: 'the_nether' },
  the_end: { name: 'end', path: 'the_end' },
  end: { name: 'end', path: 'the_end' }
}

const DEFAULT_LOGICAL_HEIGHT: Readonly<Record<DimensionName, number>> = {
  overworld: 384,
  nether: 128,
  end: 256
}

const DEFAULT_MIN_Y: Readonly<Record<DimensionName, number>> = {
  overworld: -64,
  nether: 0,
  end: 0
}

/**
 * Parses a dimension id such as "overworld", "the_nether" or "minecraft:the_end"
 * into the upstream directory components.
 */
export function parseDimensionName (dimensionName: string): DimensionResourceLocation {
  const colon = dimensionName.indexOf(':')
  const namespace = colon === -1 ? 'minecraft' : dimensionName.slice(0, colon)
  const rawPath = colon === -1 ? dimensionName : dimensionName.slice(colon + 1)
  const resolved = DIMENSION_PATHS[rawPath.toLowerCase()]
  if (resolved === undefined) {
    throw new Error(`Unsupported dimension: ${dimensionName}`)
  }
  return { namespace, path: resolved.path, name: resolved.name }
}

/** Builds a DimensionInfo from a dimension name, using the vanilla 1.21.4 defaults when omitted. */
export function dimensionInfoFor (
  dimensionName: string,
  values?: { logicalHeight?: number; minY?: number }
): DimensionInfo {
  const { name } = parseDimensionName(dimensionName)
  return {
    name,
    logicalHeight: values?.logicalHeight ?? DEFAULT_LOGICAL_HEIGHT[name],
    minY: values?.minY ?? DEFAULT_MIN_Y[name]
  }
}
