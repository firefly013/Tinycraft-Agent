// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/cache/IWaypoint.java

import type { BetterBlockPos } from '../utils/BetterBlockPos'

export interface IWaypoint {
  getName(): string
  getTag(): WaypointTag
  getCreationTimestamp(): number
  getLocation(): BetterBlockPos
}

/**
 * Tag indicating the source of a waypoint.
 */
export class WaypointTag {
  static readonly HOME = new WaypointTag('HOME', ['home', 'base'])
  static readonly DEATH = new WaypointTag('DEATH', ['death'])
  static readonly BED = new WaypointTag('BED', ['bed', 'spawn'])
  static readonly USER = new WaypointTag('USER', ['user'])

  private static readonly VALUES: readonly WaypointTag[] = [
    WaypointTag.HOME,
    WaypointTag.DEATH,
    WaypointTag.BED,
    WaypointTag.USER
  ]

  readonly name: string
  readonly names: readonly string[]

  private constructor (name: string, names: readonly string[]) {
    this.name = name
    this.names = names
  }

  /** A name that can be passed to getByName to retrieve this tag. */
  getName (): string {
    return this.names[0] ?? this.name
  }

  static values (): readonly WaypointTag[] {
    return WaypointTag.VALUES
  }

  static getByName (name: string): WaypointTag | null {
    for (const tag of WaypointTag.VALUES) {
      for (const alias of tag.names) {
        if (alias.toLowerCase() === name.toLowerCase()) {
          return tag
        }
      }
    }
    return null
  }

  static getAllNames (): string[] {
    const names = new Set<string>()
    for (const tag of WaypointTag.VALUES) {
      for (const alias of tag.names) {
        names.add(alias)
      }
    }
    return [...names]
  }

  toString (): string {
    return this.name
  }
}
