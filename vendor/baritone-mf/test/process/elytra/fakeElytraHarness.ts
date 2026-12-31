// Shared fakes for ElytraProcess / ElytraBehavior / ElytraCommand tests.
import { Vec3 } from 'vec3'
import { Settings } from '../../../src/api/Settings'
import { IPlayerContext } from '../../../src/api/utils/IPlayerContext'
import { AABB } from '../../../src/api/utils/AABB'
import { BetterBlockPos } from '../../../src/api/utils/BetterBlockPos'
import { BlockPos } from '../../../src/api/utils/BlockPos'
import { Rotation } from '../../../src/api/utils/Rotation'
import { MissHitResult, type HitResult } from '../../../src/api/utils/HitResult'
import { BlockState } from '../../../src/utils/BlockState'
import { NETHER, type DimensionInfo } from '../../../src/cache/DimensionInfo'
import { IPathingBehavior } from '../../../src/api/behavior/IPathingBehavior'
import type { ILookBehavior } from '../../../src/api/behavior/ILookBehavior'
import type { IAimProcessor } from '../../../src/api/behavior/look/IAimProcessor'
import type { ITickableAimProcessor } from '../../../src/api/behavior/look/ITickableAimProcessor'
import type { IInputOverrideHandler } from '../../../src/api/utils/IInputOverrideHandler'
import type { IPlayerController } from '../../../src/api/utils/IPlayerController'
import type { PlayerLike, ItemLike, EquipmentSlot } from '../../../src/api/utils/PlayerLike'
import type { WorldLike } from '../../../src/api/utils/WorldLike'
import type { IWorldData } from '../../../src/api/cache/IWorldData'
import type { ICachedWorld } from '../../../src/api/cache/ICachedWorld'
import type { IWaypointCollection } from '../../../src/api/cache/IWaypointCollection'
import type { IBaritone } from '../../../src/api/IBaritone'
import type { ICustomGoalProcess } from '../../../src/api/process/ICustomGoalProcess'
import type { IWorldProvider } from '../../../src/api/cache/IWorldProvider'
import type { IPathingControlManager } from '../../../src/api/pathing/calc/IPathingControlManager'
import type { IBaritoneProcess } from '../../../src/api/process/IBaritoneProcess'
import type { Goal } from '../../../src/api/pathing/goals/Goal'
import type { IPathExecutor } from '../../../src/api/pathing/path/IPathExecutor'
import type { IEventBus } from '../../../src/api/event/listener/IEventBus'
import type { IGameEventListener } from '../../../src/api/event/listener/IGameEventListener'
import type { ChunkSnapshot } from '../../../src/utils/WorldView'
import { Input } from '../../../src/api/utils/input/Input'
import type { IElytraProcess } from '../../../src/api/process/IElytraProcess'
import type { EntityLike } from '../../../src/api/utils/EntityLike'
import { ElytraProcess } from '../../../src/process/ElytraProcess'
import type { ElytraProcessOptions } from '../../../src/process/ElytraProcess'

export const AIR = BlockState.fromName('air')
export const STONE = BlockState.fromName('stone')
export const NETHERRACK = BlockState.fromName('netherrack')

export function makeItem (
  name: string,
  options: {
    count?: number
    maxDamage?: number
    damage?: number
    component?: unknown
    components?: Record<string, unknown>
  } = {}
): ItemLike {
  const count = options.count ?? 1
  const components = options.components ?? (options.component === undefined ? undefined : { fireworks: options.component })
  return {
    type: 0,
    name,
    count,
    enchantments: [],
    isEmpty: () => count <= 0,
    getDamageValue: () => options.damage ?? 0,
    getMaxDamage: () => options.maxDamage ?? 0,
    ...(components === undefined ? {} : {
      getComponent: (componentName: string) => components[componentName]
    })
  }
}

export const EMPTY_ITEM = makeItem('air', { count: 0 })

export class TestWorld implements WorldLike {
  readonly minY = 0
  readonly height = 256
  readonly dimensionInfo: DimensionInfo
  readonly chunks = new Map<string, ChunkSnapshot>()
  private readonly overrides = new Map<string, BlockState>()

