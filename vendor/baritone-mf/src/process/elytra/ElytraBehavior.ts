// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/ElytraBehavior.java
//
// Adaptations:
// - Minecraft's EventBus has no RenderEvent in Phase 1; the render telemetry fields are still
//   maintained, onRenderPass is omitted.
// - Minecraft Vec3/AABB are immutable; vec3's helpers mutate, so immutable vector helpers are
//   used everywhere.
// - ctx.minecraft().execute(...) becomes direct main-thread promise callbacks / microtasks (the
//   main-thread JS event loop is the client thread).
// - The Java single-thread solver executor is folded into tick(): under mineflayer's
//   post-physics physicsTick ordering a solver context built at the end of tick N never matches
//   the start of tick N+1, so deferred solving always ran twice (a wasted async solve plus the
//   synchronous fallback). tick() calls solveAngles exactly once synchronously per flying tick,
//   preserving upstream's 3-relaxation / 3-tick fallback semantics; onPostTick only refreshes the
//   nearest path node.
// - Firework attachment / tickCount come from the adapter EntityLike extension
//   (getAttachedToTargetId / getTickCount), and firework data from ItemLike#getComponent('fireworks').

import { Vec3 } from 'vec3'
import type { IBaritone } from '../../api/IBaritone'
import { BlockStateInterface } from '../../utils/BlockStateInterface'
import { MovementHelper } from '../../pathing/movement/MovementHelper'
import { RotationUtils } from '../../utils/RotationUtils'
import { Rotation } from '../../api/utils/Rotation'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import type { BlockPos } from '../../api/utils/BlockPos'
import { HitResultType } from '../../api/utils/HitResult'
import { Input } from '../../api/utils/input/Input'
import { AABB } from '../../api/utils/AABB'
import { Pair } from '../../api/utils/Pair'
import { Mth } from '../../utils/Mth'
import { BaritoneMath } from '../../utils/BaritoneMath'
import { NetherPathfinderContext } from './NetherPathfinderContext'
import type { IElytraPathFinder } from './IElytraPathFinder'
import { NetherPath } from './NetherPath'
import { UnpackedSegment } from './UnpackedSegment'
import { PathCalculationException } from './PathCalculationException'
import { BuildLimitPathFinder } from './BuildLimitPathFinder'
import { State } from './ElytraState'
import { getDimensionInfo, isVec3Like } from './elytraWorld'
import { getChunkSnapshot } from './elytraChunks'
import type { IPlayerContext } from '../../api/utils/IPlayerContext'
import type { ItemLike, PlayerLike } from '../../api/utils/PlayerLike'
import type { EntityLike } from '../../api/utils/EntityLike'
import type { TickEvent } from '../../api/event/events/TickEvent'
import { TickType } from '../../api/event/events/TickEvent'
import type { ChunkEvent } from '../../api/event/events/ChunkEvent'
import type { BlockChangeEvent } from '../../api/event/events/BlockChangeEvent'
import type { PacketEvent } from '../../api/event/events/PacketEvent'
import type { ElytraProcess } from '../ElytraProcess'
import type { ITickableAimProcessor } from '../../api/behavior/look/ITickableAimProcessor'

const ZERO_VEC = new Vec3(0, 0, 0)

function addVec (a: Vec3, b: Vec3): Vec3 {
  return new Vec3(a.x + b.x, a.y + b.y, a.z + b.z)
}

function subVec (a: Vec3, b: Vec3): Vec3 {
  return new Vec3(a.x - b.x, a.y - b.y, a.z - b.z)
}

function scaleVec (a: Vec3, scalar: number): Vec3 {
  return new Vec3(a.x * scalar, a.y * scalar, a.z * scalar)
}

function normVec (a: Vec3): number {
  return Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z)
}

function lengthSqrVec (a: Vec3): number {
  return a.x * a.x + a.y * a.y + a.z * a.z
}

/** Minecraft Vec3#normalize: length < 1e-4 becomes ZERO. */
function normalizeVec (a: Vec3): Vec3 {
  const length = normVec(a)
  return length < 1.0e-4
    ? new Vec3(0, 0, 0)
    : new Vec3(a.x / length, a.y / length, a.z / length)
}

function chunkPosOf (pos: BetterBlockPos): { x: number; z: number } {
  return { x: pos.x >> 4, z: pos.z >> 4 }
}

function isPathCalculationException (error: unknown): boolean {
  if (error instanceof PathCalculationException) {
    return true
  }
  if (error instanceof Error && error.cause instanceof PathCalculationException) {
    return true
  }
  return false
}

interface FireworksData {
  readonly flightDuration: number
  readonly explosions: readonly unknown[]
}

function numberOf (value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value
  }
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value)
  }
  return null
}

function readFireworksFromNbt (nbt: unknown): FireworksData | null {
  if (nbt === null || typeof nbt !== 'object') {
    return null
  }
  const root = (nbt as Record<string, unknown>).value ?? nbt
  if (root === null || typeof root !== 'object') {
    return null
  }
  const fwNode = (root as Record<string, unknown>).Fireworks
  if (fwNode === undefined || fwNode === null) {
    return null
  }
  const fw = typeof fwNode === 'object' && (fwNode as Record<string, unknown>).value !== undefined
    ? (fwNode as Record<string, unknown>).value as Record<string, unknown>
    : fwNode as Record<string, unknown>
  const flightNode = fw.Flight
  const flightRaw = typeof flightNode === 'object' && flightNode !== null
    ? (flightNode as Record<string, unknown>).value
    : flightNode
  const flightDuration = numberOf(flightRaw) ?? 0
  const expNode = fw.Explosions
  let explosionsRaw: unknown = expNode
  if (typeof expNode === 'object' && expNode !== null && !Array.isArray(expNode)) {
    explosionsRaw = (expNode as Record<string, unknown>).value
  }
  const explosions = Array.isArray(explosionsRaw) ? explosionsRaw : []
  return { flightDuration, explosions }
}

function readFireworksComponent (component: unknown): FireworksData | null {
  if (component === null || typeof component !== 'object') {
    return null
  }
  const obj = component as Record<string, unknown>
  if (typeof obj.flightDuration === 'number') {
    return {
      flightDuration: obj.flightDuration,
      explosions: Array.isArray(obj.explosions) ? obj.explosions : []
    }
  }
  // Some NBT-backed component representations nest .value compounds.
  const flightNode = obj.Flight ?? obj.flight_duration
  if (flightNode !== undefined) {
    const flightRaw = typeof flightNode === 'object' && flightNode !== null
      ? (flightNode as Record<string, unknown>).value
      : flightNode
    const flightDuration = numberOf(flightRaw)
    if (flightDuration !== null) {
      const expNode = obj.Explosions ?? obj.explosions
      let expRaw: unknown = expNode
      if (typeof expNode === 'object' && expNode !== null && !Array.isArray(expNode)) {
        expRaw = (expNode as Record<string, unknown>).value
      }
      return {
        flightDuration,
        explosions: Array.isArray(expRaw) ? expRaw : []
      }
    }
  }
  return null
}

