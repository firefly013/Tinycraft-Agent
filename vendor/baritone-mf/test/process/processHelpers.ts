// Shared test fixtures for the Phase 2B process tests.

import { Vec3 } from 'vec3'
import { AABB } from '../../src/api/utils/AABB'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import { MissHitResult, type HitResult } from '../../src/api/utils/HitResult'
import { Rotation } from '../../src/api/utils/Rotation'
import { Input } from '../../src/api/utils/input/Input'
import { Settings } from '../../src/api/Settings'
import { BlockState } from '../../src/utils/BlockState'
import type { ClipOptions, WorldLike } from '../../src/api/utils/WorldLike'
import type { WorldBorderLike } from '../../src/api/utils/WorldBorderLike'
import type { EntityLike } from '../../src/api/utils/EntityLike'
import type { ItemLike, PlayerLike } from '../../src/api/utils/PlayerLike'
import type { IPlayerController } from '../../src/api/utils/IPlayerController'
import type { IWorldData } from '../../src/api/cache/IWorldData'
import type { ICachedWorld } from '../../src/api/cache/ICachedWorld'
import type { IWaypointCollection } from '../../src/api/cache/IWaypointCollection'
import type { IBaritone } from '../../src/api/IBaritone'
import type { IWorldScanner } from '../../src/api/cache/IWorldScanner'
import type { IInputOverrideHandler } from '../../src/api/utils/IInputOverrideHandler'
import type { ILookBehavior } from '../../src/api/behavior/ILookBehavior'
import type { IPathingBehavior } from '../../src/api/behavior/IPathingBehavior'
import type { IAimProcessor } from '../../src/api/behavior/look/IAimProcessor'
import { TestController, TestPlayer } from '../pathing/movement/helpers'
import { InventoryBehavior } from '../../src/behavior/InventoryBehavior'

export const AIR = BlockState.fromName('air')

export function block (name: string, props?: Record<string, string | number | boolean>): BlockState {
  return BlockState.fromName(name, props)
}

export function item (name: string, count = 1): ItemLike {
  const empty = count <= 0
  return {
    type: 0,
    name: empty ? 'air' : name,
    count,
    enchantments: [],
    isEmpty: () => empty
  }
}

export const EMPTY_ITEM: ItemLike = item('air', 0)

export const WORLD_BORDER: WorldBorderLike = {
  getMinX: () => -29999984,
  getMaxX: () => 29999984,
  getMinZ: () => -29999984,
  getMaxZ: () => 29999984
}

export class FakeWorld implements WorldLike {
  readonly minY = -64
  readonly height = 384
  private readonly blocks = new Map<string, BlockState>()
  private readonly unloadedChunks = new Set<string>()
  clipFn: (start: Vec3, end: Vec3, options: ClipOptions) => HitResult = () => new MissHitResult()

  set (x: number, y: number, z: number, state: BlockState | string, props?: Record<string, string | number | boolean>): this {
    const s = typeof state === 'string' ? BlockState.fromName(state, props) : state
    this.blocks.set(`${x},${y},${z}`, s)
    return this
  }

  remove (x: number, y: number, z: number): this {
    this.blocks.delete(`${x},${y},${z}`)
    return this
  }

  unloadChunk (chunkX: number, chunkZ: number): this {
    this.unloadedChunks.add(`${chunkX},${chunkZ}`)
    return this
  }

  loadChunk (chunkX: number, chunkZ: number): this {
    this.unloadedChunks.delete(`${chunkX},${chunkZ}`)
    return this
  }

  getState (x: number, y: number, z: number): BlockState | null {
    if (y < this.minY || y >= this.minY + this.height) return null
    if (!this.hasChunk(x >> 4, z >> 4)) return null
    return this.blocks.get(`${x},${y},${z}`) ?? AIR
  }

  hasChunk (chunkX: number, chunkZ: number): boolean {
    return !this.unloadedChunks.has(`${chunkX},${chunkZ}`)
  }

  getBlockState (pos: BlockPos): BlockState {
    return this.getState(pos.x, pos.y, pos.z) ?? AIR
  }

  getMinY (): number { return this.minY }
  getMaxY (): number { return this.minY + this.height - 1 }
  getHeight (): number { return this.height }
  isLoaded (x: number, z: number): boolean { return this.hasChunk(x >> 4, z >> 4) }
  clip (start: Vec3, end: Vec3, options: ClipOptions): HitResult {
    return this.clipFn(start, end, options)
  }
  getWorldBorder (): WorldBorderLike { return WORLD_BORDER }
  dimensionType (): { ultraWarm (): boolean } { return { ultraWarm: () => false } }
  disconnect (): void {}
}

