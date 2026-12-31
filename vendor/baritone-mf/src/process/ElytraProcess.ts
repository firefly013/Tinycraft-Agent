// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/ElytraProcess.java
//
// Adaptations:
// - Baritone.getExecutor() is gone; destroy/abandon scheduling runs directly on the main thread
//   (the worker owns the only heavy background work).
// - Minecraft Component/chat styling in logs becomes plain strings; ChatFormatting.RED is passed
//   through the optional color argument when the host supports it.
// - ctx.minecraft().execute(...) callbacks run directly on the main-thread promise microtask.
// - The NPF semaphore is unnecessary on a single-threaded main thread and omitted.

import { join } from 'node:path'
import { Vec3 } from 'vec3'
import { BaritoneProcessHelper } from '../utils/BaritoneProcessHelper'
import type { IBaritone } from '../api/IBaritone'
import type { IElytraProcess } from '../api/process/IElytraProcess'
import { PathingCommand } from '../api/process/PathingCommand'
import { PathingCommandType } from '../api/process/PathingCommandType'
import { PathingCommandContext } from '../utils/PathingCommandContext'
import { CalculationContext } from '../pathing/movement/CalculationContext'
import { COST_INF } from '../api/pathing/movement/ActionCosts'
import { MovementFall } from '../pathing/movement/movements/MovementFall'
import { GoalXZ } from '../api/pathing/goals/GoalXZ'
import { GoalBlock } from '../api/pathing/goals/GoalBlock'
import { GoalYLevel } from '../api/pathing/goals/GoalYLevel'
import type { Goal } from '../api/pathing/goals/Goal'
import { BlockPos } from '../api/utils/BlockPos'
import { BetterBlockPos } from '../api/utils/BetterBlockPos'
import { Rotation } from '../api/utils/Rotation'
import { RotationUtils } from '../utils/RotationUtils'
import { Input } from '../api/utils/input/Input'
import { ChatFormatting } from '../api/command/ChatFormatting'
import { EventState } from '../api/event/events/type/EventState'
import type { IGameEventListener } from '../api/event/listener/IGameEventListener'
import type { IPlayerContext } from '../api/utils/IPlayerContext'
import type { TickEvent } from '../api/event/events/TickEvent'
import type { ChunkEvent } from '../api/event/events/ChunkEvent'
import type { WorldEvent } from '../api/event/events/WorldEvent'
import type { BlockChangeEvent } from '../api/event/events/BlockChangeEvent'
import type { PacketEvent } from '../api/event/events/PacketEvent'
import type { IBaritoneProcess } from '../api/process/IBaritoneProcess'
import { NetherPathfinderContext } from './elytra/NetherPathfinderContext'
import { ElytraBehavior } from './elytra/ElytraBehavior'
import { State, StateDescription } from './elytra/ElytraState'
import { getChunkSnapshot, snapshotIsEmpty } from './elytra/elytraChunks'
import { getDimensionInfo, getHeightMotionBlocking } from './elytra/elytraWorld'
import { seedToBigInt } from './elytra/seed'
import type { ElytraWorkerLike } from './elytra/elytraWorkerClient'
import type { ElytraWorkerInitData } from './elytra/elytraProtocol'
import type { ChunkSnapshot } from '../utils/WorldView'
import { BlockState } from '../utils/BlockState'

const SHORT_LANDING_COLUMN_HEIGHT = 15
const LONG_LANDING_COLUMN_HEIGHT = 39
const LANDING_BUBBLE_RADIUS = 4 // how far the air around the aim point has to reach in each direction
const LANDING_SEARCH_BUDGET_NANOS = 2_000_000
const LANDING_SEARCH_RETRY_TICKS = 200
const BAD_LANDING_SPOT_RADIUS = 8

const SAFE_BLOCK_NAMES: ReadonlySet<string> = new Set([
  'netherrack', 'gravel', 'soul_sand', 'soul_soil', 'crimson_nylium', 'warped_nylium',
  'basalt', 'blackstone', 'stone', 'deepslate', 'grass_block', 'sand', 'red_sand',
  'terracotta', 'snow', 'ice', 'mycelium', 'podzol', 'dark_oak_leaves', 'jungle_leaves',
  'end_stone', 'bedrock', 'obsidian', 'cobblestone'
])

const AUTO_JUMP_FAILURE_MSG = 'Failed to compute a walking path to a spot to jump off from. Consider starting from a higher location, near an overhang. Or, you can disable elytraAutoJump and just manually begin gliding.'

function posKey (pos: BlockPos): string {
  return `${pos.x},${pos.y},${pos.z}`
}

function nowNanos (): number {
  return performance.now() * 1e6
}

