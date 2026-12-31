// Shared worker-side world/player/calculation-context scaffolding for the path search and the
// world-scan handler. Mirrors the main-thread CalculationContext over the worker's WorldMirror
// and MirrorCachedWorld. WorkerPlayer carries the captured entity position so scan requests sort
// and center cached-world lookups exactly like the main-thread player context.

import { Vec3 } from 'vec3'
import { Settings } from '../api/Settings'
import { CalculationContext } from '../pathing/movement/CalculationContext'
import { FasterWorldScanner } from '../cache/FasterWorldScanner'
import { WorkerBuilderCalculationContext } from './builderCalculationContext'
import { COST_INF } from '../api/pathing/movement/ActionCosts'
import { BlockPos } from '../api/utils/BlockPos'
import { BetterBlockPos } from '../api/utils/BetterBlockPos'
import { AABB } from '../api/utils/AABB'
import { IPlayerContext } from '../api/utils/IPlayerContext'
import { BlockState } from '../utils/BlockState'
import { clip } from '../utils/BlockClip'
import { WorldMirror } from './worldMirror'
import { MirrorCachedWorld, mirrorWorldData } from './mirrorCachedWorld'
import { applySettingsSnapshot } from './settingsSnapshot'
import { isUltraWarm } from '../cache/DimensionInfo'
import type { IBaritone } from '../api/IBaritone'
import type { IWorldData } from '../api/cache/IWorldData'
import type { ICachedWorld } from '../api/cache/ICachedWorld'
import type { EquipmentSlot, ItemLike, InventoryLike, PlayerLike, FoodDataLike, AbilitiesLike, EffectInstanceLike } from '../api/utils/PlayerLike'
import type { WorldLike, ClipOptions } from '../api/utils/WorldLike'
import type { WorldBorderLike } from '../api/utils/WorldBorderLike'
import type { IPlayerController, ClickType, InteractionHand, GameMode } from '../api/utils/IPlayerController'
import type { Direction } from '../api/utils/Direction'
import type { BlockHitResult, HitResult } from '../api/utils/HitResult'
import type { EntityLike } from '../api/utils/EntityLike'
import type { DimensionInfo } from '../cache/DimensionInfo'
import type { ChunkSnapshot } from '../utils/WorldView'
import type {
  AvoidanceEntitySnapshot,
  BlockCoord,
  AvoidanceSnapshot,
  CalculationContextSnapshot,
  ItemLikeSnapshot,
  WorkerPlayerSnapshot,
  WorkerToMainMessage
} from './protocol'

const AIR = BlockState.fromStateId(0)

export interface PathWorkerState {
  mirror: WorldMirror
  cachedWorld: MirrorCachedWorld
  settings: Settings
  postMessage?: (message: WorkerToMainMessage) => void
}

const EMPTY_ITEM: ItemLike = {
  type: 0,
  name: 'air',
  count: 0,
  enchantments: [],
  isEmpty: () => true
}

function itemFromSnapshot (snapshot: ItemLikeSnapshot): ItemLike {
  const damage = snapshot.damage
  const maxDamage = snapshot.maxDamage
  return {
    type: snapshot.type,
    name: snapshot.name,
    count: snapshot.count,
    enchantments: snapshot.enchantments?.map(e => ({ name: e.name, level: e.level })) ?? [],
    isEmpty: () => snapshot.count <= 0,
    ...(damage === undefined ? {} : { getDamageValue: () => damage }),
    ...(maxDamage === undefined ? {} : { getMaxDamage: () => maxDamage })
  }
}

class WorkerInventory implements InventoryLike {
  readonly items: readonly ItemLike[]
  selected: number
  readonly offhand: readonly ItemLike[]

  constructor (inventory: WorkerPlayerSnapshot['inventory']) {
    this.items = inventory.items.map(itemFromSnapshot)
    this.selected = inventory.selected
    this.offhand = inventory.offhand.map(itemFromSnapshot)
  }

  getItem (slot: number): ItemLike {
    return this.items[slot] ?? EMPTY_ITEM
  }
}

class WorkerPlayer implements PlayerLike {
  private readonly inventory: WorkerInventory
  private readonly equipment: Partial<Record<EquipmentSlot, ItemLike>>
  private readonly effects: Map<string, number>
  private readonly attributes: Record<string, number>
  private readonly foodLevel: number
  private readonly creative: boolean
  private readonly pos: Vec3

  constructor (snapshot: WorkerPlayerSnapshot) {
    this.inventory = new WorkerInventory(snapshot.inventory)
    this.equipment = {}
    if (snapshot.equipment !== undefined) {
      for (const [slot, item] of Object.entries(snapshot.equipment)) {
        if (item !== undefined) {
          this.equipment[slot as EquipmentSlot] = itemFromSnapshot(item)
        }
      }
    }
    this.effects = new Map(snapshot.effects.map(e => [e.name, e.amplifier]))
    this.attributes = snapshot.attributes
    this.foodLevel = snapshot.foodLevel
    this.creative = snapshot.creative
    const position = snapshot.position
    this.pos = position === undefined
      ? new Vec3(0, 0, 0)
      : new Vec3(position[0], position[1], position[2])
  }

