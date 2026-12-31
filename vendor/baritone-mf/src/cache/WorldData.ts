// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/WorldData.java

import { join } from 'node:path'
import type { ICachedWorld } from '../api/cache/ICachedWorld'
import type { IWaypointCollection } from '../api/cache/IWaypointCollection'
import type { IWorldData } from '../api/cache/IWorldData'
import type { Settings } from '../api/Settings'
import { CachedWorld } from './CachedWorld'
import { WaypointCollection } from './WaypointCollection'
import type { DimensionInfo } from './DimensionInfo'

/**
 * Data about a world, from baritone's point of view. Includes cached chunks, waypoints, and map data.
 *
 * @author leijurv
 */
export class WorldData implements IWorldData {
  readonly cache: CachedWorld
  private readonly waypoints: WaypointCollection
  readonly directory: string
  readonly dimension: DimensionInfo

  constructor (directory: string, dimension: DimensionInfo, settings?: Settings) {
    this.directory = directory
    this.cache = new CachedWorld(join(directory, 'cache'), dimension, settings)
    this.waypoints = new WaypointCollection(join(directory, 'waypoints'))
    this.dimension = dimension
  }

  onClose (): void {
    void this.cache.close().catch(error => {
      console.error('WorldData: failed to close cached world: ' + String(error))
    })
  }

  getCachedWorld (): ICachedWorld {
    return this.cache
  }

  getWaypoints (): IWaypointCollection {
    return this.waypoints
  }
}