function fireworkDataFor (item: ItemLike): FireworksData | null {
  if (typeof item.getComponent === 'function') {
    const component = item.getComponent('fireworks')
    if (component !== undefined && component !== null) {
      const parsed = readFireworksComponent(component)
      if (parsed !== null) {
        return parsed
      }
    }
    if (item.name === 'firework_rocket' && (component === undefined || component === null)) {
      // 1.21.4 FireworkRocketItem's default component: flight duration 1, no explosions.
      return { flightDuration: 1, explosions: [] }
    }
  } else if (item.nbt !== undefined && item.nbt !== null) {
    const parsed = readFireworksFromNbt(item.nbt)
    if (parsed !== null) {
      return parsed
    }
  } else if (item.name === 'firework_rocket') {
    return { flightDuration: 1, explosions: [] }
  }
  return null
}

function isPlayerPositionPacket (packet: unknown): boolean {
  if (packet === null || typeof packet !== 'object') {
    return false
  }
  const p = packet as Record<string, unknown>
  if (p.name === 'position' || p.packetName === 'position' || p.type === 'position') {
    return true
  }
  if (p.constructor !== undefined && (p.constructor as { name?: string }).name === 'ClientboundPlayerPositionPacket') {
    return true
  }
  // Raw mineflayer 'position' packet fields.
  return typeof p.teleportId === 'number' && typeof p.x === 'number' && typeof p.y === 'number' &&
    typeof p.z === 'number' && typeof p.yaw === 'number' && typeof p.pitch === 'number'
}

export class PathManager {
  path: NetherPath = NetherPath.emptyPath()
  completePath = true
  recalculating = false
  maxPlayerNear = 0
  ticksNearUnchanged = 0
  playerNear = 0
  private readonly behavior: ElytraBehavior

  constructor (behavior: ElytraBehavior) {
    this.behavior = behavior
    this.clear()
  }

  private get ctx (): IPlayerContext {
    return this.behavior.ctx
  }

  tick (): void {
    // Recalculate closest path node
    this.updatePlayerNear()
    const prevMaxNear = this.maxPlayerNear
    this.maxPlayerNear = Math.max(this.maxPlayerNear, this.playerNear)

    if (this.maxPlayerNear === prevMaxNear && this.ctx.player().isFallFlying()) {
      this.ticksNearUnchanged++
    } else {
      this.ticksNearUnchanged = 0
    }

    this.behavior.npfContext.acquireReadLock()
    try {
      // Obstacles are more important than an incomplete path, handle those first.
      this.pathfindAroundObstacles()
    } finally {
      this.behavior.npfContext.releaseReadLock()
    }
    this.attemptNextSegment()
  }

  pathToDestination (): Promise<void>
  pathToDestination (from: BlockPos): Promise<void>
  pathToDestination (from?: BlockPos): Promise<void> {
    const src = from ?? this.ctx.playerFeet()
    const start = performance.now()
    const p = this.path0(src, this.behavior.destinationFixed(), segment => segment)
      .then(() => {
        const path = this.path
        const last = path.getLast()
        const distance = path.isEmpty() || last === null ? 0 : path.get(0).distanceTo(last)
        const seconds = (performance.now() - start) / 1000
        if (this.completePath) {
          this.behavior.logVerbose(`Computed path (${distance.toFixed(1)} blocks in ${seconds.toFixed(4)} seconds)`)
        } else {
          this.behavior.logVerbose(`Computed segment (Next ${distance.toFixed(1)} blocks in ${seconds.toFixed(4)} seconds)`)
        }
      }, (error: unknown) => {
        if (isPathCalculationException(error)) {
          this.behavior.logDirect('Failed to compute path to destination')
        } else {
          this.behavior.logUnhandledException(error)
        }
        throw error
      })
      .finally(() => {
        this.recalculating = false
      })
    p.catch(() => {
      // Explicitly handled above; callers that need the failure (ElytraProcess auto-jump) attach their own handler.
    })
    return p
  }

  pathRecalcSegment (upToIncl: number | null): Promise<void> {
    if (this.recalculating) {
      throw new Error('already recalculating')
    }

    this.recalculating = true
    const after = upToIncl !== null ? this.path.subList(upToIncl + 1, this.path.size()).toArray() : []
    const complete = this.completePath

    const p = this.path0(
      this.ctx.playerFeet(),
      upToIncl !== null ? this.behavior.fixDestination(this.path.get(upToIncl)) : this.behavior.destinationFixed(),
      segment => segment.append(after, complete || (segment.isFinished() && upToIncl === null))
    ).catch((error: unknown) => {
      if (isPathCalculationException(error)) {
        this.behavior.logDirect('Failed to recompute segment')
      } else {
        this.behavior.logUnhandledException(error)
      }
      throw error
    }).finally(() => {
      this.recalculating = false
    })
    p.catch(() => {
      // Logged above; internal callers attach success handlers only.
    })
    return p
  }

  pathNextSegment (afterIncl: number): void {
    if (this.recalculating) {
      return
    }

    this.recalculating = true
    const before = this.path.subList(0, afterIncl + 1).toArray()
    const start = performance.now()
    const pathStart = this.path.get(afterIncl)

    const p = this.path0(pathStart, this.behavior.destinationFixed(), segment => segment.prepend(before))
      .then(() => {
        const recompute = this.path.size() - before.length - 1
        const distance = recompute > 0 ? this.path.get(0).distanceTo(this.path.get(recompute)) : 0
        const seconds = (performance.now() - start) / 1000
        if (this.completePath) {
          this.behavior.logVerbose(`Computed path (${distance.toFixed(1)} blocks in ${seconds.toFixed(4)} seconds)`)
        } else {
          this.behavior.logVerbose(`Computed segment (Next ${distance.toFixed(1)} blocks in ${seconds.toFixed(4)} seconds)`)
        }
      }, (error: unknown) => {
        if (isPathCalculationException(error)) {
          this.behavior.logDirect('Failed to compute next segment')
          if (this.ctx.player().position().distanceSquared(pathStart.getCenter()) < 16 * 16) {
            this.behavior.logVerbose('Player is near the segment start, therefore repeating this calculation is pointless. Marking as complete')
            this.completePath = true
          }
        } else {
          this.behavior.logUnhandledException(error)
        }
      })
      .finally(() => {
        this.recalculating = false
      })
    p.catch(() => {
      // Both outcomes are logged above; upstream ignores the future as well.
    })
  }

  clear (): void {
    this.path = NetherPath.emptyPath()
    this.completePath = true
    this.recalculating = false
    this.playerNear = 0
    this.ticksNearUnchanged = 0
    this.maxPlayerNear = 0
  }

  setPath (segment: UnpackedSegment): void {
    const path = segment.collect()
    if (this.behavior.appendDestination) {
      const dest = this.behavior.destinationFixed()
      const last = path.length > 0 ? path[path.length - 1]! : null
      if (last !== null && this.behavior.clearView(new Vec3(dest.x, dest.y, dest.z), new Vec3(last.x, last.y, last.z), false)) {
        path.push(new BetterBlockPos(dest))
      } else {
        this.behavior.logDirect('unable to land at ' + String(dest))
        this.behavior.process.landingSpotIsBad(new BetterBlockPos(dest))
      }
    }
    this.path = new NetherPath(path)
    this.completePath = segment.isFinished()
    this.playerNear = 0
    this.ticksNearUnchanged = 0
    this.maxPlayerNear = 0
  }

  getPath (): NetherPath {
    return this.path
  }

  getNear (): number {
    return this.playerNear
  }