  position (): Vec3 { return this.pos }
  getX (): number { return this.pos.x }
  getY (): number { return this.pos.y }
  getZ (): number { return this.pos.z }
  getDeltaMovement (): Vec3 { return new Vec3(0, 0, 0) }
  onGround (): boolean { return false }
  isInWater (): boolean { return false }
  isInLava (): boolean { return false }
  isSwimming (): boolean { return false }
  isUnderWater (): boolean { return false }
  isFallFlying (): boolean { return false }
  isCrouching (): boolean { return false }
  isSprinting (): boolean { return false }
  setSprinting (_sprinting: boolean): void {}
  getYRot (): number { return 0 }
  getXRot (): number { return 0 }
  setYRot (_yRot: number): void {}
  setXRot (_xRot: number): void {}
  yRotO = 0
  xRotO = 0
  // SprintJump (the only getSpeed consumer) runs on the main thread; worker pathfinding never reads it.
  getSpeed (): number { return 0.13 }
  getEyeHeight (_pose?: string): number { return 1.62 }
  getEyePosition (_partialTicks?: number): Vec3 { return new Vec3(this.pos.x, this.pos.y + 1.62, this.pos.z) }
  getFoodData (): FoodDataLike { return { getFoodLevel: () => this.foodLevel } }
  getAirSupply (): number { return 300 }
  getMaxAirSupply (): number { return 300 }
  getAbilities (): AbilitiesLike { return { flying: false } }
  getInventory (): InventoryLike { return this.inventory }
  onClimbable (): boolean { return false }
  isInWall (): boolean { return false }
  getBoundingBox (): AABB { return new AABB(0, 0, 0, 0.6, 1.8, 0.6) }
  getFluidHeight (_fluid: string): number { return 0 }
  horizontalCollision = false
  blockPosition (): BlockPos { return BlockPos.fromVec3(this.pos) }
  getBlockX (): number { return Math.floor(this.pos.x) }
  getBlockY (): number { return Math.floor(this.pos.y) }
  getBlockZ (): number { return Math.floor(this.pos.z) }
  hasEffect (effect: string): boolean { return this.effects.has(effect) }
  getEffect (effect: string): EffectInstanceLike | null {
    const amplifier = this.effects.get(effect)
    return amplifier === undefined ? null : { getAmplifier: () => amplifier }
  }
  getAttributeValue (attribute: string): number { return this.attributes[attribute] ?? 0 }
  getItemInHand (): ItemLike { return this.inventory.getItem(this.inventory.selected) }
  getItemBySlot (slot: EquipmentSlot): ItemLike {
    const captured = this.equipment[slot]
    if (captured !== undefined) return captured
    if (slot === 'mainhand') return this.getItemInHand()
    if (slot === 'offhand') return this.inventory.offhand[0] ?? EMPTY_ITEM
    return EMPTY_ITEM
  }
  isHandsBusy (): boolean { return false }
  swing (): void {}
  isCreative (): boolean { return this.creative }
  inventoryMenu = { containerId: 0 }
  containerMenu = { containerId: 0 }
}

class WorkerWorld implements WorldLike {
  readonly minY: number
  readonly height: number
  private readonly mirror: WorldMirror
  private readonly cachedWorld: MirrorCachedWorld | null
  private readonly border: WorldBorderLike
  private readonly dimension: DimensionInfo

  constructor (
    mirror: WorldMirror,
    border: WorldBorderLike,
    dimension: DimensionInfo,
    cachedWorld: MirrorCachedWorld | null = null
  ) {
    this.mirror = mirror
    this.cachedWorld = cachedWorld
    this.minY = mirror.minY
    this.height = mirror.height
    this.border = border
    this.dimension = dimension
  }

  /**
   * Combined monotonic revision of the loaded mirror and cached-chunk mirror; advances whenever
   * either view may have changed so BreakGuardWorld caches invalidate on chunk/block/cache updates.
   */
  get revision (): number {
    return this.mirror.revision + (this.cachedWorld?.revision ?? 0)
  }

  getState (x: number, y: number, z: number): BlockState | null {
    return this.mirror.getState(x, y, z)
  }

  hasChunk (chunkX: number, chunkZ: number): boolean {
    return this.mirror.hasChunk(chunkX, chunkZ)
  }

  getBlockState (pos: BlockPos): BlockState {
    return this.mirror.getState(pos.x, pos.y, pos.z) ?? AIR
  }

