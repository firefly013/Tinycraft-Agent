// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/MineProcess.java
//
// TS adaptations:
// - Baritone.settings() is per-bot: this.baritone.settings().
// - BaritoneAPI.getProvider().getWorldScanner() is resolved through an optional host hook
//   (getWorldScanner) with FasterWorldScanner.INSTANCE as the upstream default.
// - Rescans run on the path worker's dedicated scan thread (PathWorkerClient.scan) when a
//   pathWorker is available; while a scan is in flight the last known locations stay in use and
//   newer rescan requests coalesce into one pending re-request. Without a pathWorker (before world
//   init/tests) the scan falls back to the main-thread searchWorld implementation.
// - Baritone.getExecutor().execute(task) is resolved through an optional host hook
//   (getExecutor); the default schedules periodic rescan work on the microtask queue so it never
//   runs inside the tick call stack.
// - baritone.bsi (the per-tick BlockStateInterface) is built from ctx on demand with the same
//   options (pathThroughCachedOnly / world border).
// - BlockPos List.contains / distinct / Map keys use coordinate identity explicitly because
//   TS objects do not have Java value equality/hashCode.
// - GoalThreeBlocks and the anonymous branch-point GoalRunAway subclass are named classes in
//   api/pathing/goals so they can round-trip through the worker goal codec.

import { BaritoneProcessHelper } from '../utils/BaritoneProcessHelper'
import type { IBaritone } from '../api/IBaritone'
import type { IMineProcess } from '../api/process/IMineProcess'
import { PathingCommand } from '../api/process/PathingCommand'
import { PathingCommandType } from '../api/process/PathingCommandType'
import { BlockOptionalMeta } from '../api/utils/BlockOptionalMeta'
import { BlockOptionalMetaLookup } from '../api/utils/BlockOptionalMetaLookup'
import { BlockUtils } from '../api/utils/BlockUtils'
import { BlockPos } from '../api/utils/BlockPos'
import { Input } from '../api/utils/input/Input'
import { RotationUtils } from '../utils/RotationUtils'
import { MovementHelper } from '../pathing/movement/MovementHelper'
import { CalculationContext } from '../pathing/movement/CalculationContext'
import { BlockStateInterface } from '../utils/BlockStateInterface'
import { Blocks } from '../utils/Blocks'
import { normalizeBlockName } from '../utils/BlockRegistry'
import { CachedChunk } from '../cache/CachedChunk'
import { FasterWorldScanner } from '../cache/FasterWorldScanner'
import { COST_INF } from '../api/pathing/movement/ActionCosts'
import { GoalBlock } from '../api/pathing/goals/GoalBlock'
import { GoalTwoBlocks } from '../api/pathing/goals/GoalTwoBlocks'
import { GoalThreeBlocks } from '../api/pathing/goals/GoalThreeBlocks'
import { GoalComposite } from '../api/pathing/goals/GoalComposite'
import { GoalRunAway } from '../api/pathing/goals/GoalRunAway'
import { GoalRunAwayNoGoal } from '../api/pathing/goals/GoalRunAwayNoGoal'
import type { Goal } from '../api/pathing/goals/Goal'
import type { IWorldScanner } from '../api/cache/IWorldScanner'
import type { WorldScanFilter } from '../cache/worldScannerHelpers'
import { buildWorldScanRequest, resolveScanWorker, type ScanWorkerLike } from '../worker/scanRequest'
import type { PathScanOutcome, PathScanRequest } from '../worker/pathWorkerClient'
import type { BlockDef, BlockState } from '../utils/BlockState'

function positionKey (pos: BlockPos): string {
  return `${pos.x},${pos.y},${pos.z}`
}

function samePosition (a: BlockPos, b: BlockPos): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z
}

function containsPosition (list: readonly BlockPos[], pos: BlockPos): boolean {
  for (const candidate of list) {
    if (samePosition(candidate, pos)) {
      return true
    }
  }
  return false
}

interface AnticipatedDrop {
  readonly pos: BlockPos
  readonly expires: number
}

interface ExecutorLike {
  execute(task: () => void): void
}


