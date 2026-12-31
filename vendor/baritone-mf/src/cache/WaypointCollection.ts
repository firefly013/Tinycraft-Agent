// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/WaypointCollection.java

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BetterBlockPos } from '../api/utils/BetterBlockPos'
import { Waypoint } from '../api/cache/Waypoint'
import { type IWaypoint, WaypointTag } from '../api/cache/IWaypoint'
import type { IWaypointCollection } from '../api/cache/IWaypointCollection'
import { ByteReader, ByteWriter, CacheFiles } from './CacheFiles'

/**
 * Waypoints for a world
 *
 * @author leijurv
 */
export class WaypointCollection implements IWaypointCollection {
  /** Magic value to detect invalid waypoint files */
  private static readonly WAYPOINT_MAGIC_VALUE = 121977993584n

  private readonly directory: string
  private readonly waypoints = new Map<WaypointTag, IWaypoint[]>()

  constructor (directory: string) {
    this.directory = directory
    try {
      mkdirSync(directory, { recursive: true })
    } catch {
      // upstream ignores directory creation failure; saving will fail and log later
    }
    for (const tag of WaypointTag.values()) {
      this.waypoints.set(tag, [])
    }
    this.load()
  }

  private load (): void {
    for (const tag of WaypointTag.values()) {
      this.loadTag(tag)
    }
  }

  private fileName (tag: WaypointTag): string {
    return join(this.directory, `${tag.name.toLowerCase()}.mp4`)
  }

  /** Java Set equality: same name, tag and location (matches Waypoint#equals/hashCode). */
  private static same (a: IWaypoint, b: IWaypoint): boolean {
    return a.getName() === b.getName() && a.getTag() === b.getTag() && a.getLocation().equals(b.getLocation())
  }

  private addUnique (tag: WaypointTag, waypoint: IWaypoint): boolean {
    const list = this.waypoints.get(tag)
    if (list === undefined) {
      throw new Error(`Unknown waypoint tag ${String(tag)}`)
    }
    for (const existing of list) {
      if (WaypointCollection.same(existing, waypoint)) {
        return false
      }
    }
    list.push(waypoint)
    return true
  }

  private loadTag (tag: WaypointTag): void {
    const list: IWaypoint[] = []
    this.waypoints.set(tag, list)
    const file = this.fileName(tag)
    if (!existsSync(file)) {
      return
    }
    try {
      const input = new ByteReader(readFileSync(file))
      const magic = input.readLong()
      if (magic !== WaypointCollection.WAYPOINT_MAGIC_VALUE) {
        throw new Error(`Bad magic value ${String(magic)}`)
      }
      // Yes I want 9,223,372,036,854,775,807 waypoints, do you not?
      let length = Number(input.readLong())
      while (length-- > 0) {
        const name = input.readUTF()
        const creationTimestamp = Number(input.readLong())
        const x = input.readInt()
        const y = input.readInt()
        const z = input.readInt()
        this.addUnique(tag, new Waypoint(name, tag, new BetterBlockPos(x, y, z), creationTimestamp))
      }
    } catch {
      // upstream catches IOException and keeps the waypoints read so far; a corrupt file must not abort startup
    }
  }

  private saveTag (tag: WaypointTag): void {
    const list = this.waypoints.get(tag)
    if (list === undefined) {
      return
    }
    const file = this.fileName(tag)
    const tempFile = `${file}.tmp`
    try {
      const out = new ByteWriter(256)
      out.writeLong(WaypointCollection.WAYPOINT_MAGIC_VALUE)
      out.writeLong(list.length)
      for (const waypoint of list) {
        out.writeUTF(waypoint.getName())
        out.writeLong(waypoint.getCreationTimestamp())
        out.writeInt(waypoint.getLocation().x)
        out.writeInt(waypoint.getLocation().y)
        out.writeInt(waypoint.getLocation().z)
      }
      writeFileSync(tempFile, out.toBuffer())
    } catch (error) {
      // upstream prints the stack trace and returns without throwing
      console.error(`Failed to write waypoints for ${tag.name}: ${String(error)}`)
      return
    }
    try {
      CacheFiles.moveIntoPlace(tempFile, file)
    } catch (error) {
      console.error(`Failed to move waypoints for ${tag.name} into place: ${String(error)}`)
    }
  }

  addWaypoint (waypoint: IWaypoint): void {
    // no need to check for duplicate, because it's a Set not a List
    if (this.addUnique(waypoint.getTag(), waypoint)) {
      this.saveTag(waypoint.getTag())
    }
  }

  removeWaypoint (waypoint: IWaypoint): void {
    const tag = waypoint.getTag()
    const list = this.waypoints.get(tag)
    if (list === undefined) {
      return
    }
    const index = list.findIndex(existing => WaypointCollection.same(existing, waypoint))
    if (index !== -1) {
      list.splice(index, 1)
      this.saveTag(tag)
    }
  }

  getMostRecentByTag (tag: WaypointTag): IWaypoint | null {
    // Find a waypoint of the given tag which has the greatest timestamp value, indicating the most recent
    const list = this.waypoints.get(tag)
    if (list === undefined) {
      return null
    }
    let recent: IWaypoint | null = null
    for (const waypoint of list) {
      if (recent === null || waypoint.getCreationTimestamp() > recent.getCreationTimestamp()) {
        recent = waypoint
      }
    }
    return recent
  }

  getByTag (tag: WaypointTag): Set<IWaypoint> {
    return new Set(this.waypoints.get(tag) ?? [])
  }

  getAllWaypoints (): Set<IWaypoint> {
    const all = new Set<IWaypoint>()
    for (const list of this.waypoints.values()) {
      for (const waypoint of list) {
        all.add(waypoint)
      }
    }
    return all
  }
}
