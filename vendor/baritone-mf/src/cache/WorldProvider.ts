// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/WorldProvider.java

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { IWorldData } from '../api/cache/IWorldData'
import type { IWorldProvider } from '../api/cache/IWorldProvider'
import type { Settings } from '../api/Settings'
import { parseDimensionName, type DimensionInfo } from './DimensionInfo'
import { WorldData } from './WorldData'

export interface InitWorldOptions {
  /** Server host:port (or any stable per-server folder key). */
  serverKey: string
  /** Dimension id such as "overworld", "the_nether", "the_end" or "minecraft:the_nether". */
  dimensionName: string
  /** DimensionType#logicalHeight(): directory suffix and nether roof height (384, 128, 256). */
  dimensionHeight: number
  /** DimensionType#minY(): lowest block y (-64 in the overworld, 0 elsewhere). */
  minY: number
  /** Root data directory; the world lives in <dataDir>/<serverKey>/<namespace>/<path>_<logicalHeight>/. */
  dataDir: string
}

/**
 * @author Brady
 * @since 8/4/2018
 */
export class WorldProvider implements IWorldProvider {
  /** Per-provider cache (each bot owns its WorldProvider, so Settings/positionProvider do not leak across bots). */
  private readonly worldCache = new Map<string, WorldData>()

  private readonly settings: Settings | undefined
  private currentWorld: WorldData | null = null

  constructor (settings?: Settings) {
    this.settings = settings
  }

  getCurrentWorld (): WorldData | null {
    return this.currentWorld
  }

  ifWorldLoaded (callback: (worldData: IWorldData) => void): void {
    const currentWorld = this.getCurrentWorld()
    if (currentWorld !== null) {
      callback(currentWorld)
    }
  }

  initWorld (options: InitWorldOptions): void {
    const location = parseDimensionName(options.dimensionName)
    const dimension: DimensionInfo = {
      name: location.name,
      logicalHeight: options.dimensionHeight,
      minY: options.minY
    }
    // We actually store the world data in a subfolder: "<namespace>/<path>_<logicalHeight>"
    const worldDataDir = join(
      options.dataDir,
      options.serverKey,
      location.namespace,
      `${location.path}_${options.dimensionHeight}`
    )
    try {
      mkdirSync(worldDataDir, { recursive: true })
    } catch {
      // upstream ignores directory creation failure; the cache/waypoint constructors retry their own dirs
    }
    let world = this.worldCache.get(worldDataDir)
    if (world === undefined) {
      world = new WorldData(worldDataDir, dimension, this.settings)
      this.worldCache.set(worldDataDir, world)
    }
    this.currentWorld = world
  }

  closeWorld (): void {
    const world = this.currentWorld
    this.currentWorld = null
    if (world === null) {
      return
    }
    world.onClose()
  }
}