export interface FakeEntityOptions {
  id?: number
  x?: number
  y?: number
  z?: number
  alive?: boolean
  onGround?: boolean
  item?: ItemLike | null
  spectator?: boolean
  name?: string
  bboxWidth?: number
  bboxHeight?: number
  living?: boolean
  type?: string
  marker?: boolean
}

export class FakeEntity implements EntityLike {
  readonly position: Vec3
  private readonly id: number
  private readonly alive: boolean
  private readonly ground: boolean
  private readonly dropped: ItemLike | null
  private readonly spectator: boolean
  private readonly name: string
  private readonly width: number
  private readonly height: number
  readonly isLiving?: () => boolean
  readonly getType?: () => string
  readonly isMarker?: () => boolean

  constructor (opts: FakeEntityOptions = {}) {
    this.position = new Vec3(opts.x ?? 0, opts.y ?? 64, opts.z ?? 0)
    this.id = opts.id ?? 0
    this.alive = opts.alive ?? true
    this.ground = opts.onGround ?? true
    this.dropped = opts.item ?? null
    this.spectator = opts.spectator ?? false
    this.name = opts.name ?? 'entity'
    this.width = opts.bboxWidth ?? 0.6
    this.height = opts.bboxHeight ?? 1.8
    if (opts.living !== undefined) {
      this.isLiving = () => opts.living!
    }
    if (opts.type !== undefined) {
      this.getType = () => opts.type!
    }
    if (opts.marker !== undefined) {
      this.isMarker = () => opts.marker!
    }
  }

  getX (): number { return this.position.x }
  getY (): number { return this.position.y }
  getZ (): number { return this.position.z }
  blockPosition (): BlockPos { return BlockPos.fromVec3(this.position) }
  getEyePosition (_partialTicks?: number): Vec3 {
    return new Vec3(this.position.x, this.position.y + this.getEyeHeight(), this.position.z)
  }
  getEyeHeight (): number { return 1.62 }
  getBoundingBox (): AABB {
    const p = this.position
    return new AABB(p.x - this.width / 2, p.y, p.z - this.width / 2, p.x + this.width / 2, p.y + this.height, p.z + this.width / 2)
  }
  getName (): string { return this.name }
  isAlive (): boolean { return this.alive }
  onGround (): boolean { return this.ground }
  getId (): number { return this.id }
  distanceToSqr (other: EntityLike | PlayerLike): number {
    const dx = this.getX() - other.getX()
    const dy = this.getY() - other.getY()
    const dz = this.getZ() - other.getZ()
    return dx * dx + dy * dy + dz * dz
  }
  equals (other: unknown): boolean {
    if (this === other) return true
    const otherId = typeof (other as { getId?: () => number } | null | undefined)?.getId === 'function'
      ? (other as { getId(): number }).getId()
      : undefined
    return otherId !== undefined && otherId === this.id
  }
  getItem (): ItemLike | null { return this.dropped }
  isSpectator (): boolean { return this.spectator }
  toString (): string {
    return `${this.name}#${this.id}`
  }
}

export interface FakeContextOptions {
  world?: FakeWorld
  player?: PlayerLike
  settings?: Settings
  entities?: EntityLike[]
  worldData?: IWorldData
  controller?: IPlayerController
  mouseOver?: () => HitResult | null
}

export class FakeContext extends IPlayerContext {
  readonly worldObj: FakeWorld
  readonly playerObj: PlayerLike
  readonly settingsObj: Settings
  readonly worldDataObj: IWorldData
  readonly controllerObj: IPlayerController
  readonly entityList: EntityLike[]
  private readonly mouseOverFn?: () => HitResult | null

  constructor (opts: FakeContextOptions = {}) {
    super()
    this.worldObj = opts.world ?? new FakeWorld()
    this.playerObj = opts.player ?? new TestPlayer({ pos: { x: 0.5, y: 64, z: 0.5 } })
    this.settingsObj = opts.settings ?? new Settings()
    this.worldDataObj = opts.worldData ?? makeWorldData(new FakeCachedWorld())
    this.controllerObj = opts.controller ?? new TestController()
    this.entityList = opts.entities ?? []
    this.mouseOverFn = opts.mouseOver
  }