  private path0 (
    src: BlockPos,
    dst: BlockPos,
    operator: (segment: UnpackedSegment) => UnpackedSegment
  ): Promise<void> {
    return this.behavior.pathFinder.pathFindAsync(src, dst)
      .then(segment => operator(segment))
      .then(segment => {
        this.setPath(segment)
      })
  }

  // required read lock to be held
  private pathfindAroundObstacles (): void {
    if (this.recalculating) {
      return
    }

    let rangeStartIncl = this.playerNear
    let rangeEndExcl = this.playerNear
    while (rangeEndExcl < this.path.size() && this.behavior.npfContext.hasChunk(chunkPosOf(this.path.get(rangeEndExcl)))) {
      rangeEndExcl++
    }
    // rangeEndExcl now represents an index either not in the path, or just outside render distance
    if (rangeStartIncl >= rangeEndExcl) {
      // not loaded yet?
      return
    }
    const rangeStart = this.path.get(rangeStartIncl)
    if (!this.behavior.passable(this.behavior.npfContext.getBoi(), rangeStart.x, rangeStart.y, rangeStart.z, false)) {
      // we're in a wall
      return // previous iterations of this function SHOULD have fixed this by now :rage_cat:
    }

    if (this.behavior.process.state !== State.LANDING && this.ticksNearUnchanged > 100) {
      const p = this.pathRecalcSegment(rangeEndExcl - 1)
      p.then(() => {
        this.behavior.logVerbose('Recalculating segment, no progress in last 100 ticks')
      }, () => {})
      this.ticksNearUnchanged = 0
      return
    }

    let canSeeAny = false
    for (let i = rangeStartIncl; i < rangeEndExcl - 1; i++) {
      // once we can see one node there's no point casting two more rays to every node after it, and those rays
      // get longer the further along the path we go. the range runs as far as the npf has chunks, which
      // includes regions it read off disk, so this could be thousands of rays a tick
      if (!canSeeAny && (this.behavior.clearView(this.ctx.playerFeetAsVec(), this.path.getVec(i), false) ||
        this.behavior.clearView(this.ctx.playerHead(), this.path.getVec(i), false))) {
        canSeeAny = true
      }
      if (!this.behavior.clearView(this.path.getVec(i), this.path.getVec(i + 1), false)) {
        // obstacle. where do we return to pathing?
        // if the end of render distance is closer to goal, then that's fine, otherwise we'd be "digging our hole deeper" and making an already bad backtrack worse
        let rejoinMainPathAt: number | null
        const dest = this.behavior.destinationFixed()
        if (this.path.get(rangeEndExcl - 1).distanceSq(dest) < this.ctx.playerFeet().distanceSq(dest)) {
          rejoinMainPathAt = rangeEndExcl - 1 // rejoin after current render distance
        } else {
          rejoinMainPathAt = null // large backtrack detected. ignore render distance, rejoin later on
        }

        const blockage = this.path.get(i)
        const distance = this.ctx.playerFeet().distanceTo(this.path.get(rejoinMainPathAt ?? this.path.size() - 1))

        const start = performance.now()
        const p = this.pathRecalcSegment(rejoinMainPathAt)
        p.then(() => {
          const censor = (coord: number): string =>
            this.behavior.baritone.settings().censorCoordinates.value ? '<censored>' : String(coord)
          const seconds = (performance.now() - start) / 1000
          this.behavior.logVerbose(
            `Recalculated segment around path blockage near ${censor(blockage.x)} ${censor(blockage.y)} ${censor(blockage.z)} ` +
            `(next ${distance.toFixed(1)} blocks in ${seconds.toFixed(4)} seconds)`
          )
        }, () => {})
        return
      }
    }
    if (!canSeeAny && rangeStartIncl < rangeEndExcl - 2 && this.behavior.process.state !== State.GET_TO_JUMP) {
      const p = this.pathRecalcSegment(rangeEndExcl - 1)
      p.then(() => {
        this.behavior.logVerbose('Recalculated segment since no path points were visible')
      }, () => {})
    }
  }

  private attemptNextSegment (): void {
    if (this.recalculating) {
      return
    }

    if (this.path.isEmpty()) {
      return
    }
    const last = this.path.size() - 1
    const lastPos = this.path.get(this.path.size() - 1)
    // `ctx.world().isLoaded` cannot be used here as it returns false if the y-value is beyond the build limits.
    if (!this.completePath && this.ctx.world().hasChunk(lastPos.x >> 4, lastPos.z >> 4)) {
      this.pathNextSegment(last)
    }
  }

  updatePlayerNear (): void {
    if (this.path.isEmpty()) {
      return
    }

    let index = this.playerNear
    const pos = this.ctx.playerFeet()
    for (let i = index; i >= Math.max(index - 1000, 0); i -= 10) {
      if (this.path.get(i).distanceSq(pos) < this.path.get(index).distanceSq(pos)) {
        index = i // intentional: this changes the bound of the loop
      }
    }
    for (let i = index; i < Math.min(index + 1000, this.path.size()); i += 10) {
      if (this.path.get(i).distanceSq(pos) < this.path.get(index).distanceSq(pos)) {
        index = i // intentional: this changes the bound of the loop
      }
    }
    for (let i = index; i >= Math.max(index - 50, 0); i--) {
      if (this.path.get(i).distanceSq(pos) < this.path.get(index).distanceSq(pos)) {
        index = i // intentional: this changes the bound of the loop
      }
    }
    for (let i = index; i < Math.min(index + 50, this.path.size()); i++) {
      if (this.path.get(i).distanceSq(pos) < this.path.get(index).distanceSq(pos)) {
        index = i // intentional: this changes the bound of the loop
      }
    }
    this.playerNear = index
  }

  isComplete (): boolean {
    return this.completePath
  }
}

class FireworkBoost {
  readonly fireworkTicksExisted: number | null
  readonly minimumBoostTicks: number
  readonly maximumBoostTicks: number

  constructor (fireworkTicksExisted: number | null, minimumBoostTicks: number) {
    this.fireworkTicksExisted = fireworkTicksExisted
    // this.lifetime = 10 * i + this.rand.nextInt(6) + this.rand.nextInt(7);
    this.minimumBoostTicks = minimumBoostTicks
    this.maximumBoostTicks = minimumBoostTicks + 11
  }

  isBoosted (): boolean {
    return this.fireworkTicksExisted !== null
  }

  /** @return The guaranteed number of remaining ticks with boost */
  getGuaranteedBoostTicks (): number {
    return this.isBoosted() ? Math.max(0, this.minimumBoostTicks - this.fireworkTicksExisted!) : 0
  }

  /** @return The maximum number of remaining ticks with boost */
  getMaximumBoostTicks (): number {
    return this.isBoosted() ? Math.max(0, this.maximumBoostTicks - this.fireworkTicksExisted!) : 0
  }

  equals (other: FireworkBoost): boolean {
    if (this === other) {
      return true
    }
    if (!this.isBoosted() && !other.isBoosted()) {
      return true
    }
    return this.fireworkTicksExisted === other.fireworkTicksExisted &&
      this.minimumBoostTicks === other.minimumBoostTicks &&
      this.maximumBoostTicks === other.maximumBoostTicks
  }
}