export interface ElytraProcessOptions {
  /** Test hook: replace the node:worker_threads worker used by NetherPathfinderContext. */
  createWorker?: (data: ElytraWorkerInitData) => ElytraWorkerLike
}

export class ElytraProcess extends BaritoneProcessHelper implements IBaritoneProcess, IElytraProcess {
  static readonly State = State
  static readonly AUTO_JUMP_FAILURE_MSG = AUTO_JUMP_FAILURE_MSG

  state: State = State.START_FLYING
  goingToLandingSpot = false
  landingSpot: BetterBlockPos | null = null
  reachedGoal = false // this basically just prevents potential notification spam
  goal: Goal | null = null
  behavior: ElytraBehavior | null = null
  npfContext: NetherPathfinderContext | null = null
  predictingTerrain = false
  allowTight = false
  allowAboveBuildLimit = false
  allowAboveRoof = false

  landingColumnHeight = SHORT_LANDING_COLUMN_HEIGHT
  badLandingSpots = new Map<string, BetterBlockPos>()
  landingSearch: LandingSearch | null = null
  landingSearchPause = 0 // ticks left before looking again, after a search that found nothing
  landingSearchCameUpEmpty = false
  landingApproach: ElytraBehavior | null = null // has a landing spot for a destination, and no path to it yet

  private readonly options: ElytraProcessOptions

  private constructor (baritone: IBaritone, options: ElytraProcessOptions) {
    super(baritone)
    this.options = options
    // Upstream ElytraProcess inherits the empty IGameEventListener#onTick(TickEvent) default from
    // AbstractGameEventListener alongside its process onTick(boolean, boolean) overload. TypeScript
    // has one method of that name here (the process signature), so register an explicit listener
    // adapter that forwards only the events ElytraProcess overrides; forwarding the event through
    // onTick would pass a TickEvent object where calcFailed is expected.
    const listener: IGameEventListener = {
      onWorldEvent: event => this.onWorldEvent(event),
      onChunkEvent: event => this.onChunkEvent(event),
      onBlockChange: event => this.onBlockChange(event),
      onReceivePacket: event => this.onReceivePacket(event),
      onPostTick: event => this.onPostTick(event)
    }
    baritone.getGameEventHandler().registerEventListener(listener)
  }

  static create (baritone: IBaritone, options: ElytraProcessOptions = {}): IElytraProcess {
    return new ElytraProcess(baritone, options)
  }

  override onLostControl (destroyNpf: boolean = true): void {
    this.state = State.START_FLYING // TODO: null state?
    this.goingToLandingSpot = false
    this.landingSpot = null
    this.landingSearch = null
    this.landingSearchPause = 0
    this.landingSearchCameUpEmpty = false
    this.reachedGoal = false
    this.goal = null
    this.abandonLandingApproach()
    this.destroyBehaviorAsync()
    if (destroyNpf) {
      this.destroyNpfContextAsync()
    }
  }

  isActive (): boolean {
    return this.behavior !== null
  }

  resetState (): void {
    const destination = this.currentDestination()
    this.onLostControl()
    if (destination !== null) {
      this.pathToBlockPos(destination)
      this.repackChunks()
    }
  }

