// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/GetToBlockProcess.java
//
// TS adaptations:
// - BlockOptionalMeta turns Java's Block/selector overloads into one constructor; getToBlock
//   accepts either a BlockOptionalMeta or a BlockDef.
// - Upstream runs periodic rescans on Baritone.getExecutor(). In this port rescans run on the
//   path worker's dedicated scan thread (PathWorkerClient.scan) when available; while a scan is
//   in flight last known locations stay in use and newer requests coalesce. Without a pathWorker
//   (before world init/tests) rescan falls back to main-thread MineProcess.searchWorld.
// - Upstream checks baritone.bsi for the block above a chest; this prefers the tick BSI when the
//   host exposes one and otherwise builds the equivalent BlockStateInterface on demand.
// - containerMenu instanceof InventoryMenu becomes the containerId comparison used by
//   InventoryBehavior in this port.

import { BaritoneProcessHelper } from '../utils/BaritoneProcessHelper'
import { BlockStateInterface } from '../utils/BlockStateInterface'
import { Blocks } from '../utils/Blocks'
import { MovementHelper } from '../pathing/movement/MovementHelper'
import { CalculationContext } from '../pathing/movement/CalculationContext'
import { RotationUtils } from '../utils/RotationUtils'
import { PathingCommand } from '../api/process/PathingCommand'
import { PathingCommandType } from '../api/process/PathingCommandType'
import { BlockOptionalMeta } from '../api/utils/BlockOptionalMeta'
import { BlockOptionalMetaLookup } from '../api/utils/BlockOptionalMetaLookup'
import { GoalBlock } from '../api/pathing/goals/GoalBlock'
import { goalIsInGoal } from '../api/pathing/goals/goalSupport'
import { GoalComposite } from '../api/pathing/goals/GoalComposite'
import { GoalGetToBlock } from '../api/pathing/goals/GoalGetToBlock'
import { GoalRunAwayNoGoal } from '../api/pathing/goals/GoalRunAwayNoGoal'
import { GoalTwoBlocks } from '../api/pathing/goals/GoalTwoBlocks'
import { Input } from '../api/utils/input/Input'
import { MineProcess } from './MineProcess'
import { buildWorldScanRequest, resolveScanWorker, type ScanWorkerLike } from '../worker/scanRequest'
import type { PathScanOutcome, PathScanRequest } from '../worker/pathWorkerClient'
import type { BlockPos } from '../api/utils/BlockPos'
import type { BlockDef, BlockState } from '../utils/BlockState'
import type { Goal } from '../api/pathing/goals/Goal'
import type { IBaritone } from '../api/IBaritone'
import type { IGetToBlockProcess } from '../api/process/IGetToBlockProcess'

function formatList (positions: readonly BlockPos[]): string {
  return `[${positions.map(pos => pos.toString()).join(', ')}]`
}

export class GetToBlockProcess extends BaritoneProcessHelper implements IGetToBlockProcess {
  private gettingTo: BlockOptionalMeta | null = null
  private knownLocations: BlockPos[] | null = null
  private blacklist: BlockPos[] | null = null
  private start: BlockPos | null = null

  private tickCount = 0
  private arrivalTickCount = 0

  /** Cancels results from scans for a superseded/cancelled getToBlock target. */
  private scanToken = 0
  private scanInFlight = false
  private scanFailureLogged = false
  private pendingRescan: { token: number; known: BlockPos[]; context: CalculationContext } | null = null

  constructor (baritone: IBaritone) {
    super(baritone)
  }

  getToBlock (block: BlockOptionalMeta): void
  getToBlock (block: BlockDef): void
  getToBlock (block: BlockOptionalMeta | BlockDef): void {
    const target = block instanceof BlockOptionalMeta ? block : new BlockOptionalMeta(block)
    this.onLostControl()
    this.gettingTo = target
    this.start = this.ctx.playerFeet()
    this.blacklist = []
    this.arrivalTickCount = 0
    this.rescan([], new GetToBlockCalculationContext(this.baritone, false))
  }

  override isActive (): boolean {
    return this.gettingTo !== null
  }