class SolverContext {
  readonly path: NetherPath
  readonly playerNear: number
  readonly start: Vec3
  readonly motion: Vec3
  readonly boundingBox: AABB
  readonly ignoreLava: boolean
  readonly boost: FireworkBoost
  readonly aimProcessor: ITickableAimProcessor
  readonly boi: ReturnType<NetherPathfinderContext['getBoi']>

  constructor (behavior: ElytraBehavior) {
    this.path = behavior.pathManager.getPath()
    this.playerNear = behavior.pathManager.getNear()

    this.start = behavior.ctx.playerFeetAsVec()
    this.motion = behavior.ctx.playerMotion()
    this.boundingBox = behavior.ctx.player().getBoundingBox()
    this.ignoreLava = behavior.ctx.player().isInLava()

    const fireworkTicksExisted = behavior.getAttachedFirework()?.tickCount ?? null
    this.boost = new FireworkBoost(fireworkTicksExisted, behavior.minimumBoostTicks)

    this.aimProcessor = behavior.baritone.getLookBehavior().getAimProcessor().fork()
    this.boi = behavior.npfContext.getBoi()
  }
}

class PitchResult {
  constructor (
    readonly pitch: number,
    readonly dot: number,
    readonly steps: Vec3[]
  ) {}
}

class Solution {
  constructor (
    readonly context: SolverContext,
    readonly rotation: Rotation,
    readonly goingTo: Vec3 | null,
    readonly solvedPitch: boolean,
    readonly forceUseFirework: boolean
  ) {}
}

export class ElytraBehavior {
  readonly baritone: IBaritone
  readonly ctx: IPlayerContext
  readonly clearLines: Pair<Vec3, Vec3>[] = []
  readonly blockedLines: Pair<Vec3, Vec3>[] = []
  simulationLine: Vec3[] | null = null
  aimPos: BlockPos | null = null
  visiblePath: BetterBlockPos[] | null = null

  // :sunglasses:
  public npfContext: NetherPathfinderContext
  public pathFinder: IElytraPathFinder

  readonly pathManager: PathManager
  readonly process: ElytraProcess

  remainingFireworkTicks = 0
  remainingSetBackTicks = 0
  landingMode = false
  minimumBoostTicks = 0

  bsi: BlockStateInterface | null = null
  readonly destination: BetterBlockPos
  readonly appendDestination: boolean

  timeLastCacheCull = 0

  // auto swap
  invTickCountdown = 0
  readonly invTransactionQueue: Array<() => void> = []

  private fireworkTickAges = new Map<string, number>()

  constructor (
    baritone: IBaritone,
    process: ElytraProcess,
    npf: NetherPathfinderContext,
    destination: BlockPos,
    appendDestination: boolean
  ) {
    this.baritone = baritone
    this.ctx = baritone.getPlayerContext()
    this.pathManager = new PathManager(this)
    this.process = process
    this.destination = new BetterBlockPos(destination)
    this.appendDestination = appendDestination
    this.npfContext = npf

    const dimension = getDimensionInfo(this.ctx).name
    const settings = baritone.settings()
    if (dimension === 'nether') {
      this.pathFinder = settings.elytraAllowAboveRoof.value && settings.elytraAllowAboveBuildLimit.value
        ? new BuildLimitPathFinder(this.ctx, this.npfContext)
        : this.npfContext
    } else {
      this.pathFinder = settings.elytraAllowAboveBuildLimit.value
        ? new BuildLimitPathFinder(this.ctx, this.npfContext)
        : this.npfContext
    }
  }

  onChunkEvent (event: ChunkEvent): void {
    if (event.isPostPopulate() && this.npfContext !== null) {
      const chunk = getChunkSnapshot(this.ctx.world(), event.getX(), event.getZ())
      if (chunk !== null) {
        this.npfContext.queueForPacking(chunk)
      }
    }
  }

  onBlockChange (event: BlockChangeEvent): void {
    this.npfContext.queueBlockUpdate(event)
  }

  onReceivePacket (event: PacketEvent): void {
    if (isPlayerPositionPacket(event.getPacket())) {
      this.remainingSetBackTicks = this.baritone.settings().elytraFireworkSetbackUseDelay.value
    }
  }

  pathTo (): void {
    if (!this.baritone.settings().elytraAutoJump.value || this.ctx.player().isFallFlying()) {
      this.pathManager.pathToDestination()
    }
  }

  destroy (): void {
    // No background solver exists in this port (solveAngles runs synchronously in tick());
    // kept for the upstream lifecycle call sites in ElytraProcess.
  }

  onTick (): void {
    this.npfContext.acquireReadLock()
    try {
      this.onTick0()
    } finally {
      this.npfContext.releaseReadLock()
    }
    const now = Date.now()
    if ((now - this.timeLastCacheCull) / 1000 > this.baritone.settings().elytraTimeBetweenCacheCullSecs.value) {
      const blockPos = this.ctx.player().blockPosition()
      this.npfContext.queueCacheCulling(blockPos.x >> 4, blockPos.z >> 4, this.baritone.settings().elytraCacheCullDistance.value)
      this.timeLastCacheCull = now
    }
  }

  private onTick0 (): void {
    this.updateFireworkAges()
    this.tickInventoryTransactions()

    // Certified mojang employee incident
    if (this.remainingFireworkTicks > 0) {
      this.remainingFireworkTicks--
    }
    if (this.remainingSetBackTicks > 0) {
      this.remainingSetBackTicks--
    }
    if (this.getAttachedFirework() === null) {
      this.minimumBoostTicks = 0
    }

    // Reset rendered elements
    this.clearLines.length = 0
    this.blockedLines.length = 0
    this.visiblePath = null
    this.simulationLine = null
    this.aimPos = null

    const path = this.pathManager.getPath()
    if (path.isEmpty()) {
      return
    } else if (this.destination === null) { // null check why????
      this.pathManager.clear()
      return
    }

    // ctx AND context???? :DDD
    this.bsi = new BlockStateInterface(this.ctx.world(), this.ctx.worldData(), {
      useTheRealWorld: !this.baritone.settings().pathThroughCachedOnly.value,
      worldBorder: this.ctx.world().getWorldBorder?.()
    })

    this.pathManager.tick()

    const playerNear = this.pathManager.getNear()
    this.visiblePath = path.subList(
      Math.max(playerNear - 30, 0),
      Math.min(playerNear + 100, path.size())
    ).toArray()
  }

  /**
   * Called by ElytraProcess#onTick when the process is in control and the player is flying
   */
  tick (): void {
    if (this.pathManager.getPath().isEmpty()) {
      return
    }
    this.trySwapElytra()

    if (this.ctx.player().horizontalCollision) {
      this.logVerbose('hbonk')
    }
    if (this.ctx.player().verticalCollision === true) {
      this.logVerbose('vbonk')
    }

    // Under mineflayer's post-physics physicsTick ordering, a SolverContext built at the end of
    // tick N never matches the state at tick N+1's tick() (positions and motion have already
    // changed), so the deferred solver would always be discarded after doing a full solve and
    // tick() would solve a second time synchronously. Solve exactly once per flying tick,
    // like upstream's synchronous fallback.
    const solverContext = new SolverContext(this)
    const solution = this.solveAngles(solverContext)

    const inLava = this.ctx.player().isInLava()
    if (inLava) {
      this.baritone.getInputOverrideHandler().setInputForceState(Input.JUMP, true)
    }

    if (solution === null) {
      this.logVerbose('no solution')
      return
    }

    this.baritone.getLookBehavior().updateTarget(solution.rotation, false)

    if (!solution.solvedPitch) {
      this.logVerbose('no pitch solution, probably gonna crash in a few ticks LOL!!!')
      return
    } else {
      const goingTo = solution.goingTo!
      this.aimPos = new BetterBlockPos(goingTo.x, goingTo.y, goingTo.z)
    }

    this.tickUseFireworks(
      solution.context.start,
      solution.goingTo!,
      solution.context.boost.isBoosted(),
      solution.forceUseFirework || inLava
    )
  }