  onTick (calcFailed: boolean, isSafeToCancel: boolean): PathingCommand | null {
    try {
      const settings = this.baritone.settings()
      const behavior = this.behavior
      if (behavior === null) {
        return new PathingCommand(null, PathingCommandType.CANCEL_AND_SET_GOAL)
      }
      const seedSetting = settings.elytraNetherSeed.value
      if (seedToBigInt(seedSetting) !== behavior.npfContext.getSeed()) {
        this.logDirect('Nether seed changed, recalculating path')
        this.resetState()
      }
      const dimensionName = getDimensionInfo(this.ctx).name
      if (this.predictingTerrain !== settings.elytraPredictTerrain.value && dimensionName === 'nether') {
        this.logDirect('elytraPredictTerrain setting changed, recalculating path from scratch')
        this.predictingTerrain = settings.elytraPredictTerrain.value
        this.resetState()
      }
      if (this.allowTight !== settings.elytraAllowTightSpaces.value) {
        this.logDirect('elytraAllowTightSpaces setting changed, recalculating path from scratch')
        this.allowTight = settings.elytraAllowTightSpaces.value
        this.resetState()
      }
      if (this.allowAboveBuildLimit !== settings.elytraAllowAboveBuildLimit.value) {
        this.logDirect('elytraAllowAboveBuildLimit setting changed, recalculating path from scratch')
        this.allowAboveBuildLimit = settings.elytraAllowAboveBuildLimit.value
        this.resetState()
      }
      if (this.allowAboveRoof !== settings.elytraAllowAboveRoof.value && dimensionName === 'nether') {
        this.logDirect('elytraAllowAboveRoof setting changed, recalculating path from scratch')
        this.allowAboveRoof = settings.elytraAllowAboveRoof.value
        this.resetState()
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.logDirectColored(message, ChatFormatting.RED)
      return new PathingCommand(null, PathingCommandType.CANCEL_AND_SET_GOAL)
    }

    const activeBehavior = this.behavior
    if (activeBehavior === null) {
      return new PathingCommand(null, PathingCommandType.CANCEL_AND_SET_GOAL)
    }

    if (this.landingApproach !== null && !this.landingApproach.pathManager.getPath().isEmpty()) {
      // the way to the landing spot is known, so from this tick on that is the path to fly
      this.logDirect('Found potential landing spot.')
      const arrived = activeBehavior
      this.behavior = this.landingApproach
      this.landingApproach = null
      this.landingSpot = this.behavior.destination
      this.goingToLandingSpot = true
      this.reachedGoal = false
      arrived.destroy()
    }

    const behavior = this.behavior!
    behavior.onTick()

    if (calcFailed) {
      this.onLostControl()
      this.logDirect(AUTO_JUMP_FAILURE_MSG)
      return new PathingCommand(null, PathingCommandType.CANCEL_AND_SET_GOAL)
    }

    const settings = this.baritone.settings()
    const player = this.ctx.player()
    let safetyLanding = false
    if (player.isFallFlying() && this.shouldLandForSafety()) {
      if (settings.elytraAllowEmergencyLand.value) {
        this.logDirect('Emergency landing - almost out of elytra durability or fireworks')
        safetyLanding = true
      } else {
        this.logDirect("almost out of elytra durability or fireworks, but I'm going to continue since elytraAllowEmergencyLand is false")
      }
    }
    if (player.isFallFlying() && this.state !== State.LANDING && (behavior.pathManager.isComplete() || safetyLanding)) {
      const last = behavior.pathManager.path.getLast()
      if (last !== null && (player.position().distanceSquared(last.getCenter()) < (48 * 48) || safetyLanding) &&
        (!this.goingToLandingSpot || (safetyLanding && this.landingSpot === null)) && this.landingApproach === null) {
        // until this finds somewhere and the way there is known, we keep orbiting the last node
        const landingSpot = this.findSafeLandingSpot(this.ctx.playerFeet())
        if (landingSpot !== null) {
          this.approachLandingSpot(landingSpot)
        }
      }

      if (last !== null && player.position().distanceSquared(last.getCenter()) < 1) {
        if (settings.notificationOnPathComplete.value && !this.reachedGoal) {
          this.logNotification('Pathing complete', false)
        }
        if (settings.disconnectOnArrival.value && !this.reachedGoal) {
          // don't be active when the user logs back in
          this.onLostControl()
          this.ctx.world().disconnect?.()
          return new PathingCommand(null, PathingCommandType.CANCEL_AND_SET_GOAL)
        }
        this.reachedGoal = true

        // we are goingToLandingSpot and we are in the last node of the path
        if (this.goingToLandingSpot && this.landingSpot !== null) {
          this.state = State.LANDING
          this.logDirect('Above the landing spot, landing...')
        }
      }
    }

    if (this.state === State.LANDING) {
      const endPos = this.landingSpot !== null ? this.landingSpot : behavior.pathManager.path.getLast()
      if (player.isFallFlying() && endPos !== null) {
        const from = player.position()
        const to = new Vec3(endPos.x + 0.5, from.y, endPos.z + 0.5)
        const rotation = RotationUtils.calcRotationFromVec3d(from, to, this.ctx.playerRotations())
        this.baritone.getLookBehavior().updateTarget(new Rotation(rotation.getYaw(), 0), false) // this will be overwritten, probably, by behavior tick

        if (player.position().y < endPos.y - this.landingColumnHeight) {
          this.logDirect('bad landing spot, trying again...')
          this.landingSpotIsBad(endPos)
        }
      }
    }

    if (player.isFallFlying()) {
      behavior.landingMode = this.state === State.LANDING
      this.goal = null
      this.baritone.getInputOverrideHandler().clearAllKeys()
      // every tick that doesn't steer flies wherever the free look camera points
      behavior.npfContext.acquireReadLock()
      try {
        behavior.tick()
      } finally {
        behavior.npfContext.releaseReadLock()
      }
      return new PathingCommand(null, PathingCommandType.CANCEL_AND_SET_GOAL)
    } else if (this.state === State.LANDING) {
      const motion = this.ctx.playerMotion()
      if (Math.sqrt(motion.x * motion.x + motion.z * motion.z) > 0.001) {
        this.logDirect('Landed, but still moving, waiting for velocity to die down... ')
        this.baritone.getInputOverrideHandler().setInputForceState(Input.SNEAK, true)
        return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
      }
      this.logDirect('Done :)')
      this.baritone.getInputOverrideHandler().clearAllKeys()
      this.onLostControl()
      return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
    }

    if (this.state === State.FLYING || this.state === State.START_FLYING) {
      this.state = player.onGround() && settings.elytraAutoJump.value
        ? State.LOCATE_JUMP
        : State.START_FLYING
    }

    if (this.state === State.LOCATE_JUMP) {
      if (this.shouldLandForSafety()) {
        this.logDirect('Not taking off, because elytra durability or fireworks are so low that I would immediately emergency land anyway.')
        this.onLostControl()
        return new PathingCommand(null, PathingCommandType.CANCEL_AND_SET_GOAL)
      }
      if (this.goal === null) {
        this.goal = new GoalYLevel(31)
      }
      const executor = this.baritone.getPathingBehavior().getCurrent()
      if (executor !== null && executor.getPath().getGoal() === this.goal) {
        const fall = executor.getPath().movements().find(movement => movement instanceof MovementFall) ?? null

        if (fall !== null) {
          const src = fall.getSrc()
          const dest = fall.getDest()
          const from = new BetterBlockPos(
            Math.trunc((src.x + dest.x) / 2),
            Math.trunc((src.y + dest.y) / 2),
            Math.trunc((src.z + dest.z) / 2)
          )
          behavior.pathManager.pathToDestination(from).then(() => {
            this.state = State.GET_TO_JUMP
          }, () => {
            this.onLostControl()
          })
          this.state = State.PAUSE
        } else {
          this.onLostControl()
          this.logDirect(AUTO_JUMP_FAILURE_MSG)
          return new PathingCommand(null, PathingCommandType.CANCEL_AND_SET_GOAL)
        }
      }
      return new PathingCommandContext(this.goal, PathingCommandType.SET_GOAL_AND_PAUSE, new WalkOffCalculationContext(this.baritone))
    }

    // yucky
    if (this.state === State.PAUSE) {
      return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
    }

    if (this.state === State.GET_TO_JUMP) {
      const executor = this.baritone.getPathingBehavior().getCurrent()
      // TODO 1.21.5: replace `ctx.player().getDeltaMovement().y < -0.377` with `ctx.player().fallDistance > 1.0f`
      const canStartFlying = player.getDeltaMovement().y < -0.377 &&
        !isSafeToCancel &&
        executor !== null &&
        executor.getPath().movements()[executor.getPosition()] instanceof MovementFall

      if (canStartFlying) {
        this.state = State.START_FLYING
      } else {
        return new PathingCommand(null, PathingCommandType.SET_GOAL_AND_PATH)
      }
    }

    if (this.state === State.START_FLYING) {
      if (!isSafeToCancel) {
        // owned
        const pathingBehavior = this.baritone.getPathingBehavior() as unknown as { secretInternalSegmentCancel(): void }
        pathingBehavior.secretInternalSegmentCancel()
      }
      this.baritone.getInputOverrideHandler().clearAllKeys()
      // TODO 1.21.5: replace `ctx.player().getDeltaMovement().y < -0.377` with `ctx.player().fallDistance > 1.0f`
      if (player.getDeltaMovement().y < -0.377) {
        this.baritone.getInputOverrideHandler().setInputForceState(Input.JUMP, true)
      }
    }
    return new PathingCommand(null, PathingCommandType.CANCEL_AND_SET_GOAL)
  }

  landingSpotIsBad (endPos: BetterBlockPos): void {
    this.badLandingSpots.set(posKey(endPos), endPos)
    if (this.landingApproach !== null && endPos.equals(this.landingApproach.destination)) {
      // never set off for this one, so the search carries on from the next column
      this.abandonLandingApproach()
    } else if (this.landingSpot !== null && endPos.equals(this.landingSpot)) {
      this.goingToLandingSpot = false
      this.landingSpot = null
      this.landingSearch = null
      this.state = State.FLYING
    }
  }

  /**
   * Starts working out how to fly to a landing spot. The path we have keeps being flown until that is known: a
   * behavior with no path yet does not steer, and a tick that does not steer flies wherever the camera points.
   */
  approachLandingSpot (spot: BetterBlockPos): void {
    const approach = new ElytraBehavior(this.baritone, this, this.getNpfContext(), spot, true)
    this.landingApproach = approach
    approach.pathManager.pathToDestination().then(() => {}, () => {
      if (this.landingApproach === approach) {
        this.landingSpotIsBad(spot)
      }
    })
  }

  abandonLandingApproach (): void {
    const approach = this.landingApproach
    if (approach !== null) {
      this.landingApproach = null
      approach.destroy()
    }
  }

  destroyBehaviorAsync (): void {
    const behavior = this.behavior
    if (behavior !== null) {
      this.behavior = null
      behavior.destroy()
    }
  }

  priority (): number {
    return 0 // higher priority than CustomGoalProcess
  }

  displayName0 (): string {
    return 'Elytra - ' + StateDescription[this.state]
  }

  repackChunks (): void {
    if (this.npfContext === null) return

    const world = this.ctx.world()
    const playerPos = this.ctx.playerFeet()

    const playerChunkX = playerPos.getX() >> 4
    const playerChunkZ = playerPos.getZ() >> 4

    const minX = playerChunkX - 40
    const minZ = playerChunkZ - 40
    const maxX = playerChunkX + 40
    const maxZ = playerChunkZ + 40

    for (let x = minX; x <= maxX; x++) {
      for (let z = minZ; z <= maxZ; z++) {
        if (!world.hasChunk(x, z)) {
          continue
        }
        this.npfContext.queueForPacking(() => {
          const chunk = getChunkSnapshot(world, x, z)
          if (chunk === null || snapshotIsEmpty(chunk)) {
            return null
          }
          return chunk
        })
      }
    }
  }

  currentDestination (): BlockPos | null {
    return this.behavior !== null ? this.behavior.destination : null
  }

  getPath (): BetterBlockPos[] {
    return this.behavior !== null ? this.behavior.pathManager.getPath().toArray() : []
  }

  pathTo (destination: BlockPos): void
  pathTo (destination: Goal | null): void
  pathTo (destination: BlockPos | Goal | null): void {
    if (destination instanceof GoalBlock) {
      this.pathToBlockPos(new BlockPos(destination.x, destination.y, destination.z))
      return
    }
    if (destination instanceof GoalXZ) {
      // ElytraBehavior will automatically change the destination height depending on if we're above or below the roof
      this.pathToBlockPos(new BlockPos(destination.getX(), 64, destination.getZ()))
      return
    }
    if (destination instanceof BlockPos) {
      this.pathToBlockPos(destination)
      return
    }
    throw new Error('The goal must be a GoalXZ or GoalBlock')
  }

  pathToBlockPos (destination: BlockPos): void {
    if (!this.isSupportedPos(destination)) {
      throw new Error('The goal must be within bounds to use elytra flight.')
    }

    if (this.ctx.player() !== null && !this.isSupportedPos(this.ctx.playerFeet())) {
      throw new Error('The player must be within bounds to use elytra flight.')
    }

    this.badLandingSpots.clear()
    this.pathTo0(destination, false)
  }

  private pathTo0 (destination: BlockPos, appendDestination: boolean): void {
    if (this.ctx.player() === null) {
      return
    }
    this.onLostControl(false)
    const settings = this.baritone.settings()
    this.predictingTerrain = getDimensionInfo(this.ctx).name === 'nether' && settings.elytraPredictTerrain.value
    this.allowTight = settings.elytraAllowTightSpaces.value
    this.allowAboveBuildLimit = settings.elytraAllowAboveBuildLimit.value
    this.allowAboveRoof = settings.elytraAllowAboveRoof.value
    this.behavior = new ElytraBehavior(this.baritone, this, this.getNpfContext(), destination, appendDestination)
    if (this.ctx.world() !== null) {
      this.repackChunks()
    }
    this.behavior.pathTo()
  }

  private isSupportedPos (pos: BlockPos): boolean {
    const settings = this.baritone.settings()
    const minY = this.ctx.world().getMinY()
    const dimension = getDimensionInfo(this.ctx)
    const isNether = dimension.name === 'nether'
    const maxY = (isNether && !settings.elytraAllowAboveRoof.value)
      ? 127
      : Math.min(minY + 384, this.ctx.world().getHeight() + minY)

    const aboveRoof = settings.elytraAllowAboveRoof.value
    const aboveBuild = settings.elytraAllowAboveBuildLimit.value

    const enforceMaxY = isNether ? !(aboveRoof && aboveBuild) : !aboveBuild

    if (pos.getY() < minY) {
      return false
    }

    return !enforceMaxY || pos.getY() < maxY
  }

  shouldLandForSafety (): boolean {
    const settings = this.baritone.settings()
    const player = this.ctx.player()
    const chest = player.getItemBySlot?.('chest') ?? null
    if (chest === null || chest.name !== 'elytra' ||
      (chest.getMaxDamage?.() ?? 0) - (chest.getDamageValue?.() ?? 0) < settings.elytraMinimumDurability.value) {
      // elytrabehavior replaces when durability <= minimumDurability, so if durability < minimumDurability then we can reasonably assume that the elytra will soon be broken without replacement
      return true
    }

    const inv = player.getInventory().items
    let qty = 0
    for (let i = 0; i < 36; i++) {
      const stack = inv[i]
      if (stack !== undefined && ElytraBehavior.isFireworks(stack)) {
        qty += stack.count
      }
    }
    if (qty <= settings.elytraMinFireworksBeforeLanding.value) {
      return true
    }
    return false
  }

  isLoaded (): boolean {
    return true
  }

  isSafeToCancel (): boolean {
    return !this.isActive() || !(this.state === State.FLYING || this.state === State.START_FLYING)
  }

  onWorldEvent (event: WorldEvent): void {
    if (event.getWorld() !== null && event.getWorld() !== undefined && event.getState() === EventState.POST) {
      // Exiting the world, just destroy
      this.destroyBehaviorAsync()
    }
  }

  onChunkEvent (event: ChunkEvent): void {
    if (event.isPostPopulate()) {
      // somewhere a search that found nothing hasn't looked
      this.landingSearchPause = 0
    }
    if (this.behavior !== null) this.behavior.onChunkEvent(event)
  }

  onBlockChange (event: BlockChangeEvent): void {
    if (this.behavior !== null) this.behavior.onBlockChange(event)
  }

  onReceivePacket (event: PacketEvent): void {
    if (this.behavior !== null) this.behavior.onReceivePacket(event)
  }

  onPostTick (event: TickEvent): void {
    const procThisTick = this.baritone.getPathingControlManager().mostRecentInControl()
    if (this.behavior !== null && procThisTick === this) this.behavior.onPostTick(event)
  }

  get playerContext (): IPlayerContext {
    return this.ctx
  }

  private logDirectColored (message: string, color: ChatFormatting): void {
    const logDirect = this.baritone.logDirect as unknown as (m: string, c?: ChatFormatting) => void
    logDirect.call(this.baritone, message, color)
  }

  isInBounds (pos: BlockPos): boolean {
    const settings = this.baritone.settings()
    const minY = this.ctx.world().getMinY()
    const maxY = (getDimensionInfo(this.ctx).name === 'nether' && !settings.elytraAllowAboveRoof.value)
      ? 127
      : Math.min(minY + 384, this.ctx.world().getHeight() + minY)
    return pos.getY() >= minY && pos.getY() < maxY
  }

  isSafeBlockName (name: string): boolean {
    if (name === 'nether_bricks') {
      return this.baritone.settings().elytraAllowLandOnNetherFortress.value
    }
    return SAFE_BLOCK_NAMES.has(name)
  }

  isSafeBlock (stateOrBlock: BlockPos | { name: string }): boolean {
    if (stateOrBlock instanceof BlockPos) {
      return this.isSafeBlockState(this.ctx.world().getBlockState(stateOrBlock))
    }
    return this.isSafeBlockName(stateOrBlock.name)
  }

  private isSafeBlockState (state: BlockState): boolean {
    return this.isSafeBlockName(state.getBlock().name)
  }

  isAtEdge (pos: BlockPos): boolean {
    return !this.isSafeBlock(pos.north()) ||
      !this.isSafeBlock(pos.south()) ||
      !this.isSafeBlock(pos.east()) ||
      !this.isSafeBlock(pos.west()) ||
      // corners
      !this.isSafeBlock(pos.north().west()) ||
      !this.isSafeBlock(pos.north().east()) ||
      !this.isSafeBlock(pos.south().west()) ||
      !this.isSafeBlock(pos.south().east())
  }

  /**
   * How far out from the middle of its column a descent has to have room, by how far below the aim point it has
   * sunk.
   */
  static descentRadius (depth: number): number {
    if (depth <= 6) {
      return LANDING_BUBBLE_RADIUS
    }
    if (depth <= 8) {
      return 3
    }
    if (depth <= 13) {
      return 2
    }
    return 1
  }

  /**
   * Anything in the way down gets landed on instead of the block we picked, and then slid off of.
   */
  isDescentClear (pos: BlockPos, height: number): boolean {
    for (let y = 1; y <= height + LANDING_BUBBLE_RADIUS; y++) {
      const radius = ElytraProcess.descentRadius(height - y)
      for (let x = -radius; x <= radius; x++) {
        for (let z = -radius; z <= radius; z++) {
          const checkPos = new BlockPos(pos.getX() + x, pos.getY() + y, pos.getZ() + z)
          if (!this.ctx.world().getBlockState(checkPos).isAir()) {
            return false
          }
        }
      }
    }
    return true
  }

  findSafeLandingSpot (start: BetterBlockPos): BetterBlockPos | null {
    if (this.landingSearchPause > 0) {
      this.landingSearchPause--
      return null
    }
    const aboveTerrain = this.ctx.player().getY() > getHeightMotionBlocking(this.ctx.world(), start.getX(), start.getZ())
    if (this.landingSearch === null || !this.landingSearch.isCompatible(aboveTerrain)) {
      if (this.landingSearch === null && !this.landingSearchCameUpEmpty) {
        this.logDirect('Path complete, searching for safe landing spot...')
      }
      const center = this.behavior !== null && this.isChunkLoaded(this.behavior.destination)
        ? this.behavior.destination
        : start
      this.landingSearch = new LandingSearch(this, center, aboveTerrain)
    }

    const landingSpot = this.landingSearch.advance()
    if (landingSpot !== null) {
      this.landingColumnHeight = this.landingSearch.columnHeight
      this.landingSearchCameUpEmpty = false
    } else if (this.landingSearch.exhausted) {
      if (!this.landingSearchCameUpEmpty) {
        this.logDirect(`No safe landing spot in the loaded chunks. Staying in the air, and looking again when more load or every ${LANDING_SEARCH_RETRY_TICKS / 20} seconds`)
      }
      // with nowhere else left, the ones that didn't work out are worth another go
      this.badLandingSpots.clear()
      this.landingSearchCameUpEmpty = true
      this.landingSearch = null
      this.landingSearchPause = LANDING_SEARCH_RETRY_TICKS
    }
    return landingSpot
  }

  /**
   * A spot we couldn't get to, or that we missed, is usually one of many in the same cave or on the same ledge.
   */
  isNearBadLandingSpot (aim: BetterBlockPos): boolean {
    for (const bad of this.badLandingSpots.values()) {
      if (Math.abs(bad.x - aim.x) <= BAD_LANDING_SPOT_RADIUS &&
        Math.abs(bad.y - aim.y) <= BAD_LANDING_SPOT_RADIUS &&
        Math.abs(bad.z - aim.z) <= BAD_LANDING_SPOT_RADIUS) {
        return true
      }
    }
    return false
  }

  isChunkLoaded (pos: BetterBlockPos): boolean {
    return this.ctx.world().hasChunk(pos.x >> 4, pos.z >> 4)
  }

  private getNpfContext (): NetherPathfinderContext {
    if (this.npfContext === null) {
      const settings = this.baritone.settings()
      let cache: string | null = null
      if (settings.elytraUseCache.value) {
        const worldData = this.baritone.getWorldProvider().getCurrentWorld()
        if (worldData === null) {
          throw new Error('No world loaded')
        }
        const directory = (worldData as unknown as { directory?: unknown }).directory
        if (typeof directory !== 'string') {
          throw new Error('WorldData does not expose a directory for the elytra cache')
        }
        cache = join(directory, 'cache')
      }
      this.npfContext = new NetherPathfinderContext(
        settings.elytraNetherSeed.value,
        cache,
        this.ctx.world(),
        {
          settings,
          worldData: this.ctx.worldData(),
          ...(this.options.createWorker === undefined ? {} : { createWorker: this.options.createWorker })
        }
      )
    }
    return this.npfContext
  }

  private destroyNpfContextAsync (): void {
    const npf = this.npfContext
    if (npf !== null) {
      this.npfContext = null
      npf.destroy()
    }
  }
}

class LandingSearch {
  readonly center: BetterBlockPos
  // above the terrain, the only block of a column we can come down onto is its highest
  readonly aboveTerrain: boolean
  // under something, any floor with enough room over it will do. that includes the highest block of a column,
  // unless what we are under is the roof of the nether, which has that block on its other side
  readonly skyFloors: boolean
  ring = 0 // how far out this square is
  index = 0 // how far around it
  ringLoaded = false
  exhausted = false
  columnHeight = SHORT_LANDING_COLUMN_HEIGHT
  chunk: ChunkSnapshot | null = null
  lookedClosely = false // at the room over some block of the column just read, which is the slow part