/** Minimal lookup surface used by searchWorld/prune, satisfied by BlockOptionalMetaLookup and worker descriptors. */
export interface MineScanFilter extends WorldScanFilter {
  has(state: BlockState): boolean
}

/**
 * Mine blocks of a certain type
 *
 * @author leijurv
 */
export class MineProcess extends BaritoneProcessHelper implements IMineProcess {
  private filter: BlockOptionalMetaLookup | null = null
  private knownOreLocations: BlockPos[] = []
  private blacklist: BlockPos[] = []
  private anticipatedDrops = new Map<string, AnticipatedDrop>()
  private branchPoint: BlockPos | null = null
  private branchPointRunaway: GoalRunAway | null = null
  private desiredQuantity = 0
  private tickCount = 0

  /** Cancels results from superseded mine()/cancel() calls. */
  private scanToken = 0
  private scanInFlight = false
  private scanFailureLogged = false
  /** True until the initial worker scan started by mine() has produced its first result. */
  private initialScanPending = false
  private pendingRescan: { token: number; already: BlockPos[]; context: CalculationContext } | null = null

  constructor (baritone: IBaritone) {
    super(baritone)
  }

  isActive (): boolean {
    return this.filter !== null
  }

  onTick (calcFailed: boolean, isSafeToCancel: boolean): PathingCommand | null {
    const settings = this.baritone.settings()
    if (this.desiredQuantity > 0) {
      const filter = this.filter
      if (filter === null) {
        return null
      }
      let curr = 0
      for (const stack of this.ctx.player().getInventory().items) {
        if (filter.has(stack)) {
          curr += stack.count
        }
      }
      if (curr >= this.desiredQuantity) {
        this.logDirect('Have ' + curr + ' valid items')
        this.cancel()
        return null
      }
    }
    if (calcFailed) {
      if (this.knownOreLocations.length === 0 && this.scanInFlight) {
        return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
      }
      const filterString = String(this.filter)
      if (this.knownOreLocations.length > 0 && settings.blacklistClosestOnFailure.value) {
        const message = 'Unable to find any path to ' + filterString + ', blacklisting presumably unreachable closest instance...'
        this.logDirect(message)
        if (settings.notificationOnMineFail.value) {
          this.logNotification(message, true)
        }
        const feet = this.ctx.playerFeet()
        let closest: BlockPos | null = null
        let closestDist = Number.POSITIVE_INFINITY
        for (const pos of this.knownOreLocations) {
          const dist = feet.distSqr(pos)
          if (dist < closestDist) {
            closestDist = dist
            closest = pos
          }
        }
        if (closest !== null) {
          this.blacklist.push(closest)
        }
        this.knownOreLocations = this.knownOreLocations.filter(
          pos => !containsPosition(this.blacklist, pos)
        )
      } else {
        const message = 'Unable to find any path to ' + filterString + ', canceling mine'
        this.logDirect(message)
        if (settings.notificationOnMineFail.value) {
          this.logNotification(message, true)
        }
        this.cancel()
        return null
      }
    }

    this.updateLoucaSystem()
    const mineGoalUpdateInterval = settings.mineGoalUpdateInterval.value
    const curr = [...this.knownOreLocations]
    // rescan does nothing in legit mode, so don't spin up a background rescan for it to do nothing
    if (
      mineGoalUpdateInterval !== 0 &&
      this.tickCount++ % mineGoalUpdateInterval === 0 &&
      !settings.legitMine.value &&
      !(this.scanInFlight && curr.length === 0)
    ) {
      const context = new CalculationContext(this.baritone, true)
      this.scheduleRescan(() => this.rescan(curr, context))
    }
    if (settings.legitMine.value) {
      if (!this.addNearby()) {
        this.cancel()
        return null
      }
    }
    const feet = this.ctx.playerFeet()
    let shaft: BlockPos | null = null
    {
      const bsi = this.newBsi()
      let shaftDist = Number.POSITIVE_INFINITY
      for (const pos of curr) {
        if (pos.x !== feet.x || pos.z !== feet.z) {
          continue
        }
        if (pos.y < feet.y) {
          continue
        }
        // after breaking a block, it takes mineGoalUpdateInterval ticks for it to actually update this list =(
        if (bsi.get0(pos.x, pos.y, pos.z).isAir()) {
          continue
        }
        const dist = feet.above().distSqr(pos)
        if (dist < shaftDist) {
          shaftDist = dist
          shaft = pos
        }
      }
    }
    this.baritone.getInputOverrideHandler().clearAllKeys()
    if (shaft !== null && this.ctx.player().onGround()) {
      const pos = shaft
      const bsi = this.newBsi()
      const state = bsi.get0(pos.x, pos.y, pos.z)
      if (!MovementHelper.avoidBreaking(bsi, pos.x, pos.y, pos.z, state, settings)) {
        const rot = RotationUtils.reachable(this.ctx, pos)
        if (rot !== null && isSafeToCancel) {
          this.baritone.getLookBehavior().updateTarget(rot, true)
          MovementHelper.switchToBestToolFor(this.ctx, this.ctx.world().getBlockState(pos))
          if (this.ctx.isLookingAt(pos) || this.ctx.playerRotations().isReallyCloseTo(rot)) {
            this.baritone.getInputOverrideHandler().setInputForceState(Input.CLICK_LEFT, true)
          }
          return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
        }
      }
    }
    if (this.knownOreLocations.length === 0 && this.initialScanPending) {
      // Upstream scans synchronously inside mine(), so no exploration goal is ever handed to
      // pathing before the initial result. The worker scan is async, so pause until it lands.
      return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
    }
    const command = this.updateGoal()
    if (command === null) {
      if (this.scanInFlight) {
        // Initial or refresh scan is still running off-thread; wait instead of cancelling.
        return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
      }
      // none in range
      // maybe say something in chat? (ahem impact)
      this.cancel()
      return null
    }
    return command
  }