  onPostTick (event: TickEvent): void {
    if (event.getType() === TickType.IN) {
      // The player's position likely updated at the end of the tick; updating the closest path
      // node now avoids a stale nearest node on the next tick. No deferred solver is scheduled:
      // tick() solves synchronously once per flying tick (see its comment on mineflayer's tick order).
      this.pathManager.updatePlayerNear()
    }
  }

  // calls passable which requires a read lock
  private solveAngles (context: SolverContext): Solution | null {
    const path = context.path
    const playerNear = this.landingMode ? path.size() - 1 : context.playerNear
    const start = context.start
    let solution: Solution | null = null

    for (let relaxation = 0; relaxation < 3; relaxation++) { // try for a strict solution first, then relax more and more (if we're in a corner or near some blocks, it will have to relax its constraints a bit)
      const heights = context.boost.isBoosted() ? [20, 10, 5, 0] : [0] // attempt to gain height, if we can, so as not to waste the boost
      const lookahead = relaxation === 0 ? 2 : 3 // ideally this would be expressed as a distance in blocks, rather than a number of voxel steps
      //int minStep = Math.max(0, playerNear - relaxation);
      const minStep = playerNear

      for (let i = Math.min(playerNear + 20, path.size() - 1); i >= minStep; i--) {
        const candidates: Pair<Vec3, number>[] = []
        for (const dy of heights) {
          if (relaxation === 0 || i === minStep) {
            // no interp
            candidates.push(new Pair(path.getVec(i), dy))
          } else if (relaxation === 1) {
            const interps = [1.0, 0.75, 0.5, 0.25]
            for (const interp of interps) {
              const dest = interp === 1.0
                ? path.getVec(i)
                : addVec(scaleVec(path.getVec(i), interp), scaleVec(path.getVec(i - 1), 1.0 - interp))
              candidates.push(new Pair(dest, dy))
            }
          } else {
            // Create a point along the segment every block
            const delta = subVec(path.getVec(i), path.getVec(i - 1))
            const steps = BaritoneMath.fastFloor(normVec(delta))
            const step = normalizeVec(delta)
            let stepped = path.getVec(i)
            for (let interp = 0; interp < steps; interp++) {
              candidates.push(new Pair(stepped, dy))
              stepped = subVec(stepped, step)
            }
          }
        }

        for (const candidate of candidates) {
          const augment = candidate.second()
          let dest = new Vec3(candidate.first().x, candidate.first().y + augment, candidate.first().z)
          if (this.landingMode) {
            dest = new Vec3(dest.x + 0.5, dest.y + 0.5, dest.z + 0.5)
          }

          if (augment !== 0) {
            if (i + lookahead >= path.size()) {
              continue
            }
            if (start.distanceTo(dest) < 40) {
              if (!this.clearView(dest, new Vec3(path.getVec(i + lookahead).x, path.getVec(i + lookahead).y + augment, path.getVec(i + lookahead).z), false) ||
                !this.clearView(dest, path.getVec(i + lookahead), false)) {
                // aka: don't go upwards if doing so would prevent us from being able to see the next position **OR** the modified next position
                continue
              }
            } else {
              // but if it's far away, allow gaining altitude if we could lose it again by the time we get there
              if (!this.clearView(dest, path.getVec(i), false)) {
                continue
              }
            }
          }

          const minAvoidance = this.baritone.settings().elytraMinimumAvoidance.value
          const growth: number | null = relaxation === 2
            ? null
            : relaxation === 0 ? 2 * minAvoidance : minAvoidance

          if (this.isHitboxClear(context, dest, growth)) {
            // Yaw is trivial, just calculate the rotation required to face the destination
            const yaw = RotationUtils.calcRotationFromVec3d(start, dest, this.ctx.playerRotations()).getYaw()

            const pitch = this.solvePitch(context, dest, relaxation)
            if (pitch === null) {
              solution = new Solution(context, new Rotation(yaw, this.ctx.playerRotations().getPitch()), null, false, false)
              continue
            }

            // A solution was found with yaw AND pitch, so just immediately return it.
            return new Solution(context, new Rotation(yaw, pitch.pitch), dest, true, pitch.forceUseFirework)
          }
        }
      }
    }
    return solution
  }

  private tickUseFireworks (
    start: Vec3,
    goingTo: Vec3,
    isBoosted: boolean,
    forceUseFirework: boolean
  ): void {
    if (this.remainingSetBackTicks > 0) {
      this.logDebug('waiting for elytraFireworkSetbackUseDelay: ' + this.remainingSetBackTicks)
      return
    }
    if (this.landingMode) {
      return
    }
    const settings = this.baritone.settings()
    const player = this.ctx.player()
    const useOnDescend = !settings.elytraConserveFireworks.value || player.position().y < goingTo.y + 5
    const motion = player.getDeltaMovement()
    const currentSpeed = lengthSqrVec(new Vec3(
      motion.x,
      // ignore y component if we are BOTH below where we want to be AND descending
      player.position().y < goingTo.y ? Math.max(0, motion.y) : motion.y,
      motion.z
    ))

    const elytraFireworkSpeed = settings.elytraFireworkSpeed.value
    if (this.remainingFireworkTicks <= 0 && (forceUseFirework || (!isBoosted
      && useOnDescend
      && (player.position().y < goingTo.y - 5 || start.distanceTo(new Vec3(goingTo.x + 0.5, player.position().y, goingTo.z + 0.5)) > 5) // UGH!!!!!!!
      && currentSpeed < elytraFireworkSpeed * elytraFireworkSpeed))
    ) {
      // Prioritize boosting fireworks over regular ones
      // TODO: Take the minimum boost time into account?
      const inventoryBehavior = this.baritone.getInventoryBehavior?.()
      if (inventoryBehavior === undefined) {
        throw new Error('ElytraBehavior requires baritone.getInventoryBehavior()')
      }
      if (!inventoryBehavior.throwaway(true, ElytraBehavior.isBoostingFireworks) &&
        !inventoryBehavior.throwaway(true, ElytraBehavior.isFireworks)) {
        this.logDirect('no fireworks')
        return
      }
      this.logVerbose('attempting to use firework' + (forceUseFirework ? ' (forced)' : ''))
      this.ctx.playerController().processRightClick(player, this.ctx.world(), 'main_hand')
      this.minimumBoostTicks = 10 * (1 + (ElytraBehavior.getFireworkBoost(player.getItemInHand()) ?? 0))
      this.remainingFireworkTicks = 10
    }
  }

  static isFireworks (itemStack: ItemLike): boolean {
    if (itemStack.name !== 'firework_rocket') {
      return false
    }
    const data = fireworkDataFor(itemStack)
    return data !== null && data.explosions.length === 0
  }

  static isBoostingFireworks (itemStack: ItemLike): boolean {
    return ElytraBehavior.getFireworkBoost(itemStack) !== null
  }