  private readonly process: ElytraProcess

  constructor (process: ElytraProcess, center: BetterBlockPos, aboveTerrain: boolean) {
    this.process = process
    this.center = center
    this.aboveTerrain = aboveTerrain
    this.skyFloors = aboveTerrain || getDimensionInfo(process.playerContext).name !== 'nether'
  }

  isCompatible (aboveTerrain: boolean): boolean {
    // an emergency landing is centered on where we were, and that gets left behind
    return this.aboveTerrain === aboveTerrain && this.process.isChunkLoaded(this.center)
  }

  advance (): BetterBlockPos | null {
    const deadline = nowNanos() + LANDING_SEARCH_BUDGET_NANOS
    this.chunk = null // it could have unloaded since last tick
    for (let columns = 1; !this.exhausted; columns++) {
      const side = Math.trunc(this.index / Math.max(1, 2 * this.ring))
      const along = this.index - side * 2 * this.ring
      let dx: number
      let dz: number
      switch (side) {
        case 0:
          dx = along - this.ring
          dz = -this.ring
          break
        case 1:
          dx = this.ring
          dz = along - this.ring
          break
        case 2:
          dx = this.ring - along
          dz = this.ring
          break
        default:
          dx = -this.ring
          dz = this.ring - along
          break
      }
      const landingSpot = this.scanColumn(this.center.x + dx, this.center.z + dz)
      if (++this.index >= Math.max(1, 8 * this.ring)) {
        // the loaded chunks are one patch around the player, so a square that misses it entirely is past it
        this.exhausted = !this.ringLoaded
        this.ring++
        this.index = 0
        this.ringLoaded = false
      }
      if (landingSpot !== null) {
        return landingSpot
      }
      if ((this.lookedClosely || (columns & 7) === 0) && nowNanos() >= deadline) {
        return null
      }
      this.lookedClosely = false
    }
    return null
  }