  getChunk (chunkX: number, chunkZ: number): ChunkSnapshot | null {
    return this.mirror.getChunk(chunkX, chunkZ)
  }

  getMinY (): number { return this.minY }
  getMaxY (): number { return this.minY + this.height - 1 }
  getHeight (): number { return this.height }

  isLoaded (x: number, z: number): boolean {
    return this.mirror.hasChunk(x >> 4, z >> 4)
  }

  clip (start: Vec3, end: Vec3, options: ClipOptions): HitResult {
    return clip(this, start, end, options)
  }

  getWorldBorder (): WorldBorderLike {
    return this.border
  }

  dimensionType (): { ultraWarm(): boolean } {
    return { ultraWarm: () => isUltraWarm(this.dimension) }
  }
}

class WorkerPlayerController implements IPlayerController {
  setDestroyDelay (_delay: number): void {}
  private readonly settings: Settings

  constructor (settings: Settings) {
    this.settings = settings
  }

  private unsupported (name: string): never {
    throw new Error(`WorkerPlayerController.${name} is not available in the path worker`)
  }

  syncHeldItem (): void { this.unsupported('syncHeldItem') }
  hasBrokenBlock (): boolean { return this.unsupported('hasBrokenBlock') }
  onPlayerDamageBlock (_pos: BlockPos, _side: Direction): boolean { return this.unsupported('onPlayerDamageBlock') }
  resetBlockRemoving (): void { this.unsupported('resetBlockRemoving') }
  windowClick (_windowId: number, _slotId: number, _mouseButton: number, _clickType: ClickType, _player: PlayerLike): void {
    this.unsupported('windowClick')
  }
  getGameType (): GameMode { return this.unsupported('getGameType') }
  processRightClickBlock (_player: PlayerLike, _world: WorldLike, _hand: InteractionHand, _result: BlockHitResult): 'SUCCESS' | 'CONSUME' | 'PASS' | 'FAIL' {
    return this.unsupported('processRightClickBlock')
  }
  processRightClick (_player: PlayerLike, _world: WorldLike, _hand: InteractionHand): 'SUCCESS' | 'CONSUME' | 'PASS' | 'FAIL' {
    return this.unsupported('processRightClick')
  }
  clickBlock (_loc: BlockPos, _face: Direction): boolean { return this.unsupported('clickBlock') }
  setHittingBlock (_hittingBlock: boolean): void { this.unsupported('setHittingBlock') }
  getBlockReachDistance (): number { return this.settings.blockReachDistance.value }
}

/** EntityLike view over a main-thread entity snapshot for worker-side Avoidance.create. */
class WorkerAvoidanceEntity {
  private readonly snapshot: AvoidanceEntitySnapshot
  private readonly positionVec: Vec3

  constructor (snapshot: AvoidanceEntitySnapshot) {
    this.snapshot = snapshot
    this.positionVec = new Vec3(snapshot.x, snapshot.y, snapshot.z)
  }

  get position (): Vec3 {
    return this.positionVec
  }

  getX (): number { return this.snapshot.x }
  getY (): number { return this.snapshot.y }
  getZ (): number { return this.snapshot.z }
  blockPosition (): BlockPos { return new BlockPos(this.snapshot.x, this.snapshot.y, this.snapshot.z) }
  getName (): string { return this.snapshot.name }
  getType (): string {
    return this.snapshot.type ?? (this.snapshot.name.includes(':') ? this.snapshot.name : `minecraft:${this.snapshot.name}`)
  }

  getCategory (): string | undefined {
    return this.snapshot.category ?? undefined
  }

  isMob (): boolean | undefined {
    if (this.snapshot.mob !== null) {
      return this.snapshot.mob
    }
    if (this.snapshot.category !== null) {
      return this.snapshot.category === 'Hostile mobs' || this.snapshot.category === 'Passive mobs'
    }
    return undefined
  }

  isCreepy (): boolean | undefined {
    return this.snapshot.creepy === null ? undefined : this.snapshot.creepy
  }

  isLiving (): boolean {
    return this.snapshot.living === true
  }

  isAlive (): boolean {
    return this.snapshot.alive
  }
}

export class WorkerPlayerContext extends IPlayerContext {
  private readonly settingsImpl: Settings
  private readonly playerImpl: WorkerPlayer
  private readonly worldImpl: WorkerWorld
  private readonly worldDataImpl: IWorldData
  private readonly controllerImpl: WorkerPlayerController
  private readonly entitiesList: readonly EntityLike[]

  constructor (
    settings: Settings,
    player: WorkerPlayer,
    world: WorkerWorld,
    worldData: IWorldData,
    entities: readonly EntityLike[] = []
  ) {
    super()
    this.settingsImpl = settings
    this.playerImpl = player
    this.worldImpl = world
    this.worldDataImpl = worldData
    this.controllerImpl = new WorkerPlayerController(settings)
    this.entitiesList = entities
  }

