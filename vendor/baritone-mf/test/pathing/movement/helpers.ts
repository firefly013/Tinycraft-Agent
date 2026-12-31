// Test fixtures for the movement module: in-memory world, fake player/context/baritone.

import { Vec3 } from 'vec3'
import { BlockState } from '../../../src/utils/BlockState'
import { clip } from '../../../src/utils/BlockClip'
import { Settings } from '../../../src/api/Settings'
import { IPlayerContext } from '../../../src/api/utils/IPlayerContext'
import { BetterBlockPos } from '../../../src/api/utils/BetterBlockPos'
import { BlockPos } from '../../../src/api/utils/BlockPos'
import { AABB } from '../../../src/api/utils/AABB'
import type { ClipOptions, WorldLike } from '../../../src/api/utils/WorldLike'
import type { WorldBorderLike } from '../../../src/api/utils/WorldBorderLike'
import type { PlayerLike, ItemLike, InventoryLike, FoodDataLike, AbilitiesLike, EffectInstanceLike } from '../../../src/api/utils/PlayerLike'
import type { IPlayerController, ClickType } from '../../../src/api/utils/IPlayerController'
import type { IBaritone } from '../../../src/api/IBaritone'
import { InventoryBehavior } from '../../../src/behavior/InventoryBehavior'
import type { IWorldData } from '../../../src/api/cache/IWorldData'
import type { ICachedWorld } from '../../../src/api/cache/ICachedWorld'
import type { IWaypointCollection } from '../../../src/api/cache/IWaypointCollection'
import type { HitResult } from '../../../src/api/utils/HitResult'
import type { EntityLike } from '../../../src/api/utils/EntityLike'
import type { IInputOverrideHandler } from '../../../src/api/utils/IInputOverrideHandler'
import type { ILookBehavior } from '../../../src/api/behavior/ILookBehavior'
import type { IPathingBehavior } from '../../../src/api/behavior/IPathingBehavior'
import type { Input } from '../../../src/api/utils/input/Input'
import type { Rotation } from '../../../src/api/utils/Rotation'
import type { IAimProcessor } from '../../../src/api/behavior/look/IAimProcessor'
import type { EquipmentSlot } from '../../../src/api/utils/PlayerLike'
import type { DimensionInfo } from '../../../src/cache/DimensionInfo'

export const AIR = BlockState.fromName('air')
export const block = (name: string, props?: Record<string, string | number | boolean>): BlockState =>
  BlockState.fromName(name, props)

export const EMPTY_ITEM: ItemLike = {
  type: 0,
  name: 'air',
  count: 0,
  enchantments: [],
  isEmpty: () => true
}

export function item (name: string, count = 1, enchantments: { name: string; level: number }[] = []): ItemLike {
  return {
    type: 0,
    name,
    count,
    enchantments,
    isEmpty: () => count <= 0
  }
}

class TestInventory implements InventoryLike {
  items: ItemLike[]
  selected = 0
  readonly offhand: ItemLike[]
  constructor (items: ItemLike[] = [], offhand: ItemLike[] = [EMPTY_ITEM]) {
    this.items = new Array(36).fill(EMPTY_ITEM)
    for (let i = 0; i < Math.min(items.length, 36); i++) this.items[i] = items[i]!
    this.offhand = offhand
  }

  getItem (slot: number): ItemLike {
    return this.items[slot] ?? EMPTY_ITEM
  }
}

export interface TestPlayerOptions {
  pos?: { x: number; y: number; z: number }
  yaw?: number
  pitch?: number
  onGround?: boolean
  inWater?: boolean
  swimming?: boolean
  underWater?: boolean
  food?: number
  airSupply?: number
  selected?: number
  items?: ItemLike[]
  offhand?: ItemLike[]
  equipment?: Partial<Record<EquipmentSlot, ItemLike>>
  effects?: Record<string, number>
  crouching?: boolean
  delta?: { x: number; y: number; z: number }
  boundingBox?: AABB
  horizontalCollision?: boolean
  wall?: boolean
  speed?: number
  attributes?: Record<string, number>
}