  scanColumn (x: number, z: number): BetterBlockPos | null {
    const world = this.process.playerContext.world()
    if (this.chunk === null || this.chunk.chunkX !== (x >> 4) || this.chunk.chunkZ !== (z >> 4)) {
      this.chunk = getChunkSnapshot(world, x >> 4, z >> 4)
    }
    if (this.chunk === null || snapshotIsEmpty(this.chunk)) {
      return null
    }
    this.ringLoaded = true
    const chunk = this.chunk
    const states = chunk.states
    const sections = Math.floor(chunk.height / 16)
    let sky = true // nothing but air from here up
    let air = 0 // how much air there is right above this block
    for (let section = sections - 1; section >= 0; section--) {
      const sectionBase = section * 16 * 256
      let onlyAir = true
      for (let i = 0; i < 16 * 256; i++) {
        if (!BlockStateHolder.isAirId(states[sectionBase + i]!)) {
          onlyAir = false
          break
        }
      }
      if (onlyAir) {
        air += 16
        continue
      }
      for (let y = 15; y >= 0; y--) {
        const relY = section * 16 + y
        const state = BlockStateHolder.fromSnapshot(chunk, x & 15, relY, z & 15)
        if (state.isAir()) {
          air++
          continue
        }
        if ((sky ? this.skyFloors : !this.aboveTerrain) && this.process.isSafeBlockName(state.getBlock().name)) {
          const landingSpot = this.checkLandingSpot(x, chunk.minY + relY, z, sky, air)
          if (landingSpot !== null) {
            return landingSpot
          }
        }
        if (this.aboveTerrain) {
          return null
        }
        sky = false
        air = 0
      }
    }
    return null
  }