  constructor (dimensionInfo: DimensionInfo = NETHER, height?: number) {
    this.dimensionInfo = dimensionInfo
    if (height !== undefined) {
      (this as { height: number }).height = height
    }
  }

  loadChunk (chunkX: number, chunkZ: number): ChunkSnapshot {
    const key = `${chunkX},${chunkZ}`
    let snapshot = this.chunks.get(key)
    if (snapshot === undefined) {
      snapshot = {
        chunkX,
        chunkZ,
        minY: this.minY,
        height: this.height,
        states: new Uint16Array(this.height * 256).fill(AIR.stateId)
      }
      this.chunks.set(key, snapshot)
    }
    return snapshot
  }

  setBlock (x: number, y: number, z: number, state: BlockState): void {
    const chunk = this.chunks.get(`${x >> 4},${z >> 4}`)
    if (chunk !== undefined) {
      const relY = y - chunk.minY
      if (relY >= 0 && relY < chunk.height) {
        chunk.states[(relY * 256) + ((z & 15) * 16) + (x & 15)] = state.stateId
      }
    }
    this.overrides.set(`${x},${y},${z}`, state)
  }

  fillFloor (y: number, state: BlockState = NETHERRACK): void {
    for (const chunk of this.chunks.values()) {
      for (let x = 0; x < 16; x++) {
        for (let z = 0; z < 16; z++) {
          this.setBlock((chunk.chunkX << 4) + x, y, (chunk.chunkZ << 4) + z, state)
        }
      }
    }
  }

  getState (x: number, y: number, z: number): BlockState | null {
    const override = this.overrides.get(`${x},${y},${z}`)
    if (override !== undefined) return override
    const chunk = this.chunks.get(`${x >> 4},${z >> 4}`)
    if (chunk === undefined) return null
    const relY = y - chunk.minY
    if (relY < 0 || relY >= chunk.height) return null
    return BlockState.fromStateId(chunk.states[(relY * 256) + ((z & 15) * 16) + (x & 15)]!)
  }

  hasChunk (chunkX: number, chunkZ: number): boolean {
    return this.chunks.has(`${chunkX},${chunkZ}`)
  }

  getBlockState (pos: BlockPos): BlockState {
    const override = this.overrides.get(`${pos.x},${pos.y},${pos.z}`)
    if (override !== undefined) return override
    return this.getState(pos.x, pos.y, pos.z) ?? AIR
  }

  getMinY (): number { return this.minY }
  getMaxY (): number { return this.minY + this.height - 1 }
  getHeight (): number { return this.height }
  isLoaded (x: number, z: number): boolean { return this.hasChunk(x >> 4, z >> 4) }
  clip (): HitResult { return new MissHitResult() }

  getChunk (chunkX: number, chunkZ: number): ChunkSnapshot | null {
    return this.chunks.get(`${chunkX},${chunkZ}`) ?? null
  }

  getChunkSource (): { getChunk(x: number, z: number): ChunkSnapshot | null } {
    return { getChunk: (x, z) => this.getChunk(x, z) }
  }
}

export function makeWorldData (world: TestWorld, directory = '/nonexistent-baritone-elytra-test/the_nether_128'): IWorldData {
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
  return {
    dimension: world.dimensionInfo,
    directory,
    getCachedWorld: () => cachedWorld,
    getWaypoints: () => waypoints
  } as unknown as IWorldData
}

export class TestPlayer implements PlayerLike {
  pos = new Vec3(0.5, 64, 0.5)
  vel = new Vec3(0, 0, 0)
  yaw = 0
  pitch = 0
  yRotO = 0
  xRotO = 0
  onGroundFlag = false
  fallFlying = false
  inLavaFlag = false
  horizontalCollision = false
  verticalCollision = false
  entityId = 1
  items: ItemLike[] = Array.from({ length: 36 }, () => EMPTY_ITEM)
  offhand: ItemLike[] = [EMPTY_ITEM]
  selected = 0
  chest: ItemLike = EMPTY_ITEM
  inventoryMenu = { containerId: 0 }
  containerMenu = { containerId: 0 }