export class TestPlayer implements PlayerLike {
  _pos: Vec3
  _delta: Vec3
  yaw: number
  pitch: number
  _onGround: boolean
  _inWater: boolean
  _swimming: boolean
  _underWater: boolean
  _food: number
  _airSupply: number
  _crouching: boolean
  _sprinting = false
  _speed: number
  _attributes: Record<string, number>
  _horizontalCollision: boolean
  _wall: boolean
  _abilities: AbilitiesLike = { flying: false }
  _inventory: TestInventory
  _equipment: Partial<Record<EquipmentSlot, ItemLike>>
  _effects: Map<string, number>
  yRotO = 0
  xRotO = 0
  horizontalCollision: boolean
  _boundingBox: AABB | null

  constructor (opts: TestPlayerOptions = {}) {
    const p = opts.pos ?? { x: 0.5, y: 0, z: 0.5 }
    this._pos = new Vec3(p.x, p.y, p.z)
    this._delta = new Vec3(opts.delta?.x ?? 0, opts.delta?.y ?? 0, opts.delta?.z ?? 0)
    this.yaw = opts.yaw ?? 0
    this.pitch = opts.pitch ?? 0
    this._onGround = opts.onGround ?? true
    this._inWater = opts.inWater ?? false
    this._swimming = opts.swimming ?? false
    this._underWater = opts.underWater ?? false
    this._food = opts.food ?? 20
    this._airSupply = opts.airSupply ?? 300
    this._crouching = opts.crouching ?? false
    this._speed = opts.speed ?? 0.1
    this._attributes = { ...(opts.attributes ?? {}) }
    this._horizontalCollision = opts.horizontalCollision ?? false
    this._wall = opts.wall ?? false
    this._inventory = new TestInventory(opts.items ?? [], opts.offhand)
    this._inventory.selected = opts.selected ?? 0
    this._equipment = opts.equipment ?? {}
    this._effects = new Map(Object.entries(opts.effects ?? {}))
    this.horizontalCollision = this._horizontalCollision
    this._boundingBox = opts.boundingBox ?? null
  }

  position (): Vec3 { return this._pos }
  getX (): number { return this._pos.x }
  getY (): number { return this._pos.y }
  getZ (): number { return this._pos.z }
  getDeltaMovement (): Vec3 { return this._delta }
  onGround (): boolean { return this._onGround }
  isInWater (): boolean { return this._inWater }
  isInLava (): boolean { return false }
  isSwimming (): boolean { return this._swimming }
  isUnderWater (): boolean { return this._underWater }
  isFallFlying (): boolean { return false }
  isCrouching (): boolean { return this._crouching }
  isSprinting (): boolean { return this._sprinting }
  setSprinting (s: boolean): void { this._sprinting = s }
  getYRot (): number { return this.yaw }
  getXRot (): number { return this.pitch }
  setYRot (v: number): void { this.yaw = v }
  setXRot (v: number): void { this.pitch = v }
  getEyeHeight (pose?: string): number {
    if (pose === 'crouching') return 1.27
    if (pose === 'swimming') return 0.4
    return 1.62
  }
  getEyePosition (_partialTicks?: number): Vec3 {
    return new Vec3(this._pos.x, this._pos.y + this.getEyeHeight(), this._pos.z)
  }
  getFoodData (): FoodDataLike { return { getFoodLevel: () => this._food } }
  getAirSupply (): number { return this._airSupply }
  getMaxAirSupply (): number { return 300 }
  getAbilities (): AbilitiesLike { return this._abilities }
  getInventory (): InventoryLike { return this._inventory }
  onClimbable (): boolean { return false }
  isInWall (): boolean { return this._wall }
  getBoundingBox (): AABB {
    if (this._boundingBox !== null) return this._boundingBox
    const p = this._pos
    return new AABB(p.x - 0.3, p.y, p.z - 0.3, p.x + 0.3, p.y + 1.8, p.z + 0.3)
  }
  getFluidHeight (_fluid: string): number { return 0 }
  blockPosition (): BlockPos { return BlockPos.fromVec3(this._pos) }
  getBlockX (): number { return Math.floor(this._pos.x) }
  getBlockY (): number { return Math.floor(this._pos.y) }
  getBlockZ (): number { return Math.floor(this._pos.z) }
  hasEffect (effect: string): boolean { return this._effects.has(effect) }
  getEffect (effect: string): EffectInstanceLike | null {
    const amp = this._effects.get(effect)
    return amp === undefined ? null : { getAmplifier: () => amp }
  }
  getAttributeValue (attribute: string): number { return this._attributes[attribute] ?? 0 }
  getSpeed (): number { return this._speed * (this._sprinting ? 1.3 : 1) }
  getItemInHand (): ItemLike { return this.getInventory().getItem(this.getInventory().selected) }
  isHandsBusy (): boolean { return false }
  swing (): void {}
  isCreative (): boolean { return false }
  inventoryMenu = { containerId: 0 }
  containerMenu = { containerId: 0 }
  getItemBySlot (slot: EquipmentSlot): ItemLike {
    if (slot === 'mainhand') return this.getItemInHand()
    if (slot === 'offhand') return this.getInventory().offhand[0] ?? EMPTY_ITEM
    return this._equipment[slot] ?? EMPTY_ITEM
  }
}