  private scheduleRescan (task: () => void): void {
    const host = this.baritone as unknown as { getExecutor?(): ExecutorLike }
    if (typeof host.getExecutor === 'function') {
      host.getExecutor().execute(task)
      return
    }
    queueMicrotask(() => {
      try {
        task()
      } catch (error) {
        // Upstream runs this on the executor thread, where an exception is printed without
        // taking down the client; report it on stderr here for the same behavior.
        console.error('MineProcess rescan failed: ' + String(error))
      }
    })
  }

  private newBsi (): BlockStateInterface {
    return new BlockStateInterface(this.ctx.world(), this.ctx.worldData(), {
      useTheRealWorld: !this.baritone.settings().pathThroughCachedOnly.value,
      worldBorder: this.ctx.world().getWorldBorder?.()
    })
  }

  private updateLoucaSystem (): void {
    const settings = this.baritone.settings()
    const copy = new Map(this.anticipatedDrops)
    const selected = this.ctx.getSelectedBlock()
    if (selected !== null && containsPosition(this.knownOreLocations, selected)) {
      copy.set(positionKey(selected), {
        pos: selected,
        expires: Date.now() + settings.mineDropLoiterDurationMSThanksLouca.value
      })
    }
    // elaborate dance to avoid concurrentmodificationexcepption since rescan thread reads this
    // don't want to slow everything down with a gross lock do we now
    for (const key of this.anticipatedDrops.keys()) {
      const entry = copy.get(key)
      if (entry === undefined || entry.expires < Date.now()) {
        copy.delete(key)
      }
    }
    this.anticipatedDrops = copy
  }

  onLostControl (): void {
    this.mine(0, null)
  }

  displayName0 (): string {
    return 'Mine ' + String(this.filter)
  }