  getId (): number { return this.entityId }
  position (): Vec3 { return this.pos }
  getX (): number { return this.pos.x }
  getY (): number { return this.pos.y }
  getZ (): number { return this.pos.z }
  getDeltaMovement (): Vec3 { return this.vel }
  onGround (): boolean { return this.onGroundFlag }
  isInWater (): boolean { return false }
  isInLava (): boolean { return this.inLavaFlag }
  isSwimming (): boolean { return false }
  isUnderWater (): boolean { return false }
  isFallFlying (): boolean { return this.fallFlying }
  isCrouching (): boolean { return false }
  isSprinting (): boolean { return false }
  setSprinting (_sprinting: boolean): void {}
  getYRot (): number { return this.yaw }
  getXRot (): number { return this.pitch }
  setYRot (yRot: number): void { this.yaw = yRot }
  setXRot (xRot: number): void { this.pitch = xRot }
  getEyeHeight (_pose?: string): number { return 1.62 }
  getEyePosition (_partialTicks?: number): Vec3 { return new Vec3(this.pos.x, this.pos.y + 1.62, this.pos.z) }
  getFoodData (): { getFoodLevel(): number } { return { getFoodLevel: () => 20 } }
  getAirSupply (): number { return 300 }
  getMaxAirSupply (): number { return 300 }
  getAbilities (): { flying: boolean } { return { flying: false } }
  getInventory () {
    const self = this
    return {
      get items () { return self.items },
      get selected () { return self.selected },
      set selected (value: number) { self.selected = value },
      get offhand () { return self.offhand },
      getItem: (slot: number) => self.items[slot] ?? EMPTY_ITEM
    }
  }

  onClimbable (): boolean { return false }
  isInWall (): boolean { return false }
  getBoundingBox (): AABB {
    return new AABB(this.pos.x - 0.3, this.pos.y, this.pos.z - 0.3, this.pos.x + 0.3, this.pos.y + 1.8, this.pos.z + 0.3)
  }

  getFluidHeight (_fluid: string): number { return 0 }
  blockPosition (): BlockPos { return BlockPos.fromVec3(this.pos) }
  getBlockX (): number { return Math.floor(this.pos.x) }
  getBlockY (): number { return Math.floor(this.pos.y) }
  getBlockZ (): number { return Math.floor(this.pos.z) }
  hasEffect (_effect: string): boolean { return false }
  getEffect (_effect: string): null { return null }
  getAttributeValue (_attribute: string): number { return 0 }
  getSpeed (): number { return 0.1 }
  getItemInHand (): ItemLike { return this.items[this.selected] ?? EMPTY_ITEM }
  getItemBySlot (slot: EquipmentSlot): ItemLike {
    return slot === 'chest' ? this.chest : EMPTY_ITEM
  }

  isHandsBusy (): boolean { return false }
  swing (): void {}
  isCreative (): boolean { return false }
}

export class TestController implements IPlayerController {
  windowClicks: Array<{ windowId: number; slotId: number; button: number; clickType: string }> = []
  rightClicks: Array<{ hand: string }> = []

  syncHeldItem (): void {}
  hasBrokenBlock (): boolean { return false }
  onPlayerDamageBlock (): boolean { return false }
  resetBlockRemoving (): void {}
  windowClick (windowId: number, slotId: number, mouseButton: number, clickType: string): void {
    this.windowClicks.push({ windowId, slotId, button: mouseButton, clickType })
  }

  getGameType (): 'survival' { return 'survival' }
  processRightClickBlock (): 'SUCCESS' { return 'SUCCESS' }
  processRightClick (_player: PlayerLike, _world: WorldLike, hand: string): 'SUCCESS' {
    this.rightClicks.push({ hand })
    return 'SUCCESS'
  }

