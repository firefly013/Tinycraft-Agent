// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/cache/IWaypointCollection.java

import type { IWaypoint } from './IWaypoint'
import type { WaypointTag } from './IWaypoint'

export interface IWaypointCollection {
  addWaypoint(waypoint: IWaypoint): void
  removeWaypoint(waypoint: IWaypoint): void
  getMostRecentByTag(tag: WaypointTag): IWaypoint | null
  getByTag(tag: WaypointTag): Set<IWaypoint>
  getAllWaypoints(): Set<IWaypoint>
}