  private updateGoal (): PathingCommand | null {
    const settings = this.baritone.settings()
    const filter = this.filterFilter()
    if (filter === null) {
      return null
    }

    const legit = settings.legitMine.value
    const locs = this.knownOreLocations
    if (locs.length > 0) {
      const context = new CalculationContext(this.baritone)
      const locs2 = MineProcess.prune(
        context,
        [...locs],
        filter,
        settings.mineMaxOreLocationsCount.value,
        this.blacklist,
        this.droppedItemsScan()
      )
      const goal = new GoalComposite(locs2.map(loc => this.coalesce(loc, locs2, context)))
      this.knownOreLocations = locs2
      if (locs2.length > 0) {
        return new PathingCommand(
          goal,
          legit
            ? PathingCommandType.FORCE_REVALIDATE_GOAL_AND_PATH
            : PathingCommandType.REVALIDATE_GOAL_AND_PATH
        )
      }
    }
    // we don't know any ore locations at the moment
    if (!legit && !settings.exploreForBlocks.value) {
      return null
    }
    // only when we should explore for blocks or are in legit mode we do this
    const y = settings.legitMineYLevel.value
    if (this.branchPoint === null) {
      /*if (!baritone.getPathingBehavior().isPathing() && playerFeet().y == y) {
          // cool, path is over and we are at desired y
          branchPoint = playerFeet();
          branchPointRunaway = null;
      } else {
          return new GoalYLevel(y);
      }*/
      this.branchPoint = this.ctx.playerFeet()
    }
    // TODO shaft mode, mine 1x1 shafts to either side
    // TODO also, see if the GoalRunAway with maintain Y at 11 works even from the surface
    if (this.branchPointRunaway === null) {
      this.branchPointRunaway = new GoalRunAwayNoGoal(1, y, this.branchPoint)
    }
    return new PathingCommand(this.branchPointRunaway, PathingCommandType.REVALIDATE_GOAL_AND_PATH)
  }

  private rescan (already: BlockPos[], context: CalculationContext): void {
    const settings = this.baritone.settings()
    const filter = this.filterFilter()
    if (filter === null) {
      this.initialScanPending = false
      return
    }
    if (settings.legitMine.value) {
      this.initialScanPending = false
      return
    }
    const worker = resolveScanWorker(this.baritone)
    if (worker === null) {
      // Main-thread fallback when no path worker exists (before world init / tests). Production
      // Baritone always has a pathWorker after world init, so scans run on the scan worker thread.
      const dropped = this.droppedItemsScan()
      const locs = MineProcess.searchWorld(
        context,
        filter,
        settings.mineMaxOreLocationsCount.value,
        already,
        this.blacklist,
        dropped
      )
      locs.push(...dropped)
      this.initialScanPending = false
      this.applyScanResult(locs)
      return
    }
    const pending = { token: this.scanToken, already: [...already], context }
    if (this.scanInFlight) {
      // Coalesce re-requests while a scan is in flight; the latest request runs afterwards.
      this.pendingRescan = pending
      return
    }
    this.dispatchScan(pending, worker)
  }