export const WORLD_BORDER: WorldBorderLike = {
  getMinX: () => -29999984,
  getMaxX: () => 29999984,
  getMinZ: () => -29999984,
  getMaxZ: () => 29999984
}

export interface TestWorldOptions {
  minY?: number
  height?: number
  ultraWarm?: boolean
  border?: WorldBorderLike
  unloadedChunks?: boolean
}

export class TestWorld implements WorldLike {
  readonly minY: number
  readonly height: number
  private readonly states = new Map<string, BlockState>()
  private readonly ultraWarmFlag: boolean
  private readonly border: WorldBorderLike
  private readonly unloadedChunks: boolean
  private revisionValue = 0

  constructor (opts: TestWorldOptions = {}) {
    this.minY = opts.minY ?? -64
    this.height = opts.height ?? 384
    this.ultraWarmFlag = opts.ultraWarm ?? false
    this.border = opts.border ?? WORLD_BORDER
    this.unloadedChunks = opts.unloadedChunks ?? false
  }

  get revision (): number {
    return this.revisionValue
  }

  set (x: number, y: number, z: number, state: BlockState | string, props?: Record<string, string | number | boolean>): this {
    const s = typeof state === 'string' ? BlockState.fromName(state, props) : state
    this.states.set(`${x},${y},${z}`, s)
    this.revisionValue++
    return this
  }

  fill (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, state: BlockState | string): this {
    for (let x = Math.min(x1, x2); x <= Math.max(x1, x2); x++) {
      for (let y = Math.min(y1, y2); y <= Math.max(y1, y2); y++) {
        for (let z = Math.min(z1, z2); z <= Math.max(z1, z2); z++) {
          this.set(x, y, z, state)
        }
      }
    }
    return this
  }

  getState (x: number, y: number, z: number): BlockState | null {
    if (y < this.minY || y >= this.minY + this.height) return null
    return this.states.get(`${x},${y},${z}`) ?? AIR
  }

  hasChunk (_chunkX: number, _chunkZ: number): boolean {
    return !this.unloadedChunks
  }

  getBlockState (pos: BlockPos): BlockState {
    return this.getState(pos.x, pos.y, pos.z) ?? AIR
  }

  getMinY (): number { return this.minY }
  getMaxY (): number { return this.minY + this.height - 1 }
  getHeight (): number { return this.height }
  isLoaded (_x: number, _z: number): boolean { return !this.unloadedChunks }
  clip (start: Vec3, end: Vec3, options: ClipOptions): HitResult {
    return clip(this, start, end, options)
  }
  getWorldBorder (): WorldBorderLike { return this.border }
  dimensionType (): { ultraWarm (): boolean } {
    return { ultraWarm: () => this.ultraWarmFlag }
  }
}

export function fakeWorldData (opts: { dimension?: DimensionInfo } = {}): IWorldData {
  const cachedWorld: ICachedWorld = {
    getRegion: () => null,
    queueForPacking: () => {},
    isCached: () => false,
    getLocationsOf: () => [],
    reloadAllFromDisk: () => {},
    save: () => {}
  }
  const waypoints: IWaypointCollection = {
    addWaypoint: () => {},
    removeWaypoint: () => {},
    getMostRecentByTag: () => null,
    getByTag: () => new Set(),
    getAllWaypoints: () => new Set()
  }
  const wd = {
    getCachedWorld: () => cachedWorld,
    getWaypoints: () => waypoints,
    dimension: opts.dimension ?? { name: 'overworld' as const, logicalHeight: 384, minY: -64 }
  }
  return wd
}