  clickBlock (): boolean { return false }
  setHittingBlock (_hitting: boolean): void {}
  setDestroyDelay (_delay: number): void {}
  getBlockReachDistance (): number { return 4.5 }
}

class TestAimProcessor implements ITickableAimProcessor {
  peekRotation (rotation: Rotation): Rotation { return rotation }
  fork (): ITickableAimProcessor { return new TestAimProcessor() }
  tick (): void {}
  advance (_ticks: number): void {}
  nextRotation (rotation: Rotation): Rotation { return rotation }
}

export class TestLookBehavior {
  targets: Rotation[] = []
  readonly aimProcessor = new TestAimProcessor()

  updateTarget (rotation: Rotation, _blockInteract: boolean): void {
    this.targets.push(rotation)
  }

  getAimProcessor (): IAimProcessor {
    return this.aimProcessor
  }
}

export class TestPathingBehavior extends IPathingBehavior {
  current: IPathExecutor | null = null
  segmentCancelCalls = 0

  estimatedTicksToGoal (): number | null { return null }
  getGoal (): Goal | null { return null }
  isPathing (): boolean { return this.current !== null }
  cancelEverything (): boolean { return true }
  forceCancel (): void {}
  getInProgress (): null { return null }
  getCurrent (): IPathExecutor | null { return this.current }
  getNext (): null { return null }
  pathStart (): BetterBlockPos { return new BetterBlockPos(0, 0, 0) }
  secretInternalSegmentCancel (): void { this.segmentCancelCalls++ }
}

export class TestInputOverrideHandler {
  forced = new Map<Input, boolean>()
  clearCalls = 0

  isInputForcedDown (input: Input): boolean { return this.forced.get(input) ?? false }
  setInputForceState (input: Input, forced: boolean): void { this.forced.set(input, forced) }
  clearAllKeys (): void { this.clearCalls++; this.forced.clear() }
}

export class TestEventBus implements IEventBus {
  listeners: IGameEventListener[] = []
  registerEventListener (listener: IGameEventListener): void {
    this.listeners.push(listener)
  }
}

export class TestControlManager implements IPathingControlManager {
  inControl: IBaritoneProcess | null = null
  registerProcess (_process: IBaritoneProcess): void {}
  mostRecentInControl (): IBaritoneProcess | null { return this.inControl }
  mostRecentCommand (): null { return null }
}

export class TestCustomGoalProcess {
  recentGoal: Goal | null = null
  goal: Goal | null = null
  setGoalCalls: Array<Goal | null> = []
  pathCalls = 0

  mostRecentGoal (): Goal | null { return this.recentGoal }
  getGoal (): Goal | null { return this.goal }
  setGoal (goal: Goal | null): void { this.goal = goal; this.recentGoal = goal; this.setGoalCalls.push(goal) }
  setGoalAndPath (goal: Goal | null): void { this.setGoal(goal); this.path() }
  path (): void { this.pathCalls++ }
  isActive (): boolean { return false }
  onTick (): null { return null }
  isTemporary (): boolean { return false }
  onLostControl (): void {}
  priority (): number { return -1 }
  displayName (): string { return 'INACTIVE' }
  displayName0 (): string { return 'Custom Goal' }
}

export class TestWorldProvider implements IWorldProvider {
  worldData: IWorldData | null
  constructor (worldData: IWorldData | null) {
    this.worldData = worldData
  }

  getCurrentWorld (): IWorldData | null { return this.worldData }
  ifWorldLoaded (callback: (worldData: IWorldData) => void): void {
    if (this.worldData !== null) callback(this.worldData)
  }
}

export interface TestBaritone extends IBaritone {
  logs: Array<{ type: string; message: string; color?: unknown }>
  settingsState: Settings
  playerContext: TestContext
  world: TestWorld
  worldData: IWorldData
  player: TestPlayer
  controller: TestController
  look: TestLookBehavior
  pathing: TestPathingBehavior
  input: TestInputOverrideHandler
  eventBus: TestEventBus
  control: TestControlManager
  customGoal: TestCustomGoalProcess
  elytra: IElytraProcess | null
  throwaways: string[]
  serverIp: string | null
  entityList: EntityLike[]
}

