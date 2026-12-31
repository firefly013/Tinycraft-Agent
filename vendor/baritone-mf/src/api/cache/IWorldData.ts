// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/cache/IWorldData.java

import type { ICachedWorld } from './ICachedWorld'
import type { IWaypointCollection } from './IWaypointCollection'

export interface IWorldData {
  getCachedWorld(): ICachedWorld
  getWaypoints(): IWaypointCollection
}