  player (): PlayerLike { return this.playerImpl }
  playerController (): IPlayerController { return this.controllerImpl }
  world (): WorldLike { return this.worldImpl }
  worldData (): IWorldData { return this.worldDataImpl }
  objectMouseOver (): HitResult | null { return null }
  viewerPos (): BetterBlockPos { return new BetterBlockPos(0, 0, 0) }
  entities (): Iterable<EntityLike> { return this.entitiesList }
  settings (): Settings { return this.settingsImpl }
}

function avoidanceWorldData (
  state: PathWorkerState,
  dimension: DimensionInfo,
  spawners: readonly BlockCoord[]
): IWorldData & { dimension: DimensionInfo } {
  const base = mirrorWorldData(state.cachedWorld)
  const baseCache = base.getCachedWorld()
  const cached: ICachedWorld = {
    getRegion: (regionX, regionZ) => baseCache.getRegion(regionX, regionZ),
    queueForPacking: () => { throw new Error('MirrorCachedWorld is read-only') },
    isCached: (blockX, blockZ) => baseCache.isCached(blockX, blockZ),
    // The main thread already queried spawners around the real player feet with upstream args;
    // return exactly those (ignoring the worker player's placeholder position).
    getLocationsOf: (block, maximum, centerX, centerZ, maxRegionDistanceSq) =>
      block === 'spawner'
        ? spawners.map(([x, y, z]) => new BlockPos(x, y, z))
        : baseCache.getLocationsOf(block, maximum, centerX, centerZ, maxRegionDistanceSq),
    reloadAllFromDisk: () => {},
    save: () => {}
  }
  return {
    getCachedWorld: () => cached,
    getWaypoints: () => base.getWaypoints(),
    dimension
  }
}

export interface WorkerCalculationContextInput {
  context: CalculationContextSnapshot
  dimension: DimensionInfo
  avoidance?: AvoidanceSnapshot
  /** Optional world data override (scan requests use the raw cached-world mirror). */
  worldData?: IWorldData & { dimension?: DimensionInfo }
}

export function createCalculationContext (
  input: WorkerCalculationContextInput,
  state: PathWorkerState
): { context: CalculationContext, playerContext: WorkerPlayerContext } {
  const snapshot = input.context
  applySettingsSnapshot(state.settings, snapshot.settings)
  const border = snapshot.worldBorder
  const worldBorder: WorldBorderLike = {
    getMinX: () => border.minX,
    getMaxX: () => border.maxX,
    getMinZ: () => border.minZ,
    getMaxZ: () => border.maxZ
  }
  const world = new WorkerWorld(state.mirror, worldBorder, input.dimension, state.cachedWorld)
  const entities: EntityLike[] = (input.avoidance?.entities ?? [])
    .map(entity => new WorkerAvoidanceEntity(entity) as unknown as EntityLike)
  const worldData = input.worldData ?? avoidanceWorldData(state, input.dimension, input.avoidance?.spawners ?? [])
  const player = new WorkerPlayer(snapshot.player)
  const playerContext = new WorkerPlayerContext(state.settings, player, world, worldData, entities)
  const baritone = {
    settings: () => state.settings,
    getPlayerContext: () => playerContext,
    // Worker scans use the same upstream default scanner as Baritone.getWorldScanner(); custom
    // main-thread getWorldScanner host overrides cannot cross the worker boundary and apply only
    // to the main-thread fallback scan.
    getWorldScanner: () => FasterWorldScanner.INSTANCE,
    logDirect: () => {},
    logNotification: () => {},
    logDebug: () => {}
  } as unknown as IBaritone
  const context: CalculationContext = snapshot.builder !== undefined
    ? new WorkerBuilderCalculationContext(baritone, snapshot.builder)
    : new CalculationContext(baritone, true)
  if (snapshot.allowFallIntoLava !== undefined) {
    context.allowFallIntoLava = snapshot.allowFallIntoLava
  }
  if (snapshot.minFallHeight !== undefined) {
    context.minFallHeight = snapshot.minFallHeight
  }
  if (snapshot.maxFallHeightNoWater !== undefined) {
    context.maxFallHeightNoWater = snapshot.maxFallHeightNoWater
  }
  if (snapshot.jumpPenalty !== undefined) {
    context.jumpPenalty = snapshot.jumpPenalty
  }
  if (snapshot.backtrackCostFavoringCoefficient !== undefined) {
    context.backtrackCostFavoringCoefficient = snapshot.backtrackCostFavoringCoefficient
  }
  if (snapshot.forbidBlockChanges === true) {
    context.costOfPlacingAt = () => COST_INF
    context.breakCostMultiplierAt = () => COST_INF
    context.placeBucketCost = () => COST_INF
  }
  return { context, playerContext }
}