  static getFireworkBoost (itemStack: ItemLike): number | null {
    const data = fireworkDataFor(itemStack)
    if (data !== null && data.explosions.length === 0) {
      return data.flightDuration
    }
    return null
  }

  private entityKey (entity: EntityLike): string {
    const id = entity.getId?.()
    if (typeof id === 'number') {
      return `id:${id}`
    }
    const pos = entity.position
    return `pos:${pos.x},${pos.y},${pos.z}`
  }

  private playerEntityId (): number | null {
    const player = this.ctx.player() as PlayerLike & { id?: number }
    if (typeof player.getId === 'function') {
      const id = player.getId()
      if (typeof id === 'number' && id >= 0) {
        return id
      }
    }
    if (typeof player.id === 'number') {
      return player.id
    }
    return null
  }

  private updateFireworkAges (): void {
    const ages = new Map<string, number>()
    for (const entity of this.ctx.entitiesStream()) {
      if (entity.getName() !== 'firework_rocket') {
        continue
      }
      const key = this.entityKey(entity)
      const direct = entity.getTickCount?.()
      if (typeof direct === 'number') {
        ages.set(key, direct)
      } else {
        const previous = this.fireworkTickAges.get(key)
        ages.set(key, previous === undefined ? 0 : previous + 1)
      }
    }
    this.fireworkTickAges = ages
  }

  getAttachedFirework (): { tickCount: number } | null {
    const playerId = this.playerEntityId()
    if (playerId === null) {
      return null
    }
    for (const entity of this.ctx.entitiesStream()) {
      if (entity.getName() !== 'firework_rocket') {
        continue
      }
      let attached = entity.getAttachedToTargetId?.()
      if (attached === undefined) {
        const raw = (entity as unknown as { attachedToTargetId?: unknown }).attachedToTargetId
        attached = typeof raw === 'number' ? raw : null
      }
      if (attached === null || attached === undefined || attached !== playerId) {
        continue
      }
      const direct = entity.getTickCount?.()
      const tickCount = typeof direct === 'number'
        ? direct
        : (this.fireworkTickAges.get(this.entityKey(entity)) ?? 0)
      return { tickCount }
    }
    return null
  }

  private isHitboxClear (context: SolverContext, dest: Vec3, growAmount: number | null): boolean {
    const start = context.start
    const ignoreLava = context.ignoreLava

    if (!this.clearView(start, dest, ignoreLava)) {
      return false
    }
    if (growAmount === null) {
      return true
    }

    const bb = context.boundingBox.inflate(growAmount)

    const ox = dest.x - start.x
    const oy = dest.y - start.y
    const oz = dest.z - start.z

    const src = [
      bb.minX, bb.minY, bb.minZ,
      bb.minX, bb.minY, bb.maxZ,
      bb.minX, bb.maxY, bb.minZ,
      bb.minX, bb.maxY, bb.maxZ,
      bb.maxX, bb.minY, bb.minZ,
      bb.maxX, bb.minY, bb.maxZ,
      bb.maxX, bb.maxY, bb.minZ,
      bb.maxX, bb.maxY, bb.maxZ
    ]
    const dst = [
      bb.minX + ox, bb.minY + oy, bb.minZ + oz,
      bb.minX + ox, bb.minY + oy, bb.maxZ + oz,
      bb.minX + ox, bb.maxY + oy, bb.minZ + oz,
      bb.minX + ox, bb.maxY + oy, bb.maxZ + oz,
      bb.maxX + ox, bb.minY + oy, bb.minZ + oz,
      bb.maxX + ox, bb.minY + oy, bb.maxZ + oz,
      bb.maxX + ox, bb.maxY + oy, bb.minZ + oz,
      bb.maxX + ox, bb.maxY + oy, bb.maxZ + oz
    ]

    // Use non-batching method without early failure
    if (this.baritone.settings().elytraRenderHitboxRaytraces.value) {
      let clear = true
      for (let i = 0; i < 8; i++) {
        const s = new Vec3(src[i * 3]!, src[i * 3 + 1]!, src[i * 3 + 2]!)
        const d = new Vec3(dst[i * 3]!, dst[i * 3 + 1]!, dst[i * 3 + 2]!)
        // Don't forward ignoreLava since the batch call doesn't care about it
        if (!this.clearView(s, d, false)) {
          clear = false
        }
      }
      return clear
    }

    return this.raytrace(8, src, dst, NetherPathfinderContext.Visibility.ALL)
  }

  clearView (start: Vec3, dest: Vec3, ignoreLava: boolean): boolean {
    let clear: boolean
    if (!ignoreLava) {
      // if start == dest then the cpp raytracer dies
      clear = (start.x === dest.x && start.y === dest.y && start.z === dest.z) || this.raytrace(start, dest)
    } else {
      clear = this.ctx.world().clip(start, dest, { block: 'collider', fluid: 'none' }).getType() === HitResultType.MISS
    }

    if (this.baritone.settings().elytraRenderRaytraces.value) {
      const list = clear ? this.clearLines : this.blockedLines
      list.push(new Pair(start, dest))
    }
    return clear
  }

  private pitchesToSolveFor (goodPitch: number, desperate: boolean): number[] {
    const range = this.baritone.settings().elytraPitchRange.value
    const minPitch = desperate ? -90 : Math.max(goodPitch - range, -89)
    const maxPitch = desperate ? 90 : Math.min(goodPitch + range, 89)

    const pitchValues: number[] = []
    for (let pitch = goodPitch; pitch <= maxPitch; pitch++) {
      pitchValues.push(pitch)
    }
    for (let pitch = goodPitch - 1; pitch >= minPitch; pitch--) {
      pitchValues.push(pitch)
    }
    return pitchValues
  }

  private solvePitch (
    context: SolverContext,
    goal: Vec3,
    relaxation: number
  ): { pitch: number; forceUseFirework: boolean } | null {
    const desperate = relaxation === 2
    const goodPitch = RotationUtils.calcRotationFromVec3d(context.start, goal, this.ctx.playerRotations()).getPitch()
    const pitches = this.pitchesToSolveFor(goodPitch, desperate)

    const tests: Array<[number, number, number]> = []

    if (context.boost.isBoosted()) {
      const guaranteed = context.boost.getGuaranteedBoostTicks()
      if (guaranteed === 0) {
        // uncertain when boost will run out
        const lookahead = Math.max(4, 10 - context.boost.getMaximumBoostTicks())
        tests.push([lookahead, 1, 0])
      } else if (guaranteed <= 5) {
        // boost will run out within 5 ticks
        tests.push([guaranteed + 5, guaranteed, 0])
      } else {
        // there's plenty of guaranteed boost
        tests.push([guaranteed + 1, guaranteed, 0])
      }
    }

    // Standard test, assume (not) boosted for entire duration
    const settings = this.baritone.settings()
    const ticks = desperate ? 3 : context.boost.isBoosted() ? Math.max(5, context.boost.getGuaranteedBoostTicks()) : settings.elytraSimulationTicks.value
    tests.push([ticks, context.boost.isBoosted() ? ticks : 0, 0])

    for (const [testTicks, testTicksBoosted, testTicksBoostDelay] of tests) {
      const result = this.solvePitchWithin(context, goal, relaxation, pitches, testTicks, testTicksBoosted, testTicksBoostDelay)
      if (result !== null) {
        return { pitch: result.pitch, forceUseFirework: false }
      }
    }

    // If we used a firework would we be able to get out of the current situation??? perhaps
    if (desperate) {
      const testsBoost: Array<[number, number, number]> = [
        [ticks, 10, 3],
        [ticks, 10, 2],
        [ticks, 10, 1]
      ]
      for (const [testTicks, testTicksBoosted, testTicksBoostDelay] of testsBoost) {
        const result = this.solvePitchWithin(context, goal, relaxation, pitches, testTicks, testTicksBoosted, testTicksBoostDelay)
        if (result !== null) {
          return { pitch: result.pitch, forceUseFirework: true }
        }
      }
    }

    return null
  }

