// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/BackfillProcess.java

import { BaritoneProcessHelper } from '../utils/BaritoneProcessHelper'
import type { IBaritone } from '../api/IBaritone'
import type { IMovement } from '../api/pathing/movement/IMovement'
import type { IPathExecutor } from '../api/pathing/path/IPathExecutor'
import { PathingCommand } from '../api/process/PathingCommand'
import { PathingCommandType } from '../api/process/PathingCommandType'
import { BlockPos } from '../api/utils/BlockPos'
import { Input } from '../api/utils/input/Input'
import { BlockState } from '../utils/BlockState'
import { Blocks } from '../utils/Blocks'
import { BlockPosMap } from '../utils/BlockPosMap'
import { placementPlausible as checkPlacementPlausible } from '../utils/PlacementPlausible'
import { MovementHelper, PlaceResult } from '../pathing/movement/MovementHelper'
import { MovementState } from '../pathing/movement/MovementState'

interface PathExecutorLike extends IPathExecutor {
  finished(): boolean
  failed(): boolean
}

interface MovementLike extends IMovement {
  toBreakAll(): BlockPos[]
}

interface BuilderPlacementHook {
  placementPlausible(pos: BlockPos, state: BlockState): boolean
}

export class BackfillProcess extends BaritoneProcessHelper {
  public blocksToReplace = new BlockPosMap<BlockState>()

  constructor (baritone: IBaritone) {
    super(baritone)
  }

  isActive (): boolean {
    const player = this.ctx.player()
    const world = this.ctx.world()
    if (player === null || player === undefined || world === null || world === undefined) {
      return false
    }
    const settings = this.baritone.settings()
    if (!settings.backfill.value) {
      return false
    }
    if (settings.allowParkour.value) {
      this.logDirect('Backfill cannot be used with allowParkour true')
      settings.backfill.value = false
      return false
    }
    for (const pos of [...this.blocksToReplace.keys()]) {
      if (!world.isLoaded(pos.x, pos.z) || !world.getBlockState(pos).is(Blocks.AIR)) {
        this.blocksToReplace.delete(pos)
      }
    }
    this.amIBreakingABlockHMMMMMMM()
    this.baritone.getInputOverrideHandler().clearAllKeys()

    return this.toFillIn().length > 0
  }

  onTick (_calcFailed: boolean, isSafeToCancel: boolean): PathingCommand {
    if (!isSafeToCancel) {
      return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
    }
    this.baritone.getInputOverrideHandler().clearAllKeys()
    for (const toPlace of this.toFillIn()) {
      const fake = new MovementState()
      switch (MovementHelper.attemptToPlaceABlock(fake, this.baritone, toPlace, false, false)) {
        case PlaceResult.NO_OPTION:
          continue
        case PlaceResult.READY_TO_PLACE:
          this.baritone.getInputOverrideHandler().setInputForceState(Input.CLICK_RIGHT, true)
          return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
        case PlaceResult.ATTEMPTING: {
          // patience
          const rotation = fake.getTarget().getRotation()
          if (rotation === null) {
            throw new Error('IllegalStateException: missing look target rotation')
          }
          this.baritone.getLookBehavior().updateTarget(rotation, true)
          return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
        }
        default:
          throw new Error('IllegalStateException')
      }
    }
    return new PathingCommand(null, PathingCommandType.DEFER) // cede to other process
  }

  private amIBreakingABlockHMMMMMMM (): void {
    const selected = this.ctx.getSelectedBlock()
    if (selected === null || !this.baritone.getPathingBehavior().isPathing()) {
      return
    }
    this.blocksToReplace.set(selected, this.ctx.world().getBlockState(selected))
  }

  public toFillIn (): BlockPos[] {
    const world = this.ctx.world()
    const feet = this.ctx.playerFeet()
    const dirt = BlockState.fromName('dirt')
    return [...this.blocksToReplace.keys()]
      .filter(pos => world.getBlockState(pos).is(Blocks.AIR))
      .filter(pos => this.placementPlausible(pos, dirt))
      .filter(pos => !this.partOfCurrentMovement(pos))
      .sort((a, b) => feet.distSqr(b) - feet.distSqr(a))
  }

  private placementPlausible (pos: BlockPos, state: BlockState): boolean {
    const host = this.baritone as unknown as {
      getBuilderProcess?: () => Partial<BuilderPlacementHook> | undefined
    }
    const builder = typeof host.getBuilderProcess === 'function' ? host.getBuilderProcess() : undefined
    if (builder !== undefined && typeof builder.placementPlausible === 'function') {
      return builder.placementPlausible(pos, state)
    }
    return checkPlacementPlausible(this.ctx, pos, state)
  }

  private partOfCurrentMovement (pos: BlockPos): boolean {
    const exec = this.baritone.getPathingBehavior().getCurrent() as Partial<PathExecutorLike> | null
    if (exec === null || exec.finished?.() === true || exec.failed?.() === true) {
      return false
    }
    const movement = exec.getPath!().movements()[exec.getPosition!()] as MovementLike | undefined
    if (movement === undefined) {
      throw new Error(`IndexOutOfBoundsException: movement ${exec.getPosition!()} not in path`)
    }
    return typeof movement.toBreakAll === 'function'
      ? movement.toBreakAll().some(toBreak => toBreak.equals(pos))
      : false
  }

  onLostControl (): void {
    if (this.blocksToReplace !== null && this.blocksToReplace.size > 0) {
      this.blocksToReplace.clear()
    }
  }

  displayName0 (): string {
    return 'Backfill'
  }

  isTemporary (): boolean {
    return true
  }

  priority (): number {
    return 5
  }
}