  private dispatchScan (
    pending: { token: number; already: BlockPos[]; context: CalculationContext },
    worker: ScanWorkerLike
  ): void {
    const settings = this.baritone.settings()
    const filter = this.filterFilter()
    if (filter === null || settings.legitMine.value) {
      return
    }
    const dropped = this.droppedItemsScan()
    const blacklistSnapshot = [...this.blacklist]
    const max = settings.mineMaxOreLocationsCount.value
    this.scanInFlight = true
    let scanPromise: Promise<PathScanOutcome>
    try {
      const request: PathScanRequest = buildWorldScanRequest(this.baritone, pending.context, {
        filter,
        max,
        alreadyKnown: pending.already,
        blacklist: blacklistSnapshot,
        dropped
      })
      scanPromise = worker.scan(request)
    } catch (error) {
      scanPromise = Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
    void scanPromise.then(outcome => {
      if (pending.token !== this.scanToken) {
        return
      }
      this.scanFailureLogged = false
      this.initialScanPending = false
      const locs = [...outcome.locations]
      locs.push(...outcome.dropped)
      this.applyScanResult(locs)
    }).catch(async error => {
      if (pending.token !== this.scanToken) {
        return
      }
      if (!this.scanFailureLogged) {
        this.scanFailureLogged = true
        this.logDebug('MineProcess worker scan failed, falling back to main-thread scan: ' + String(error))
      }
      // Fall back to the main-thread searchWorld implementation off the current call stack so a
      // failed/terminated scan worker neither cancels mining nor drops the scan.
      await new Promise<void>(resolve => setImmediate(resolve))
      if (pending.token !== this.scanToken) {
        return
      }
      try {
        const locs = MineProcess.searchWorld(
          pending.context,
          filter,
          max,
          pending.already,
          blacklistSnapshot,
          dropped
        )
        locs.push(...dropped)
        this.initialScanPending = false
        this.applyScanResult(locs)
      } catch (fallbackError) {
        this.initialScanPending = false
        console.error('MineProcess main-thread scan fallback failed: ' + String(fallbackError))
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
      this.rescan(next.already, next.context)
    }
  }

  private applyScanResult (locs: BlockPos[]): void {
    const settings = this.baritone.settings()
    const currentBlacklist = this.blacklist
    const filtered = currentBlacklist.length === 0
      ? locs
      : locs.filter(pos => !currentBlacklist.some(b => samePosition(b, pos)))
    if (filtered.length === 0 && !settings.exploreForBlocks.value) {
      const filter = this.filterFilter() ?? this.filter
      const message = 'No locations for ' + String(filter) + ' known, cancelling'
      this.logDirect(message)
      if (settings.notificationOnMineFail.value) {
        this.logNotification(message, true)
      }
      this.cancel()
      return
    }
    this.knownOreLocations = filtered
  }

  private internalMiningGoal (pos: BlockPos, context: CalculationContext, locs: readonly BlockPos[]): boolean {
    // Here, BlockStateInterface is used because the position may be in a cached chunk (the targeted block is one that is kept track of)
    if (containsPosition(locs, pos)) {
      return true
    }
    const state = context.bsi.get0(pos.x, pos.y, pos.z)
    if (this.baritone.settings().internalMiningAirException.value && state.isAir()) {
      return true
    }
    const filter = this.filter
    return filter !== null && filter.has(state) && MineProcess.plausibleToBreak(context, pos)
  }

  private coalesce (loc: BlockPos, locs: readonly BlockPos[], context: CalculationContext): Goal {
    const settings = this.baritone.settings()
    const assumeVerticalShaftMine = !MovementHelper.isFallingBlock(context.bsi.get0(loc.x, loc.y + 1, loc.z).getBlock())
    if (!settings.forceInternalMining.value) {
      if (assumeVerticalShaftMine) {
        // we can get directly below the block
        return new GoalThreeBlocks(loc)
      } else {
        // we need to get feet or head into the block
        return new GoalTwoBlocks(loc)
      }
    }
    const upwardGoal = this.internalMiningGoal(loc.above(), context, locs)
    const downwardGoal = this.internalMiningGoal(loc.below(), context, locs)
    const doubleDownwardGoal = this.internalMiningGoal(loc.below(2), context, locs)
    if (upwardGoal === downwardGoal) { // symmetric
      if (doubleDownwardGoal && assumeVerticalShaftMine) {
        // we have a checkerboard like pattern
        // this one, and the one two below it
        // therefore it's fine to path to immediately below this one, since your feet will be in the doubleDownwardGoal
        // but only if assumeVerticalShaftMine
        return new GoalThreeBlocks(loc)
      } else {
        // this block has nothing interesting two below, but is symmetric vertically so we can get either feet or head into it
        return new GoalTwoBlocks(loc)
      }
    }
    if (upwardGoal) {
      // downwardGoal known to be false
      // ignore the gap then potential doubleDownward, because we want to path feet into this one and head into upwardGoal
      return new GoalBlock(loc)
    }
    // upwardGoal known to be false, downwardGoal known to be true
    if (doubleDownwardGoal && assumeVerticalShaftMine) {
      // this block and two below it are goals
      // path into the center of the one below, because that includes directly below this one
      return new GoalTwoBlocks(loc.below())
    }
    // upwardGoal false, downwardGoal true, doubleDownwardGoal false
    // just this block and the one immediately below, no others
    return new GoalBlock(loc.below())
  }

  droppedItemsScan (): BlockPos[] {
    const settings = this.baritone.settings()
    if (!settings.mineScanDroppedItems.value) {
      return []
    }
    const filter = this.filter
    if (filter === null) {
      return []
    }
    const ret: BlockPos[] = []
    for (const entity of this.ctx.entities()) {
      const item = entity.getItem?.() ?? null
      if (item !== null && filter.has(item)) {
        ret.push(entity.blockPosition())
      }
    }
    for (const entry of this.anticipatedDrops.values()) {
      ret.push(entry.pos)
    }
    return ret
  }

  private static scannerFor (baritone: IBaritone): IWorldScanner {
    const host = baritone as unknown as { getWorldScanner?(): IWorldScanner }
    if (typeof host.getWorldScanner === 'function') {
      return host.getWorldScanner()
    }
    return FasterWorldScanner.INSTANCE
  }

  static searchWorld (
    ctx: CalculationContext,
    filter: MineScanFilter,
    max: number,
    alreadyKnown: readonly BlockPos[],
    blacklist: readonly BlockPos[],
    dropped: BlockPos[]
  ): BlockPos[] {
    let locs: BlockPos[] = []
    const untracked: BlockDef[] = []
    const settings = ctx.settings
    for (const bom of filter.blocks()) {
      const block = bom.getBlock()
      if (CachedChunk.BLOCKS_TO_KEEP_TRACK_OF.has(block)) {
        const pf = ctx.baritone.getPlayerContext().playerFeet()

        // maxRegionDistanceSq 2 means adjacent directly or adjacent diagonally; nothing further than that
        locs.push(...ctx.worldData.getCachedWorld().getLocationsOf(
          BlockUtils.blockToString(block),
          settings.maxCachedWorldScanCount.value,
          pf.x,
          pf.z,
          2
        ))
      } else {
        untracked.push(block)
      }
    }

    locs = MineProcess.prune(ctx, locs, filter, max, blacklist, dropped)

    if (untracked.length > 0 || (settings.extendCacheOnThreshold.value && locs.length < max)) {
      // Scanner implementations only consult blocks()/hasStateId(); the IWorldScanner signature
      // names the main-thread lookup class while worker scans use the same structural filter.
      locs.push(...MineProcess.scannerFor(ctx.getBaritone()).scanChunkRadius(
        ctx.getBaritone().getPlayerContext(),
        filter as unknown as BlockOptionalMetaLookup,
        max,
        10,
        32
      )) // maxSearchRadius is NOT sq
    }

    locs.push(...alreadyKnown)

    return MineProcess.prune(ctx, locs, filter, max, blacklist, dropped)
  }

  private addNearby (): boolean {
    const settings = this.baritone.settings()
    const dropped = this.droppedItemsScan()
    this.knownOreLocations.push(...dropped)
    const playerFeet = this.ctx.playerFeet()
    const bsi = this.newBsi()

    const filter = this.filterFilter()
    if (filter === null) {
      return false
    }

    const searchDist = 10
    const fakedBlockReachDistance = 20 // at least 10 * sqrt(3) with some extra space to account for positioning within the block
    // ores we already know about were getting raytraced again every tick (up to 7 rays each) just to be added a
    // second time and deduplicated by prune
    const alreadyKnown = new Set<string>()
    for (const known of this.knownOreLocations) {
      alreadyKnown.add(positionKey(known))
    }
    for (let x = playerFeet.x - searchDist; x <= playerFeet.x + searchDist; x++) {
      for (let y = playerFeet.y - searchDist; y <= playerFeet.y + searchDist; y++) {
        for (let z = playerFeet.z - searchDist; z <= playerFeet.z + searchDist; z++) {
          // crucial to only add blocks we can see because otherwise this
          // is an x-ray and it'll get caught
          if (filter.has(bsi.get0(x, y, z)) && !alreadyKnown.has(positionKey(new BlockPos(x, y, z)))) {
            const pos = new BlockPos(x, y, z)
            if (
              (settings.legitMineIncludeDiagonals.value &&
                this.knownOreLocations.some(ore => ore.distSqr(pos) <= 2 /* sq means this is pytha dist <= sqrt(2) */)) ||
              RotationUtils.reachable(this.ctx, pos, fakedBlockReachDistance) !== null
            ) {
              this.knownOreLocations.push(pos)
            }
          }
        }
      }
    }
    this.knownOreLocations = MineProcess.prune(
      new CalculationContext(this.baritone),
      this.knownOreLocations,
      filter,
      settings.mineMaxOreLocationsCount.value,
      this.blacklist,
      dropped
    )
    return true
  }

  private static prune (
    ctx: CalculationContext,
    locs2: BlockPos[],
    filter: MineScanFilter,
    max: number,
    blacklist: readonly BlockPos[],
    dropped: BlockPos[]
  ): BlockPos[] {
    const settings = ctx.settings
    // dropped.removeIf(...) mutates the caller's list, like upstream
    let write = 0
    for (let read = 0; read < dropped.length; read++) {
      const drop = dropped[read]!
      let remove = false
      for (const pos of locs2) {
        if (
          pos.distSqr(drop) <= 9 &&
          filter.has(ctx.get(pos.x, pos.y, pos.z)) &&
          MineProcess.plausibleToBreak(ctx, pos)
        ) { // TODO maybe drop also has to be supported? no lava below?
          remove = true
          break
        }
      }
      if (!remove) {
        dropped[write++] = drop
      }
    }
    dropped.length = write

    const droppedKeys = new Set<string>()
    for (const drop of dropped) {
      droppedKeys.add(positionKey(drop))
    }
    const blacklistKeys = new Set<string>()
    for (const pos of blacklist) {
      blacklistKeys.add(positionKey(pos))
    }

    const seen = new Set<string>()
    const locs: BlockPos[] = []
    for (const pos of locs2) {
      const key = positionKey(pos)
      if (seen.has(key)) {
        continue // distinct()
      }
      seen.add(key)

      // remove any that are within loaded chunks that aren't actually what we want
      if (
        ctx.bsi.worldContainsLoadedChunk(pos.x, pos.z) &&
        !filter.has(ctx.get(pos.x, pos.y, pos.z)) &&
        !droppedKeys.has(key)
      ) {
        continue
      }

      // remove any that are implausible to mine (encased in bedrock, or touching lava)
      if (!MineProcess.plausibleToBreak(ctx, pos)) {
        continue
      }

      if (settings.allowOnlyExposedOres.value && !MineProcess.isNextToAir(ctx, pos)) {
        continue
      }

      if (pos.y < settings.minYLevelWhileMining.value + ctx.world.getMinY()) {
        continue
      }

      if (pos.y > settings.maxYLevelWhileMining.value) {
        continue
      }

      if (blacklistKeys.has(key)) {
        continue
      }

      locs.push(pos)
    }

    const playerPos = ctx.baritone.getPlayerContext().player().blockPosition()
    locs.sort((a, b) => a.distSqr(playerPos) - b.distSqr(playerPos))

    if (locs.length > max) {
      return locs.slice(0, max)
    }
    return locs
  }

  static isNextToAir (ctx: CalculationContext, pos: BlockPos): boolean {
    const radius = ctx.settings.allowOnlyExposedOresDistance.value
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dz = -radius; dz <= radius; dz++) {
          if (
            Math.abs(dx) + Math.abs(dy) + Math.abs(dz) <= radius &&
            MovementHelper.isTransparent(ctx.getBlock(pos.x + dx, pos.y + dy, pos.z + dz))
          ) {
            return true
          }
        }
      }
    }
    return false
  }