  private solvePitchWithin (
    context: SolverContext,
    goal: Vec3,
    relaxation: number,
    pitches: readonly number[],
    ticks: number,
    ticksBoosted: number,
    ticksBoostDelay: number
  ): PitchResult | null {
    // we are at a certain velocity, but we have a target velocity
    // what pitch would get us closest to our target velocity?
    // yaw is easy so we only care about pitch

    const goalDelta = subVec(goal, context.start)
    const goalDirection = normalizeVec(goalDelta)

    // the server is the one that deals the damage, and it decides with a sweep of its own: once it has our position
    // it moves us along the same velocity again, a tick before it hears about our next turn. its velocity is never
    // quite ours either. so until we're desperate, check two ticks of each simulated motion instead of one, with
    // the padding that the straight line to the goal gets. a landing has to come down onto the ground, so not then
    const strict = relaxation < 2 && !this.landingMode
    const minAvoidance = this.baritone.settings().elytraMinimumAvoidance.value
    const padding = strict ? Math.max(0.01, relaxation === 0 ? 2 * minAvoidance : minAvoidance) : 0.01
    const sweepTicks = strict ? 2 : 1

    const bestResults: PitchResult[] = []

    for (const pitch of pitches) {
      const displacement = this.simulate(
        context,
        goalDelta,
        pitch,
        ticks,
        ticksBoosted,
        ticksBoostDelay,
        padding,
        sweepTicks
      )
      if (displacement === null) {
        continue
      }
      const last = displacement[displacement.length - 1]!
      let goodness = goalDirection.dot(normalizeVec(last))
      if (this.landingMode) {
        goodness = -normVec(subVec(goalDelta, last))
      }
      const bestSoFar = bestResults[0]
      if (bestSoFar === undefined || goodness > bestSoFar.dot) {
        bestResults.unshift(new PitchResult(pitch, goodness, displacement))
      }
    }

    outer:
    for (const result of bestResults) {
      if (relaxation < 2) {
        // Ensure that the goal is visible along the entire simulated path
        // Reverse order iteration since the last position is most likely to fail
        for (let i = result.steps.length - 1; i >= 1; i--) {
          if (!this.clearView(addVec(context.start, result.steps[i]!), goal, context.ignoreLava)) {
            continue outer
          }
        }
      } else {
        // Ensure that the goal is visible from the final position
        if (!this.clearView(addVec(context.start, result.steps[result.steps.length - 1]!), goal, context.ignoreLava)) {
          continue
        }
      }

      this.simulationLine = result.steps
      return result
    }
    return null
  }

  private simulate (
    context: SolverContext,
    goalDelta: Vec3,
    pitch: number,
    ticks: number,
    ticksBoosted: number,
    ticksBoostDelay: number,
    padding: number,
    sweepTicks: number
  ): Vec3[] | null {
    const aimProcessor = context.aimProcessor.fork()
    let delta = goalDelta
    let motion = context.motion
    let hitbox = context.boundingBox
    const displacement: Vec3[] = [ZERO_VEC]
    let remainingTicksBoosted = ticksBoosted

    for (let i = 0; i < ticks; i++) {
      // a landing ends at its goal. any other goal is a point on the way that we fly on past, and if nothing
      // further along the path is visible by then we circle it, so keep going and simulate that too
      if (this.landingMode && lengthSqrVec(delta) < 1) {
        break
      }
      const rotation = aimProcessor.nextRotation(
        RotationUtils.calcRotationFromVec3d(ZERO_VEC, delta, this.ctx.playerRotations()).withPitch(pitch)
      )
      const lookDirection = RotationUtils.calcLookDirectionFromRotation(rotation)

      motion = ElytraBehavior.step(motion, lookDirection, rotation.getPitch())
      delta = subVec(delta, motion)

      // Collision box while the player is in motion, with additional padding for safety
      // Use expandTowards for directional swept volume (fixes #5049)
      // expandTowards handles negative vectors correctly (unlike inflate)
      // and provides full swept volume coverage (unlike move)
      const inMotion = hitbox.expandTowards(motion.x * sweepTicks, motion.y * sweepTicks, motion.z * sweepTicks).inflate(padding)

      const xmin = BaritoneMath.fastFloor(inMotion.minX)
      const xmax = BaritoneMath.fastCeil(inMotion.maxX)
      const ymin = BaritoneMath.fastFloor(inMotion.minY)
      const ymax = BaritoneMath.fastCeil(inMotion.maxY)
      const zmin = BaritoneMath.fastFloor(inMotion.minZ)
      const zmax = BaritoneMath.fastCeil(inMotion.maxZ)
      for (let x = xmin; x < xmax; x++) {
        for (let y = ymin; y < ymax; y++) {
          for (let z = zmin; z < zmax; z++) {
            if (!this.passable(context.boi, x, y, z, context.ignoreLava)) {
              return null
            }
          }
        }
      }

      hitbox = hitbox.move(motion.x, motion.y, motion.z)
      displacement.push(addVec(displacement[displacement.length - 1]!, motion))

      if (i >= ticksBoostDelay && remainingTicksBoosted-- > 0) {
        // See EntityFireworkRocket
        motion = new Vec3(
          motion.x + lookDirection.x * 0.1 + (lookDirection.x * 1.5 - motion.x) * 0.5,
          motion.y + lookDirection.y * 0.1 + (lookDirection.y * 1.5 - motion.y) * 0.5,
          motion.z + lookDirection.z * 0.1 + (lookDirection.z * 1.5 - motion.z) * 0.5
        )
      }
    }

    return displacement
  }

  private static step (motion: Vec3, lookDirection: Vec3, pitch: number): Vec3 {
    let motionX = motion.x
    let motionY = motion.y
    let motionZ = motion.z

    const pitchRadians = pitch * RotationUtils.DEG_TO_RAD_F
    const pitchBase2 = Math.sqrt(lookDirection.x * lookDirection.x + lookDirection.z * lookDirection.z)
    const flatMotion = Math.sqrt(motionX * motionX + motionZ * motionZ)
    const thisIsAlwaysOne = normVec(lookDirection)
    let pitchBase3: number = Mth.cos(pitchRadians)
    pitchBase3 = Math.fround(pitchBase3 * pitchBase3 * Math.min(1, thisIsAlwaysOne / 0.4))
    motionY += -0.08 + pitchBase3 * 0.06
    if (motionY < 0 && pitchBase2 > 0) {
      const speedModifier = motionY * -0.1 * pitchBase3
      motionY += speedModifier
      motionX += lookDirection.x * speedModifier / pitchBase2
      motionZ += lookDirection.z * speedModifier / pitchBase2
    }
    if (pitchRadians < 0) { // if you are looking down (below level)
      const anotherSpeedModifier = flatMotion * (-Mth.sin(pitchRadians)) * 0.04
      motionY += anotherSpeedModifier * 3.2
      motionX -= lookDirection.x * anotherSpeedModifier / pitchBase2
      motionZ -= lookDirection.z * anotherSpeedModifier / pitchBase2
    }
    if (pitchBase2 > 0) { // this is always true unless you are looking literally straight up (let's just say the bot will never do that)
      motionX += (lookDirection.x / pitchBase2 * flatMotion - motionX) * 0.1
      motionZ += (lookDirection.z / pitchBase2 * flatMotion - motionZ) * 0.1
    }
    motionX *= Math.fround(0.99)
    motionY *= Math.fround(0.98)
    motionZ *= Math.fround(0.99)

    return new Vec3(motionX, motionY, motionZ)
  }