export class TestController implements IPlayerController {
  setDestroyDelay (_delay: number): void {}
  reach = 4.5
  readonly windowClickCalls: Array<{ windowId: number, slotId: number, mouseButton: number, clickType: ClickType }> = []
  syncHeldItem (): void {}
  hasBrokenBlock (): boolean { return false }
  onPlayerDamageBlock (): boolean { return false }
  resetBlockRemoving (): void {}
  windowClick (windowId: number, slotId: number, mouseButton: number, clickType: ClickType): void {
    this.windowClickCalls.push({ windowId, slotId, mouseButton, clickType })
  }
  getGameType (): 'survival' { return 'survival' }
  processRightClickBlock (): 'SUCCESS' { return 'SUCCESS' }
  processRightClick (): 'SUCCESS' { return 'SUCCESS' }
  clickBlock (): boolean { return false }
  setHittingBlock (): void {}
  getBlockReachDistance (): number { return this.reach }
}

export interface TestContextOptions {
  world?: TestWorld
  player?: TestPlayer
  settings?: Settings
  worldData?: IWorldData
}

export class TestContext extends IPlayerContext {
  readonly _world: TestWorld
  readonly _player: TestPlayer
  readonly _settings: Settings
  readonly _worldData: IWorldData
  readonly _controller = new TestController()
  objectLook: HitResult | null = null
  bullets: never[] = []

  constructor (opts: TestContextOptions = {}) {
    super()
    this._world = opts.world ?? new TestWorld()
    this._player = opts.player ?? new TestPlayer()
    this._settings = opts.settings ?? new Settings()
    this._worldData = opts.worldData ?? fakeWorldData()
  }

  player (): PlayerLike { return this._player }
  playerController (): IPlayerController { return this._controller }
  world (): WorldLike { return this._world }
  worldData (): IWorldData { return this._worldData }
  objectMouseOver (): HitResult | null { return this.objectLook }
  viewerPos (): BetterBlockPos { return new BetterBlockPos(0, 0, 0) }
  entities (): Iterable<EntityLike> { return [] }
  settings (): Settings { return this._settings }
}

export interface TestBaritoneHooks {
  inputHandler?: IInputOverrideHandler
  lookBehavior?: ILookBehavior
  pathingBehavior?: IPathingBehavior
  inventoryBehavior?: InventoryBehavior
}

export function makeTestBaritone (ctx: TestContext, hooks: TestBaritoneHooks = {}): IBaritone {
  const inputs = new Map<Input, boolean>()
  const inputHandler: IInputOverrideHandler = hooks.inputHandler ?? {
    isInputForcedDown: (input: Input) => inputs.get(input) ?? false,
    setInputForceState: (input: Input, forced: boolean) => { inputs.set(input, forced) },
    clearAllKeys: () => { inputs.clear() }
  } as unknown as IInputOverrideHandler
  const lookTargets: { rotation: Rotation; blockInteract: boolean }[] = []
  const aim: IAimProcessor = {
    peekRotation: (r: Rotation) => r,
    fork: () => {
      const child = {
        peekRotation: (r: Rotation) => r,
        tick: () => {},
        advance: () => {},
        nextRotation: (r: Rotation) => r,
        fork: () => child
      }
      return child
    }
  }
  const lookBehavior: ILookBehavior = hooks.lookBehavior ?? {
    updateTarget: (rotation: Rotation, blockInteract: boolean) => { lookTargets.push({ rotation, blockInteract }) },
    getAimProcessor: () => aim
  } as unknown as ILookBehavior
  const pathingBehavior: IPathingBehavior = hooks.pathingBehavior ?? {
    getCurrent: () => null,
    pathStart: () => ctx.playerFeet(),
    isPathing: () => false,
    getGoal: () => null,
    getInProgress: () => null,
    getNext: () => null,
    estimatedTicksToGoal: () => null,
    cancelEverything: () => false,
    forceCancel: () => {}
  } as unknown as IPathingBehavior
  const logs: string[] = []
  let inventoryBehavior: InventoryBehavior | null = null
  const baritone = {
    settings: () => ctx.settings(),
    getPlayerContext: () => ctx,
    getInputOverrideHandler: () => inputHandler,
    getLookBehavior: () => lookBehavior,
    getPathingBehavior: () => pathingBehavior,
    getInventoryBehavior: () => inventoryBehavior!,
    logDirect: (m: string) => logs.push(m),
    logNotification: (m: string) => logs.push(m),
    logDebug: (m: string) => logs.push(m),
    _logs: logs,
    _lookTargets: lookTargets,
    _inputs: inputs
  }
  const instance = baritone as unknown as IBaritone
  inventoryBehavior = hooks.inventoryBehavior ?? new InventoryBehavior(instance)
  return instance
}