  override onTick (calcFailed: boolean, isSafeToCancel: boolean): PathingCommand {
    const gettingTo = this.gettingTo
    if (gettingTo === null) {
      // Upstream assumes an active process; stay inert rather than dereferencing null.
      return new PathingCommand(null, PathingCommandType.CANCEL_AND_SET_GOAL)
    }
    if (this.knownLocations === null) {
      if (!this.scanInFlight && this.pendingRescan === null) {
        this.rescan([], new GetToBlockCalculationContext(this.baritone, false))
      }
      if (this.knownLocations === null) {
        // Initial worker scan is still in flight; wait rather than cancelling or exploring.
        return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
      }
    }
    const locations = this.knownLocations
    if (locations.length === 0) {
      if (this.baritone.settings().exploreForBlocks.value && !calcFailed) {
        // Upstream returns the explore goal before its periodic-rescan block, so a search that
        // ran before the (asynchronous) chunk cache was packed would never rescan while
        // exploring. Rescan on the usual interval here too (same semantics as MineProcess) so
        // a block that appears in the cache/world while exploring is picked up.
        const mineGoalUpdateInterval = this.baritone.settings().mineGoalUpdateInterval.value
        if (mineGoalUpdateInterval !== 0 && !this.scanInFlight && this.pendingRescan === null &&
          this.tickCount++ % mineGoalUpdateInterval === 0) {
          const context = new GetToBlockCalculationContext(this.baritone, true)
          queueMicrotask(() => this.rescan([], context))
        }
        const start = this.start ?? this.ctx.playerFeet()
        // Upstream anonymous GoalRunAway(1, start) with isInGoal=false and no-arg heuristic()
        // = -infinity. Heap heuristic(x,y,z) must stay GoalRunAway's real distance heuristic;
        // GoalRunAwayNoGoal is the named, worker-serializable equivalent.
        const runaway = new GoalRunAwayNoGoal(1, start)
        return new PathingCommand(runaway, PathingCommandType.FORCE_REVALIDATE_GOAL_AND_PATH)
      }
      this.logDirect('No known locations of ' + gettingTo + ', canceling GetToBlock')
      if (isSafeToCancel) {
        this.onLostControl()
      }
      return new PathingCommand(null, PathingCommandType.CANCEL_AND_SET_GOAL)
    }
    const goal = new GoalComposite(locations.map(pos => this.createGoal(pos)))
    if (calcFailed) {
      if (this.baritone.settings().blacklistClosestOnFailure.value) {
        this.logDirect('Unable to find any path to ' + gettingTo + ', blacklisting presumably unreachable closest instances...')
        this.blacklistClosest()
        return this.onTick(false, isSafeToCancel) // gamer moment
      } else {
        this.logDirect('Unable to find any path to ' + gettingTo + ', canceling GetToBlock')
        if (isSafeToCancel) {
          this.onLostControl()
        }
        return new PathingCommand(goal, PathingCommandType.CANCEL_AND_SET_GOAL)
      }
    }
    const mineGoalUpdateInterval = this.baritone.settings().mineGoalUpdateInterval.value
    if (mineGoalUpdateInterval !== 0 && this.tickCount++ % mineGoalUpdateInterval === 0) { // big brain
      const current = [...locations]
      const context = new GetToBlockCalculationContext(this.baritone, true)
      queueMicrotask(() => this.rescan(current, context))
    }
    const feet = this.ctx.playerFeet()
    const pathStart = this.baritone.getPathingBehavior().pathStart()
    if (goalIsInGoal(goal, feet.x, feet.y, feet.z, this.ctx.world()) &&
      goalIsInGoal(goal, pathStart.x, pathStart.y, pathStart.z, this.ctx.world()) &&
      isSafeToCancel) {
      // we're there
      if (this.rightClickOnArrival(gettingTo.getBlock())) {
        if (this.rightClick()) {
          this.onLostControl()
          return new PathingCommand(null, PathingCommandType.CANCEL_AND_SET_GOAL)
        }
      } else {
        this.onLostControl()
        return new PathingCommand(null, PathingCommandType.CANCEL_AND_SET_GOAL)
      }
    }
    return new PathingCommand(goal, PathingCommandType.REVALIDATE_GOAL_AND_PATH)
  }