  static plausibleToBreak (ctx: CalculationContext, pos: BlockPos): boolean {
    const state = ctx.bsi.get0(pos.x, pos.y, pos.z)
    if (MovementHelper.getMiningDurationTicks(ctx, pos.x, pos.y, pos.z, state, true) >= COST_INF) {
      return false
    }
    if (MovementHelper.avoidBreaking(ctx.bsi, pos.x, pos.y, pos.z, state, ctx.settings)) {
      return false
    }

    // bedrock above and below makes it implausible, otherwise we're good
    const above = ctx.bsi.get0(pos.x, pos.y + 1, pos.z).getBlock()
    const below = ctx.bsi.get0(pos.x, pos.y - 1, pos.z).getBlock()
    return !(above.id === Blocks.BEDROCK.id && below.id === Blocks.BEDROCK.id)
  }

  mineByName (quantity: number, ...blocks: string[]): void
  mineByName (...blocks: string[]): void
  mineByName (quantityOrBlock?: number | string, ...blocks: string[]): void {
    if (typeof quantityOrBlock === 'number') {
      this.mine(quantityOrBlock, new BlockOptionalMetaLookup(blocks))
    } else if (quantityOrBlock === undefined) {
      // Java varargs mineByName() with zero blocks constructs an empty lookup.
      this.mine(0, new BlockOptionalMetaLookup([]))
    } else {
      this.mine(0, new BlockOptionalMetaLookup([quantityOrBlock, ...blocks]))
    }
  }