  player (): PlayerLike { return this.playerObj }
  playerController (): IPlayerController { return this.controllerObj }
  world (): WorldLike { return this.worldObj }
  worldData (): IWorldData { return this.worldDataObj }
  objectMouseOver (): HitResult | null { return this.mouseOverFn?.() ?? null }
  viewerPos (): BetterBlockPos { return this.playerFeet() }
  entities (): Iterable<EntityLike> { return this.entityList }
  settings (): Settings { return this.settingsObj }
}

export interface FakeCachedWorldOptions {
  loadedRegions?: Iterable<string>
  cachedChunks?: Iterable<string>
}

export class FakeCachedWorld implements ICachedWorld {
  readonly cachedChunks = new Set<string>()
  readonly loadedRegions = new Set<string>()
  readonly pendingLoads: Array<{ regionX: number; regionZ: number }> = []
  queueMicrotaskLoad = false

  constructor (opts: FakeCachedWorldOptions = {}) {
    for (const chunk of opts.cachedChunks ?? []) this.cachedChunks.add(chunk)
    for (const region of opts.loadedRegions ?? []) this.loadedRegions.add(region)
  }

  markChunkCached (chunkX: number, chunkZ: number): this {
    this.cachedChunks.add(`${chunkX},${chunkZ}`)
    return this
  }

  markRegionLoadedForChunk (chunkX: number, chunkZ: number): this {
    this.loadedRegions.add(`${chunkX >> 5},${chunkZ >> 5}`)
    return this
  }

  isCached (blockX: number, blockZ: number): boolean {
    return this.cachedChunks.has(`${blockX >> 4},${blockZ >> 4}`)
  }

  regionLoaded (blockX: number, blockZ: number): boolean {
    return this.loadedRegions.has(`${blockX >> 9},${blockZ >> 9}`)
  }

  tryLoadFromDiskAsync (regionX: number, regionZ: number): void {
    this.pendingLoads.push({ regionX, regionZ })
    if (this.queueMicrotaskLoad) {
      queueMicrotask(() => {
        this.loadedRegions.add(`${regionX},${regionZ}`)
      })
    }
  }

  getRegion (): null { return null }
  queueForPacking (): void {}
  getLocationsOf (): BlockPos[] { return [] }
  reloadAllFromDisk (): void {}
  save (): void {}
}

export function makeWorldData (cachedWorld: ICachedWorld = new FakeCachedWorld()): IWorldData {
  const waypoints: IWaypointCollection = {
    addWaypoint: () => {},
    removeWaypoint: () => {},
    getMostRecentByTag: () => null,
    getByTag: () => new Set(),
    getAllWaypoints: () => new Set()
  }
  return {
    getCachedWorld: () => cachedWorld,
    getWaypoints: () => waypoints
  }
}

export class FakeInputHandler {
  readonly forced = new Map<Input, boolean>()
  clearCalls = 0

  isInputForcedDown (input: Input): boolean {
    return this.forced.get(input) ?? false
  }

  setInputForceState (input: Input, forced: boolean): void {
    this.forced.set(input, forced)
  }

  clearAllKeys (): void {
    this.clearCalls++
    this.forced.clear()
  }
}

export class FakeInventoryBehavior {
  readonly items: ItemLike[]
  selected = 0
  readonly throwawayCalls: Array<{ select: boolean; matched: boolean }> = []

  constructor (items: ItemLike[] = []) {
    this.items = items
  }

  throwaway (select: boolean, desired: (stack: ItemLike) => boolean): boolean {
    for (let i = 0; i < this.items.length; i++) {
      const stack = this.items[i]!
      if (!stack.isEmpty() && desired(stack)) {
        if (select) this.selected = i
        this.throwawayCalls.push({ select, matched: true })
        return true
      }
    }
    this.throwawayCalls.push({ select, matched: false })
    return false
  }

  hasGenericThrowaway (): boolean {
    return this.items.some(stack => !stack.isEmpty())
  }
}

export interface FakePathingBehavior {
  pathing: boolean
  current: unknown
  isPathing(): boolean
  getCurrent(): unknown
  pathStart(): BetterBlockPos
  getGoal(): null
  getInProgress(): null
  getNext(): null
  estimatedTicksToGoal(): null
  cancelEverything(): boolean
  forceCancel(): void
  ticksRemainingInSegment(): null
}