  // blacklist the closest block and its adjacent blocks
  blacklistClosest (): boolean {
    const locations = this.knownLocations
    if (locations === null) {
      return false
    }
    const newBlacklist: BlockPos[] = []
    const feet = this.ctx.playerFeet()
    let closestIndex = -1
    let closestDist = Number.POSITIVE_INFINITY
    for (let i = 0; i < locations.length; i++) {
      const dist = feet.distSqr(locations[i]!)
      if (dist < closestDist) {
        closestDist = dist
        closestIndex = i
      }
    }
    if (closestIndex !== -1) {
      newBlacklist.push(locations[closestIndex]!)
      locations.splice(closestIndex, 1)
    }
    outer:
    while (true) {
      for (let i = 0; i < locations.length; i++) {
        const known = locations[i]!
        for (const blacklisted of newBlacklist) {
          if (areAdjacent(known, blacklisted)) { // directly adjacent
            newBlacklist.push(known)
            locations.splice(i, 1)
            continue outer
          }
        }
      }
      break
    }
    this.logDebug('Blacklisting unreachable locations ' + formatList(newBlacklist))
    if (this.blacklist !== null) {
      this.blacklist.push(...newBlacklist)
    }
    return newBlacklist.length > 0
  }

  override onLostControl (): void {
    this.scanToken++
    this.pendingRescan = null
    this.gettingTo = null
    this.knownLocations = null
    this.start = null
    this.blacklist = null
    this.baritone.getInputOverrideHandler().clearAllKeys()
  }

  override displayName0 (): string {
    const knownLocations = this.knownLocations
    if (knownLocations === null || knownLocations.length === 0) {
      return 'Exploring randomly to find ' + String(this.gettingTo) + ', no known locations'
    }
    return 'Get To ' + String(this.gettingTo) + ', ' + knownLocations.length + ' known locations'
  }

  private rescan (known: readonly BlockPos[], context: CalculationContext): void {
    const target = this.gettingTo
    if (target === null) {
      return // cancelled before the executor got to us
    }
    const blacklistSnapshot = [...(this.blacklist ?? [])]
    const worker = resolveScanWorker(this.baritone)
    if (worker === null) {
      // Main-thread fallback when no path worker exists (before world init / tests).
      const positions = MineProcess.searchWorld(context, new BlockOptionalMetaLookup(target), 64, known, blacklistSnapshot, [])
      if (this.gettingTo !== target) {
        return // we're getting to something else now (or nothing), this answer is for the old one
      }
      const currentBlacklist = this.blacklist ?? []
      this.knownLocations = positions.filter(pos => !currentBlacklist.some(b => b.equals(pos)))
      return
    }
    const pending = { token: this.scanToken, known: [...known], context }
    if (this.scanInFlight) {
      // Coalesce re-requests while a scan is in flight; the latest runs after it completes.
      this.pendingRescan = pending
      return
    }
    this.dispatchScan(pending, target, blacklistSnapshot, worker)
  }

