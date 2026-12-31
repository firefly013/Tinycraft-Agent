// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/cache/Waypoint.java

import type { BetterBlockPos } from '../utils/BetterBlockPos'
import { type IWaypoint, WaypointTag } from './IWaypoint'

export class Waypoint implements IWaypoint {
  private readonly name: string
  private readonly tag: WaypointTag
  private readonly creationTimestamp: number
  private readonly location: BetterBlockPos

  constructor (name: string, tag: WaypointTag, location: BetterBlockPos, creationTimestamp: number = Date.now()) {
    this.name = name
    this.tag = tag
    this.location = location
    this.creationTimestamp = creationTimestamp
  }

  hashCode (): number {
    // BlockPos.hashCode in vanilla: (y + z * 31) * 31 + x
    const locHash = (this.location.y + this.location.z * 31) * 31 + this.location.x
    return (hashCodeString(this.name) ^ hashCodeString(this.tag.name) ^ locHash) | 0
  }

  getName (): string {
    return this.name
  }

  getTag (): WaypointTag {
    return this.tag
  }

  getCreationTimestamp (): number {
    return this.creationTimestamp
  }

  getLocation (): BetterBlockPos {
    return this.location
  }

  toString (): string {
    return `${this.name} ${this.location.toString()} ${new Date(this.creationTimestamp).toString()}`
  }

  equals (o: unknown): boolean {
    if (o == null) return false
    if (!(o instanceof Waypoint)) {
      if (typeof o !== 'object' || !('getName' in o && 'getTag' in o && 'getLocation' in o)) return false
    }
    const w = o as IWaypoint
    return this.name === w.getName() && this.tag === w.getTag() && this.location.equals(w.getLocation())
  }
}

/** Java String.hashCode semantics for the Waypoint hash. */
function hashCodeString (s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) {
    h = (Math.imul(31, h) + s.charCodeAt(i)) | 0
  }
  return h
}
