// Ported from Baritone (LGPL-3.0): src/main/java/baritone/behavior/WaypointBehavior.java

import { Behavior } from './Behavior'
import { BlockInteractEvent, BlockInteractEventType } from '../api/event/events/BlockInteractEvent'
import { BetterBlockPos } from '../api/utils/BetterBlockPos'
import { Direction } from '../api/utils/Direction'
import { BlockStateInterface } from '../utils/BlockStateInterface'
import { Waypoint } from '../api/cache/Waypoint'
import { WaypointTag } from '../api/cache/IWaypoint'
import type { IBaritone } from '../api/IBaritone'

export class WaypointBehavior extends Behavior {
  constructor (baritone: IBaritone) {
    super(baritone)
  }

  override onBlockInteract (event: BlockInteractEvent): void {
    if (!this.baritone.settings().doBedWaypoints.value) {
      return
    }
    if (event.getType() !== BlockInteractEventType.USE) {
      return
    }
    let pos = new BetterBlockPos(event.getPos())
    const state = BlockStateInterface.get(this.ctx, pos)
    if (state.getName().endsWith('_bed')) {
      if (state.getValue('part') === 'foot') {
        const facing = state.getValue('facing')
        const dir = typeof facing === 'string' ? Direction.byName(facing) : null
        if (dir !== null) {
          pos = pos.relative(dir)
        }
      }
      const world = this.baritone.getWorldProvider().getCurrentWorld()
      if (world === null) {
        return
      }
      const waypoints = world.getWaypoints()
      let exists = false
      for (const waypoint of waypoints.getByTag(WaypointTag.BED)) {
        if (waypoint.getLocation().equals(pos)) {
          exists = true
          break
        }
      }
      if (!exists) {
        waypoints.addWaypoint(new Waypoint('bed', WaypointTag.BED, pos))
      }
    }
  }

  override onPlayerDeath (): void {
    if (!this.baritone.settings().doDeathWaypoints.value) {
      return
    }
    const world = this.baritone.getWorldProvider().getCurrentWorld()
    if (world === null) {
      return
    }
    const deathWaypoint = new Waypoint('death', WaypointTag.DEATH, this.ctx.playerFeet())
    world.getWaypoints().addWaypoint(deathWaypoint)
    // Upstream logs a clickable "Death position saved." component; the headless port logs plain text.
    this.baritone.logDirect('Death position saved.')
  }
}