  private dispatchScan (
    pending: { token: number; known: BlockPos[]; context: CalculationContext },
    target: BlockOptionalMeta,
    blacklistSnapshot: BlockPos[],
    worker: ScanWorkerLike
  ): void {
    if (this.gettingTo !== target || pending.token !== this.scanToken) {
      return
    }
    const filter = new BlockOptionalMetaLookup(target)
    this.scanInFlight = true
    let scanPromise: Promise<PathScanOutcome>
    try {
      const request: PathScanRequest = buildWorldScanRequest(this.baritone, pending.context, {
        filter,
        max: 64,
        alreadyKnown: pending.known,
        blacklist: blacklistSnapshot,
        dropped: [],
        breakCostMultiplier: 1
      })
      scanPromise = worker.scan(request)
    } catch (error) {
      scanPromise = Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
    void scanPromise.then(outcome => {
      if (this.gettingTo !== target || pending.token !== this.scanToken) {
        return // we're getting to something else now (or nothing), this answer is for the old one
      }
      this.scanFailureLogged = false
      const currentBlacklist = this.blacklist ?? []
      this.knownLocations = outcome.locations.filter(pos => !currentBlacklist.some(b => b.equals(pos)))
    }).catch(async error => {
      if (this.gettingTo !== target || pending.token !== this.scanToken) {
        return
      }
      if (!this.scanFailureLogged) {
        this.scanFailureLogged = true
        this.logDebug('GetToBlockProcess worker scan failed, falling back to main-thread scan: ' + String(error))
      }
      await new Promise<void>(resolve => setImmediate(resolve))
      if (this.gettingTo !== target || pending.token !== this.scanToken) {
        return
      }
      try {
        const positions = MineProcess.searchWorld(
          pending.context,
          filter,
          64,
          pending.known,
          blacklistSnapshot,
          []
        )
        if (this.gettingTo !== target || pending.token !== this.scanToken) {
          return
        }
        const currentBlacklist = this.blacklist ?? []
        this.knownLocations = positions.filter(pos => !currentBlacklist.some(b => b.equals(pos)))
      } catch (fallbackError) {
        console.error('GetToBlockProcess main-thread scan fallback failed: ' + String(fallbackError))
      }
    }).finally(() => {
      this.scanInFlight = false
      this.continuePendingScan()
    })
  }

  private continuePendingScan (): void {
    const next = this.pendingRescan
    this.pendingRescan = null
    if (next !== null && next.token === this.scanToken) {
      this.rescan(next.known, next.context)
    }
  }

  private createGoal (pos: BlockPos): Goal {
    const gettingTo = this.gettingTo!
    if (this.walkIntoInsteadOfAdjacent(gettingTo.getBlock())) {
      return new GoalTwoBlocks(pos)
    }
    if (this.blockOnTopMustBeRemoved(gettingTo.getBlock()) &&
      MovementHelper.isBlockNormalCube(this.blockStateAt(pos.above()))) { // TODO this should be the check for chest openability
      return new GoalBlock(pos.above())
    }
    return new GoalGetToBlock(pos)
  }

  private blockStateAt (pos: BlockPos): BlockState {
    const host = this.baritone as unknown as { bsi?: BlockStateInterface | null }
    if (host.bsi !== undefined && host.bsi !== null) {
      return host.bsi.get0(pos.x, pos.y, pos.z)
    }
    return BlockStateInterface.get(this.ctx, pos)
  }

  private rightClick (): boolean {
    const knownLocations = this.knownLocations ?? []
    for (const pos of knownLocations) {
      const reachable = RotationUtils.reachable(this.ctx, pos, this.ctx.playerController().getBlockReachDistance())
      if (reachable !== null) {
        this.baritone.getLookBehavior().updateTarget(reachable, true)
        const selected = this.ctx.getSelectedBlock()
        if (selected !== null && knownLocations.some(known => known.equals(selected))) {
          this.baritone.getInputOverrideHandler().setInputForceState(Input.CLICK_RIGHT, true) // TODO find some way to right click even if we're in an ESC menu
          const player = this.ctx.player()
          if (player.containerMenu.containerId !== player.inventoryMenu.containerId) {
            return true
          }
        }
        if (this.arrivalTickCount++ > 20) {
          this.logDirect('Right click timed out')
          return true
        }
        return false // trying to right click, will do it next tick or so
      }
    }
    this.logDirect('Arrived but failed to right click open')
    return true
  }

  private walkIntoInsteadOfAdjacent (block: BlockDef): boolean {
    if (!this.baritone.settings().enterPortal.value) {
      return false
    }
    return block === Blocks.NETHER_PORTAL
  }

  private rightClickOnArrival (block: BlockDef): boolean {
    if (!this.baritone.settings().rightClickContainerOnArrival.value) {
      return false
    }
    return block === Blocks.CRAFTING_TABLE ||
      block === Blocks.FURNACE ||
      block === Blocks.BLAST_FURNACE ||
      block === Blocks.ENDER_CHEST ||
      block === Blocks.CHEST ||
      block === Blocks.TRAPPED_CHEST
  }

  private blockOnTopMustBeRemoved (block: BlockDef): boolean {
    if (!this.rightClickOnArrival(block)) { // only if we plan to actually open it on arrival
      return false
    }
    // only these chests; you can open a crafting table or furnace even with a block on top
    return block === Blocks.ENDER_CHEST || block === Blocks.CHEST || block === Blocks.TRAPPED_CHEST
  }
}

// this is to signal to MineProcess that we don't care about the allowBreak setting
// it is NOT to be used to actually calculate a path
export class GetToBlockCalculationContext extends CalculationContext {
  constructor (baritone: IBaritone, forUseOnAnotherThread: boolean) {
    super(baritone, forUseOnAnotherThread)
  }

  override breakCostMultiplierAt (_x: number, _y: number, _z: number, _current: BlockState): number {
    return 1
  }
}

// safer than direct double comparison from distanceSq
function areAdjacent (posA: BlockPos, posB: BlockPos): boolean {
  const diffX = Math.abs(posA.x - posB.x)
  const diffY = Math.abs(posA.y - posB.y)
  const diffZ = Math.abs(posA.z - posB.z)
  return (diffX + diffY + diffZ) === 1
}