export function makeFakePathing (ctx: FakeContext, opts: { pathing?: boolean; current?: unknown } = {}): FakePathingBehavior {
  const behavior: FakePathingBehavior = {
    pathing: opts.pathing ?? false,
    current: opts.current ?? null,
    isPathing () { return behavior.pathing },
    getCurrent () { return behavior.current },
    pathStart () { return ctx.playerFeet() },
    getGoal: () => null,
    getInProgress: () => null,
    getNext: () => null,
    estimatedTicksToGoal: () => null,
    cancelEverything: () => false,
    forceCancel: () => {},
    ticksRemainingInSegment: () => null
  }
  return behavior
}

export interface FakeLookBehavior {
  targets: Array<{ rotation: Rotation; blockInteract: boolean }>
  updateTarget(rotation: Rotation, blockInteract: boolean): void
  getAimProcessor(): IAimProcessor
}

function makeAimProcessor (): IAimProcessor {
  const proc: IAimProcessor = {
    peekRotation: (rotation: Rotation) => rotation,
    fork: () => ({
      peekRotation: (rotation: Rotation) => rotation,
      tick: () => {},
      advance: () => {},
      nextRotation: (rotation: Rotation) => rotation,
      fork: () => proc.fork()
    })
  }
  return proc
}

export function makeFakeLook (): FakeLookBehavior {
  const behavior: FakeLookBehavior = {
    targets: [],
    updateTarget (rotation: Rotation, blockInteract: boolean) {
      behavior.targets.push({ rotation, blockInteract })
    },
    getAimProcessor: () => makeAimProcessor()
  }
  return behavior
}

export interface FakeBaritoneOptions {
  ctx: FakeContext
  settings?: Settings
  input?: FakeInputHandler
  look?: FakeLookBehavior
  pathing?: FakePathingBehavior
  inventory?: FakeInventoryBehavior
  scanner?: IWorldScanner
  builder?: { placementPlausible(pos: BlockPos, state: BlockState): boolean }
  worldData?: IWorldData | null
  worldScanner?: IWorldScanner
}

export interface FakeBaritoneResult {
  baritone: IBaritone
  input: FakeInputHandler
  look: FakeLookBehavior
  pathing: FakePathingBehavior
  logs: { direct: string[]; notifications: Array<{ message: string; error: boolean }>; debug: string[] }
}

export function makeFakeBaritone (opts: FakeBaritoneOptions): FakeBaritoneResult {
  const settings = opts.settings ?? opts.ctx.settingsObj
  const input = opts.input ?? new FakeInputHandler()
  const look = opts.look ?? makeFakeLook()
  const pathing = opts.pathing ?? makeFakePathing(opts.ctx)
  const logs = {
    direct: [] as string[],
    notifications: [] as Array<{ message: string; error: boolean }>,
    debug: [] as string[]
  }
  const host: Record<string, unknown> = {
    settings: () => settings,
    getPlayerContext: () => opts.ctx,
    getInputOverrideHandler: () => input as unknown as IInputOverrideHandler,
    getLookBehavior: () => look as unknown as ILookBehavior,
    getPathingBehavior: () => pathing as unknown as IPathingBehavior,
    getInventoryBehavior: () => opts.inventory,
    getWorldScanner: () => opts.scanner ?? opts.worldScanner,
    getWorldProvider: () => ({
      getCurrentWorld: () => opts.worldData === undefined ? opts.ctx.worldDataObj : opts.worldData,
      ifWorldLoaded: (cb: (w: IWorldData) => void) => {
        const world = opts.worldData === undefined ? opts.ctx.worldDataObj : opts.worldData
        if (world !== null) cb(world)
      }
    }),
    logDirect: (message: string) => { logs.direct.push(message) },
    logNotification: (message: string, error = false) => { logs.notifications.push({ message, error }) },
    logDebug: (message: string) => { logs.debug.push(message) },
    getFollowProcess: () => { throw new Error('unused') },
    getFarmProcess: () => { throw new Error('unused') },
    getExploreProcess: () => { throw new Error('unused') }
  }
  if (opts.builder !== undefined) {
    host.getBuilderProcess = () => opts.builder
  }
  const baritone = host as unknown as IBaritone
  if (opts.inventory === undefined) {
    // Movement/backfill placement goes through InventoryBehavior like the real Baritone.
    const inventory = new InventoryBehavior(baritone)
    host.getInventoryBehavior = () => inventory
  }
  return {
    baritone,
    input,
    look,
    pathing,
    logs
  }
}