  // any call to this must be done with the lock held
  passable (boi: ReturnType<NetherPathfinderContext['getBoi']>, x: number, y: number, z: number, ignoreLava: boolean): boolean {
    if (ignoreLava) {
      const state = this.bsi!.get0(x, y, z)
      return state.isAir() || MovementHelper.isLava(state)
    } else {
      if (y >= this.ctx.world().getMaxY() || y < this.ctx.world().getMinY()) {
        return true
      }
      return !boi.get0(x, y, z)
    }
  }

  private tickInventoryTransactions (): void {
    if (this.invTickCountdown <= 0) {
      const r = this.invTransactionQueue.shift()
      if (r !== undefined) {
        r()
        this.invTickCountdown = this.baritone.settings().ticksBetweenInventoryMoves.value
      }
    }
    if (this.invTickCountdown > 0) this.invTickCountdown--
  }

  private queueWindowClick (windowId: number, slotId: number, button: number, type: 'PICKUP'): void {
    this.invTransactionQueue.push(() => {
      this.ctx.playerController().windowClick(windowId, slotId, button, type, this.ctx.player())
    })
  }

  private findGoodElytra (): number {
    const invy = this.ctx.player().getInventory().items
    for (let i = 0; i < invy.length; i++) {
      const slot = invy[i]!
      if (slot.name === 'elytra' && (slot.getMaxDamage?.() ?? 0) - (slot.getDamageValue?.() ?? 0) > this.baritone.settings().elytraMinimumDurability.value) {
        return i
      }
    }
    return -1
  }

  private trySwapElytra (): void {
    if (!this.baritone.settings().elytraAutoSwap.value || this.invTransactionQueue.length > 0) {
      return
    }

    const player = this.ctx.player()
    const chest = player.getItemBySlot?.('chest') ?? null
    if (chest === null || chest.name !== 'elytra' ||
      (chest.getMaxDamage?.() ?? 0) - (chest.getDamageValue?.() ?? 0) > this.baritone.settings().elytraMinimumDurability.value) {
      return
    }

    const goodElytraSlot = this.findGoodElytra()
    if (goodElytraSlot !== -1) {
      const CHEST_SLOT = 6
      const slotId = goodElytraSlot < 9 ? goodElytraSlot + 36 : goodElytraSlot
      this.queueWindowClick(player.inventoryMenu.containerId, slotId, 0, 'PICKUP')
      this.queueWindowClick(player.inventoryMenu.containerId, CHEST_SLOT, 0, 'PICKUP')
      this.queueWindowClick(player.inventoryMenu.containerId, slotId, 0, 'PICKUP')
    }
  }

  logVerbose (message: string): void {
    if (this.baritone.settings().elytraChatSpam.value) {
      this.logDebug(message)
    }
  }

  logDirect (message: string): void {
    this.baritone.logDirect(message)
  }

  logDebug (message: string): void {
    this.baritone.logDebug(message)
  }

  logUnhandledException (error: unknown): void {
    this.baritone.logDirect('An unhandled exception occurred. The error is in your game\'s log, please report this at https://github.com/cabaletta/baritone/issues')
    console.error(error)
  }

  // so we don't get stuck trying to pathfind through the roof
  fixDestination (dst: BetterBlockPos): BetterBlockPos {
    if (getDimensionInfo(this.ctx).name === 'nether') {
      if (this.ctx.player().getY() >= 128 && dst.y < 128) {
        return new BetterBlockPos(dst.x, 128, dst.z)
      } else if (this.ctx.player().getY() < 128 && dst.y >= 128) {
        return new BetterBlockPos(dst.x, 64, dst.z)
      }
    }
    return dst
  }

  destinationFixed (): BetterBlockPos {
    return this.fixDestination(this.destination)
  }

  raytrace (startX: number, startY: number, startZ: number, endX: number, endY: number, endZ: number): boolean
  raytrace (start: Vec3, end: Vec3): boolean
  raytrace (count: number, src: number[], dst: number[], visibility: number): boolean
  raytrace (...args: unknown[]): boolean {
    if (args.length === 6 && typeof args[0] === 'number') {
      return this.raytracePoint(
        args[0] as number, args[1] as number, args[2] as number,
        args[3] as number, args[4] as number, args[5] as number
      )
    }
    if (args.length === 2 && isVec3Like(args[0]) && isVec3Like(args[1])) {
      const start = args[0]
      const end = args[1]
      return this.raytracePoint(start.x, start.y, start.z, end.x, end.y, end.z)
    }
    const count = args[0] as number
    const src = args[1] as number[]
    const dst = args[2] as number[]
    const visibility = args[3] as number
    if (src.length !== count * 3 || src.length !== dst.length) {
      throw new Error('Expected source and dst to have length of ' + (count * 3))
    }
    const world = this.ctx.world()
    const maxHeight = this.npfContext.getMaxHeight() + world.getMinY()
    const minHeight = world.getMinY()

    let isOOB = false
    for (let i = 1; i < src.length; i += 3) {
      if (src[i]! >= maxHeight || src[i]! < minHeight ||
        dst[i]! >= maxHeight || dst[i]! < minHeight) {
        isOOB = true
        break
      }
    }

    if (isOOB) {
      for (let i = 0; i < count; i++) {
        const start = new Vec3(src[i * 3]!, src[i * 3 + 1]!, src[i * 3 + 2]!)
        const end = new Vec3(dst[i * 3]!, dst[i * 3 + 1]!, dst[i * 3 + 2]!)
        if (world.clip(start, end, { block: 'collider', fluid: 'none' }).getType() !== HitResultType.MISS) {
          return false
        }
      }
      return true
    }

    return this.npfContext.raytrace(count, src, dst, visibility)
  }

  private raytracePoint (
    startX: number, startY: number, startZ: number,
    endX: number, endY: number, endZ: number
  ): boolean {
    const world = this.ctx.world()
    const maxHeight = this.npfContext.getMaxHeight() + world.getMinY()
    const minHeight = world.getMinY()
    const isOOB = startY >= maxHeight || endY >= maxHeight || startY < minHeight || endY < minHeight
    if (isOOB) {
      const start = new Vec3(startX, startY, startZ)
      const end = new Vec3(endX, endY, endZ)
      return world.clip(start, end, { block: 'collider', fluid: 'none' }).getType() === HitResultType.MISS
    }

    return this.npfContext.raytrace(startX, startY, startZ, endX, endY, endZ)
  }
}
