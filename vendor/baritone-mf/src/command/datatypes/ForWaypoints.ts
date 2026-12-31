// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/datatypes/ForWaypoints.java

import type { IBaritone } from '../../api/IBaritone'
import { type IWaypoint, WaypointTag } from '../../api/cache/IWaypoint'
import type { IWaypointCollection } from '../../api/cache/IWaypointCollection'
import type { IDatatypeContext } from '../../api/command/datatypes/IDatatypeContext'
import type { IDatatypeFor } from '../../api/command/datatypes/IDatatypeFor'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import { TabCompleteHelper } from '../../api/command/helpers/TabCompleteHelper'

function sortNewestFirst (waypoints: Iterable<IWaypoint>): IWaypoint[] {
  return [...waypoints].sort((a, b) => b.getCreationTimestamp() - a.getCreationTimestamp())
}

export class ForWaypoints implements IDatatypeFor<IWaypoint[]> {
  static readonly INSTANCE = new ForWaypoints()

  get (ctx: IDatatypeContext): IWaypoint[] {
    const input = ctx.getConsumer().getString()
    const tag: WaypointTag | null = WaypointTag.getByName(input)

    // If the input doesn't resolve to a valid tag, resolve by name
    return tag === null
      ? ForWaypoints.getWaypointsByName(ctx.getBaritone(), input)
      : ForWaypoints.getWaypointsByTag(ctx.getBaritone(), tag)
  }

  tabComplete (ctx: IDatatypeContext): string[] {
    return new TabCompleteHelper()
      .append(ForWaypoints.getWaypointNames(ctx.getBaritone()))
      .sortAlphabetically()
      .prepend(WaypointTag.getAllNames())
      .filterPrefix(ctx.getConsumer().getString())
      .stream()
  }

  static waypoints (baritone: IBaritone): IWaypointCollection {
    const world = baritone.getWorldProvider().getCurrentWorld()
    if (world === null) {
      throw new CommandInvalidStateException('No world is loaded')
    }
    return world.getWaypoints()
  }

  static getWaypoints (baritone: IBaritone): IWaypoint[] {
    return sortNewestFirst(ForWaypoints.waypoints(baritone).getAllWaypoints())
  }

  static getWaypointNames (baritone: IBaritone): string[] {
    return ForWaypoints.getWaypoints(baritone)
      .map(waypoint => waypoint.getName())
      .filter(name => name.length > 0)
  }

  static getWaypointsByTag (baritone: IBaritone, tag: WaypointTag): IWaypoint[] {
    return sortNewestFirst(ForWaypoints.waypoints(baritone).getByTag(tag))
  }

  static getWaypointsByName (baritone: IBaritone, name: string): IWaypoint[] {
    return ForWaypoints.getWaypoints(baritone)
      .filter(waypoint => waypoint.getName().toLowerCase() === name.toLowerCase())
  }
}