export class TestContext extends IPlayerContext {
  private readonly host: TestBaritone

  constructor (host: TestBaritone) {
    super()
    this.host = host
  }

  player (): TestPlayer { return this.host.player }
  playerController (): TestController { return this.host.controller }
  world (): TestWorld { return this.host.world }
  worldData (): IWorldData { return this.host.worldData }
  objectMouseOver (): HitResult | null { return null }
  viewerPos (): BetterBlockPos { return this.playerFeet() }
  entities (): Iterable<EntityLike> { return this.host.entityList }
  settings (): Settings { return this.host.settingsState }
  aimProcessor (): IAimProcessor { return this.host.look.getAimProcessor() }
  currentServerIp (): string | null { return this.host.serverIp }
}

export function makeHarness (options: { dimension?: DimensionInfo; settings?: Settings } = {}) {
  const settings = options.settings ?? new Settings()
  const world = new TestWorld(options.dimension ?? NETHER)
  const worldData = makeWorldData(world)
  const player = new TestPlayer()
  const controller = new TestController()
  const look = new TestLookBehavior()
  const pathing = new TestPathingBehavior()
  const input = new TestInputOverrideHandler()
  const eventBus = new TestEventBus()
  const control = new TestControlManager()
  const customGoal = new TestCustomGoalProcess()
  const throwaways: string[] = []

  const host = {
    logs: [] as Array<{ type: string; message: string; color?: unknown }>,
    settingsState: settings,
    world,
    worldData,
    player,
    controller,
    look,
    pathing,
    input,
    eventBus,
    control,
    customGoal,
    elytra: null as IElytraProcess | null,
    throwaways,
    serverIp: null as string | null,
    entityList: [] as EntityLike[],
    playerContext: null as unknown as TestContext,
    settings: () => settings,
    getPlayerContext: () => host.playerContext as unknown as IPlayerContext,
    getPathingBehavior: () => pathing,
    getLookBehavior: () => look as unknown as ILookBehavior,
    getCustomGoalProcess: () => customGoal as unknown as ICustomGoalProcess,
    getWorldProvider: () => new TestWorldProvider(worldData),
    getPathingControlManager: () => control,
    getInputOverrideHandler: () => input as unknown as IInputOverrideHandler,
    getGameEventHandler: () => eventBus,
    getInventoryBehavior: () => ({
      hasGenericThrowaway: () => false,
      throwaway: (_select: boolean, desired: (stack: ItemLike) => boolean) => {
        for (let i = 0; i < 36; i++) {
          const stack = player.items[i]
          if (stack !== undefined && !stack.isEmpty() && desired(stack)) {
            player.selected = i
            throwaways.push(stack.name)
            return true
          }
        }
        return false
      }
    }),
    getElytraProcess: () => host.elytra as IElytraProcess,
    logDirect: (message: string, color?: unknown) => { host.logs.push({ type: 'direct', message, color }) },
    logNotification: (message: string, error?: boolean) => { host.logs.push({ type: error ? 'notification-error' : 'notification', message }) },
    logDebug: (message: string) => { host.logs.push({ type: 'debug', message }) }
  } as unknown as TestBaritone
  const ctx = new TestContext(host)
  host.playerContext = ctx
  return { host, baritone: host, ctx, settings, world, worldData, player, controller, look, pathing, input, eventBus, control, customGoal, throwaways, entityList: host.entityList }
}

export function createProcessIn (
  harness: ReturnType<typeof makeHarness>,
  options: ElytraProcessOptions = {}
): ElytraProcess {
  const process = ElytraProcess.create(harness.baritone, options) as ElytraProcess
  harness.host.elytra = process
  return process
}

export async function waitFor (condition: () => boolean, maxSteps = 100): Promise<void> {
  for (let i = 0; i < maxSteps; i++) {
    if (condition()) return
    await new Promise(resolve => setImmediate(resolve))
  }
  if (!condition()) {
    throw new Error('waitFor timed out')
  }
}