  /**
   * @param sky      whether there is only air above this block, which is one that is safe to stand on
   * @param airAbove how many blocks of air are right above it, as far as the top of the world
   */
  checkLandingSpot (x: number, y: number, z: number, sky: boolean, airAbove: number): BetterBlockPos | null {
    const height = sky && this.process.playerContext.playerFeet().y - y >= LONG_LANDING_COLUMN_HEIGHT
      ? LONG_LANDING_COLUMN_HEIGHT
      : SHORT_LANDING_COLUMN_HEIGHT
    // the aim point is that far above the block, and the air has to reach that far above the aim point
    if (!sky && airAbove < height + LANDING_BUBBLE_RADIUS) {
      return null
    }
    const pos = new BetterBlockPos(x, y, z)
    const aim = pos.above(height)
    if (!this.process.isInBounds(pos.above()) || this.process.isNearBadLandingSpot(aim) || this.process.isAtEdge(pos)) {
      return null
    }
    this.lookedClosely = true
    if (!this.process.isDescentClear(pos, height)) {
      return null
    }
    this.columnHeight = height
    return aim
  }
}

// Small helper to avoid importing BlockState in the LandingSearch scan loop on every access.
const BlockStateHolder = {
  isAirId (stateId: number): boolean {
    return BlockState.fromStateId(stateId).isAir()
  },
  fromSnapshot (chunk: ChunkSnapshot, x: number, relY: number, z: number): BlockState {
    return BlockState.fromStateId(chunk.states[(relY * 256) + (z * 16) + x]!)
  }
}

export class WalkOffCalculationContext extends CalculationContext {
  /** Marker read by worker context snapshots to forbid block changes (overridden methods below). */
  readonly forbidBlockChanges = true

  constructor (baritone: IBaritone) {
    super(baritone, true)
    this.allowFallIntoLava = true
    this.minFallHeight = 8
    this.maxFallHeightNoWater = 10000
  }

  override costOfPlacingAt (_x: number, _y: number, _z: number, _current: BlockState): number {
    return COST_INF
  }

  override breakCostMultiplierAt (_x: number, _y: number, _z: number, _current: BlockState): number {
    return COST_INF
  }

  override placeBucketCost (): number {
    return COST_INF
  }
}
