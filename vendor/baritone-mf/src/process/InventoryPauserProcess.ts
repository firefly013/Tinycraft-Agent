// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/InventoryPauserProcess.java

import { BaritoneProcessHelper } from '../utils/BaritoneProcessHelper'
import type { IBaritone } from '../api/IBaritone'
import { PathingCommand } from '../api/process/PathingCommand'
import { PathingCommandType } from '../api/process/PathingCommandType'

export class InventoryPauserProcess extends BaritoneProcessHelper {
  pauseRequestedLastTick = false
  safeToCancelLastTick = false
  ticksOfStationary = 0

  constructor (baritone: IBaritone) {
    super(baritone)
  }

  override isActive (): boolean {
    if ((this.ctx.player() as unknown) === null || (this.ctx.player() as unknown) === undefined ||
      (this.ctx.world() as unknown) === null || (this.ctx.world() as unknown) === undefined) {
      return false
    }
    return true
  }

  private motion (): number {
    const motion = this.ctx.player().getDeltaMovement()
    return Math.sqrt(motion.x * motion.x + motion.z * motion.z)
  }

  private stationaryNow (): boolean {
    return this.motion() < 0.00001
  }

  stationaryForInventoryMove (): boolean {
    this.pauseRequestedLastTick = true
    return this.safeToCancelLastTick && this.ticksOfStationary > 1
  }

  override onTick (_calcFailed: boolean, isSafeToCancel: boolean): PathingCommand {
    //logDebug(pauseRequestedLastTick + " " + safeToCancelLastTick + " " + ticksOfStationary);
    this.safeToCancelLastTick = isSafeToCancel
    if (this.pauseRequestedLastTick) {
      this.pauseRequestedLastTick = false
      if (this.stationaryNow()) {
        this.ticksOfStationary++
      }
      return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
    }
    this.ticksOfStationary = 0
    return new PathingCommand(null, PathingCommandType.DEFER)
  }

  override onLostControl (): void {
  }

  override displayName0 (): string {
    return 'inventory pauser'
  }

  override priority (): number {
    return 5.1 // slightly higher than backfill
  }

  override isTemporary (): boolean {
    return true
  }
}