  mine (quantity: number, filter: BlockOptionalMetaLookup | null): void
  mine (filter: BlockOptionalMetaLookup | null): void
  mine (quantity: number, ...boms: Array<BlockOptionalMeta | BlockDef>): void
  mine (...boms: Array<BlockOptionalMeta | BlockDef>): void
  mine (
    quantityOrFilterOrBom?: number | BlockOptionalMetaLookup | BlockOptionalMeta | BlockDef | null,
    ...rest: Array<BlockOptionalMetaLookup | null | BlockOptionalMeta | BlockDef>
  ): void {
    let quantity = 0
    let filter: BlockOptionalMetaLookup | null
    if (quantityOrFilterOrBom === undefined) {
      if (rest.length > 0) {
        throw new TypeError('undefined cannot be combined with other mine arguments')
      }
      filter = new BlockOptionalMetaLookup([])
    } else if (typeof quantityOrFilterOrBom === 'number') {
      quantity = quantityOrFilterOrBom
      const first = rest[0]
      if (rest.length === 1 && (first instanceof BlockOptionalMetaLookup || first === null)) {
        filter = first
      } else {
        for (const item of rest) {
          if (item instanceof BlockOptionalMetaLookup || item === null) {
            throw new TypeError('BlockOptionalMetaLookup cannot be passed alongside other blocks')
          }
        }
        filter = new BlockOptionalMetaLookup(
          (rest.length === 0 ? [] : rest) as Array<BlockOptionalMeta | BlockDef>
        )
      }
    } else if (quantityOrFilterOrBom instanceof BlockOptionalMetaLookup || quantityOrFilterOrBom === null) {
      if (rest.length > 0) {
        throw new TypeError('BlockOptionalMetaLookup cannot be combined with other arguments')
      }
      filter = quantityOrFilterOrBom
    } else {
      for (const item of rest) {
        if (item instanceof BlockOptionalMetaLookup || item === null) {
          throw new TypeError('BlockOptionalMetaLookup cannot be passed alongside other blocks')
        }
      }
      filter = new BlockOptionalMetaLookup(
        [quantityOrFilterOrBom, ...rest] as Array<BlockOptionalMeta | BlockDef>
      )
    }
    this.filter = filter
    if (this.filterFilter() === null) {
      this.filter = null
    }
    this.scanToken++
    this.pendingRescan = null
    this.desiredQuantity = quantity
    this.knownOreLocations = []
    this.blacklist = []
    this.branchPoint = null
    this.branchPointRunaway = null
    this.anticipatedDrops = new Map()
    this.initialScanPending = this.filter !== null && !this.baritone.settings().legitMine.value
    if (filter !== null) {
      this.rescan([], new CalculationContext(this.baritone))
    }
  }

  cancel (): void {
    this.onLostControl()
  }

  private filterFilter (): BlockOptionalMetaLookup | null {
    if (this.filter === null) {
      return null
    }
    const settings = this.baritone.settings()
    if (!settings.allowBreak.value) {
      const allowBreakAnyway = settings.allowBreakAnyway.value.map(name => normalizeBlockName(name))
      const f = new BlockOptionalMetaLookup(
        this.filter.blocks().filter(e => allowBreakAnyway.includes(normalizeBlockName(e.getBlock().name)))
      )
      if (f.blocks().length === 0) {
        this.logDirect('Unable to mine when allowBreak is false and target block is not in allowBreakAnyway!')
        return null
      }
      return f
    }
    return this.filter
  }
}
