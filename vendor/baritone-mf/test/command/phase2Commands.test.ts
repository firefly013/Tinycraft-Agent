import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { BlockStateInterface } from '../../src/utils/BlockStateInterface'
import type { IFollowProcess } from '../../src/api/process/IFollowProcess'
import type { IFarmProcess } from '../../src/api/process/IFarmProcess'
import type { IExploreProcess } from '../../src/api/process/IExploreProcess'
import type { IMineProcess } from '../../src/api/process/IMineProcess'
import { SelectionManager } from '../../src/selection/SelectionManager'
import type { ISelectionManager } from '../../src/api/selection/ISelectionManager'
import type { IGetToBlockProcess } from '../../src/api/process/IGetToBlockProcess'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Settings } from '../../src/api/Settings'
import type { IBaritoneCommandHost } from '../../src/api/command/IBaritoneCommandHost'
import type {
  HostExploreProcess,
  HostFarmProcess,
  HostFollowProcess,
  HostMineProcess
} from '../../src/api/command/HostProcesses'
import { ChatFormatting } from '../../src/api/command/ChatFormatting'
import type { ICommandManager } from '../../src/api/command/ICommandManager'
import type { IArgConsumer } from '../../src/api/command/argument/IArgConsumer'
import { ArgType } from '../../src/api/command/argparser/ArgType'
import { IPathingBehavior } from '../../src/api/behavior/IPathingBehavior'
import type { IPathExecutor } from '../../src/api/pathing/path/IPathExecutor'
import type { IPathFinder } from '../../src/api/pathing/calc/IPathFinder'
import type { IPathingControlManager } from '../../src/api/pathing/calc/IPathingControlManager'
import type { ICustomGoalProcess } from '../../src/api/process/ICustomGoalProcess'
import { DEFAULT_PRIORITY, type IBaritoneProcess } from '../../src/api/process/IBaritoneProcess'
import { PathingCommand } from '../../src/api/process/PathingCommand'
import type { Goal } from '../../src/api/pathing/goals/Goal'
import { GoalBlock, GoalXZ } from '../../src/api/pathing/goals'
import type { IInputOverrideHandler } from '../../src/api/utils/IInputOverrideHandler'
import type { IWorldProvider } from '../../src/api/cache/IWorldProvider'
import type { IWorldData } from '../../src/api/cache/IWorldData'
import type { ICachedWorld } from '../../src/api/cache/ICachedWorld'
import type { IWaypointCollection } from '../../src/api/cache/IWaypointCollection'
import type { IWaypoint } from '../../src/api/cache/IWaypoint'
import { WaypointTag } from '../../src/api/cache/IWaypoint'
import { Waypoint } from '../../src/api/cache/Waypoint'
import type { IEventBus } from '../../src/api/event/listener/IEventBus'
import { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { Rotation } from '../../src/api/utils/Rotation'
import type { EntityLike } from '../../src/api/utils/EntityLike'
import type { ItemLike, PlayerLike } from '../../src/api/utils/PlayerLike'
import { Vec3 } from 'vec3'
import { BlockOptionalMetaLookup } from '../../src/api/utils/BlockOptionalMetaLookup'
import { SettingsUtil, SETTINGS_DEFAULT_NAME } from '../../src/api/utils/SettingsUtil'
import { CommandManager } from '../../src/command/manager/CommandManager'
import { BlacklistCommand } from '../../src/command/defaults/BlacklistCommand'
import { ClickCommand } from '../../src/command/defaults/ClickCommand'
import { ComeCommand } from '../../src/command/defaults/ComeCommand'
import { ExploreCommand } from '../../src/command/defaults/ExploreCommand'
import { ExploreFilterCommand } from '../../src/command/defaults/ExploreFilterCommand'
import { FarmCommand } from '../../src/command/defaults/FarmCommand'
import { FindCommand } from '../../src/command/defaults/FindCommand'
import { FollowCommand, NoEntitiesException } from '../../src/command/defaults/FollowCommand'
import { MineCommand } from '../../src/command/defaults/MineCommand'
import { PickupCommand } from '../../src/command/defaults/PickupCommand'
import { ThisWayCommand } from '../../src/command/defaults/ThisWayCommand'

function emptyCachedWorld (): ICachedWorld {
  return {
    getRegion: () => null,
    queueForPacking: () => {},
    isCached: () => false,
    getLocationsOf: () => [],
    reloadAllFromDisk: () => {},
    save: () => {}
  }
}

class FakePlayerContext extends IPlayerContext {
  feet = new BetterBlockPos(10, 64, -3)
  viewer = new BetterBlockPos(10, 64, -3)
  yaw = 0
  headYaw: number | undefined
  entityList: EntityLike[] = []
  worldDataValue: IWorldData = {
    getCachedWorld: emptyCachedWorld,
    getWaypoints: () => new FakeWaypointCollection()
  }

  override playerFeet (): BetterBlockPos {
    return this.feet
  }

  override viewerPos (): BetterBlockPos {
    return this.viewer
  }

  player (): PlayerLike {
    const pos = new Vec3(this.feet.x, this.feet.y, this.feet.z)
    return {
      position: () => pos,
      getYRot: () => this.yaw,
      getYHeadRot: () => this.headYaw ?? this.yaw,
      getEyeHeight: () => 1.62,
      getEyePosition: () => pos
    } as unknown as PlayerLike
  }

  playerController (): never {
    throw new Error('unused')
  }

  world (): never {
    throw new Error('unused')
  }

  worldData (): IWorldData {
    return this.worldDataValue
  }

  objectMouseOver (): null {
    return null
  }

  entities (): Iterable<EntityLike> {
    return this.entityList
  }
}

class FakePathingBehavior extends IPathingBehavior {
  override ticksRemainingInSegment (): number | null {
    return null
  }

  estimatedTicksToGoal (): number | null {
    return null
  }

  getGoal (): Goal | null {
    return null
  }

  isPathing (): boolean {
    return false
  }

  cancelEverything (): boolean {
    return true
  }

  forceCancel (): void {}

  getInProgress (): IPathFinder | null {
    return null
  }

  getCurrent (): IPathExecutor | null {
    return null
  }

  getNext (): IPathExecutor | null {
    return null
  }

  pathStart (): BetterBlockPos {
    return new BetterBlockPos(0, 64, 0)
  }
}

class FakeCustomGoalProcess implements ICustomGoalProcess {
  goal: Goal | null = null
  recentGoal: Goal | null = null
  setGoalCalls: Array<Goal | null> = []
  setGoalAndPathCalls: Array<Goal | null> = []

  setGoal (goal: Goal | null): void {
    this.goal = goal
    this.recentGoal = goal
    this.setGoalCalls.push(goal)
  }

  path (): void {}

  getGoal (): Goal | null {
    return this.goal
  }

  mostRecentGoal (): Goal | null {
    return this.recentGoal
  }

  setGoalAndPath (goal: Goal | null): void {
    this.setGoalAndPathCalls.push(goal)
    this.setGoal(goal)
  }

  isActive (): boolean {
    return false
  }

  onTick (_calcFailed: boolean, _isSafeToCancel: boolean): PathingCommand | null {
    return null
  }

  isTemporary (): boolean {
    return false
  }

  onLostControl (): void {}

  priority (): number {
    return DEFAULT_PRIORITY
  }

  displayName (): string {
    return 'INACTIVE'
  }

  displayName0 (): string {
    return 'Fake Custom Goal'
  }
}

class FakeControlManager implements IPathingControlManager {
  processes: IBaritoneProcess[] = []
  inControl: IBaritoneProcess | null = null
  command: PathingCommand | null = null

  registerProcess (process: IBaritoneProcess): void {
    this.processes.push(process)
  }

  mostRecentInControl (): IBaritoneProcess | null {
    return this.inControl
  }

  mostRecentCommand (): PathingCommand | null {
    return this.command
  }
}

class FakeWaypointCollection implements IWaypointCollection {
  waypoints: IWaypoint[] = []

  addWaypoint (waypoint: IWaypoint): void {
    this.waypoints.push(waypoint)
  }

  removeWaypoint (waypoint: IWaypoint): void {
    this.waypoints = this.waypoints.filter(candidate => candidate !== waypoint)
  }

  getMostRecentByTag (tag: WaypointTag): IWaypoint | null {
    const matches = [...this.getByTag(tag)].sort((a, b) => b.getCreationTimestamp() - a.getCreationTimestamp())
    return matches[0] ?? null
  }

  getByTag (tag: WaypointTag): Set<IWaypoint> {
    return new Set(this.waypoints.filter(waypoint => waypoint.getTag() === tag))
  }

  getAllWaypoints (): Set<IWaypoint> {
    return new Set(this.waypoints)
  }
}

class FakeWorldData implements IWorldData {
  readonly waypoints = new FakeWaypointCollection()
  readonly locationCalls: Array<{
    block: string
    maximum: number
    centerX: number
    centerZ: number
    maxRegionDistanceSq: number
  }> = []
  locationsByBlock = new Map<string, BlockPos[]>()

  getCachedWorld (): ICachedWorld {
    return {
      getRegion: () => null,
      queueForPacking: () => {},
      isCached: () => false,
      getLocationsOf: (block, maximum, centerX, centerZ, maxRegionDistanceSq) => {
        this.locationCalls.push({ block, maximum, centerX, centerZ, maxRegionDistanceSq })
        return this.locationsByBlock.get(block) ?? []
      },
      reloadAllFromDisk: () => {},
      save: () => {}
    }
  }

  getWaypoints (): IWaypointCollection {
    return this.waypoints
  }
}

class FakeHost implements IBaritoneCommandHost {
  bsi: BlockStateInterface | null = null
  readonly settingsState = new Settings()
  readonly playerContext = new FakePlayerContext()
  readonly pathingBehavior = new FakePathingBehavior()
  readonly customGoalProcess = new FakeCustomGoalProcess()
  readonly controlManager = new FakeControlManager()
  readonly worldData = new FakeWorldData()
  readonly clearAllKeys = vi.fn()
  readonly logs: Array<{ message: string, color: ChatFormatting | undefined }> = []
  readonly notifications: Array<{ message: string, error: boolean }> = []
  readonly saveCalls: string[] = []
  readonly repackCalls: IPlayerContext[] = []
  openClickCalls = 0
  openClick?: () => void
  gameDirectoryValue: string | undefined
  commandManager: CommandManager | undefined

  getToBlockProcessProvider?: () => {
    getToBlock(block: unknown): void
    isActive(): boolean
    blacklistClosest(): boolean
  } | undefined
  mineProcessProvider?: () => HostMineProcess | undefined
  followProcessProvider?: () => HostFollowProcess | undefined
  farmProcessProvider?: () => HostFarmProcess | undefined
  exploreProcessProvider?: () => HostExploreProcess | undefined

  getMineProcess (): IMineProcess {
    return this.mineProcessProvider?.() as unknown as IMineProcess
  }

  getFollowProcess (): IFollowProcess {
    return this.followProcessProvider?.() as unknown as IFollowProcess
  }

  getFarmProcess (): IFarmProcess {
    return this.farmProcessProvider?.() as unknown as IFarmProcess
  }

  getExploreProcess (): IExploreProcess {
    return this.exploreProcessProvider?.() as unknown as IExploreProcess
  }
  getGameDirectory?: () => string | undefined
  getWorldScanner?: () => { repack(ctx: IPlayerContext): number }

  getGetToBlockProcess (): IGetToBlockProcess {
    // Commands consume getToBlock/isActive/blacklistClosest; the fake exposes only that subset.
    return this.getToBlockProcessProvider?.() as unknown as IGetToBlockProcess
  }

  readonly selectionManager = new SelectionManager()

  getBuilderProcess (): never {
    throw new Error('unused')
  }

  getElytraProcess (): never {
    throw new Error('unused')
  }

  getSelectionManager (): ISelectionManager {
    return this.selectionManager
  }

  constructor (readonly settingsDir: string) {
    this.playerContext.worldDataValue = this.worldData
    this.getGameDirectory = () => this.gameDirectoryValue
    this.getWorldScanner = () => ({
      repack: ctx => {
        this.repackCalls.push(ctx)
        return 1
      }
    })
    this.openClick = () => {
      this.openClickCalls++
    }
  }

  getCommandManager (): ICommandManager {
    if (this.commandManager === undefined) {
      throw new Error('CommandManager not assigned yet')
    }
    return this.commandManager
  }

  getPathingBehavior (): IPathingBehavior {
    return this.pathingBehavior
  }

  getLookBehavior (): never {
    throw new Error('unused')
  }

  getCustomGoalProcess (): ICustomGoalProcess {
    return this.customGoalProcess
  }

  getWorldProvider (): IWorldProvider {
    return {
      getCurrentWorld: () => this.worldData,
      ifWorldLoaded: callback => callback(this.worldData)
    }
  }

  getPathingControlManager (): IPathingControlManager {
    return this.controlManager
  }

  getInputOverrideHandler (): IInputOverrideHandler {
    return { clearAllKeys: this.clearAllKeys } as unknown as IInputOverrideHandler
  }

  getPlayerContext (): IPlayerContext {
    return this.playerContext
  }

  getGameEventHandler (): IEventBus {
    return {} as unknown as IEventBus
  }

  settings (): Settings {
    return this.settingsState
  }

  logDirect (message: string, color?: ChatFormatting): void {
    this.logs.push({ message, color })
  }

  logNotification (message: string, error = false): void {
    this.notifications.push({ message, error })
  }

  logDebug (_message: string): void {}

  settingsFile (name = SETTINGS_DEFAULT_NAME): string {
    return join(this.settingsDir, name)
  }

  saveSettings (): void {
    this.saveCalls.push(this.settingsFile())
    SettingsUtil.save(this.settingsState, this.settingsFile(), msg => this.logDirect(msg, ChatFormatting.GRAY))
  }
}

class FakeMineProcess implements HostMineProcess {
  readonly mineCalls: Array<{ quantity: number, filter: BlockOptionalMetaLookup }> = []
  mineByNameCalls = 0
  cancelCalls = 0

  mine (quantity: number, filter: BlockOptionalMetaLookup): void {
    this.mineCalls.push({ quantity, filter })
  }

  mineByName (_quantity: number, ..._blocks: string[]): void {
    this.mineByNameCalls++
  }

  cancel (): void {
    this.cancelCalls++
  }
}

class FakeExploreProcess implements HostExploreProcess {
  readonly exploreCalls: Array<[number, number]> = []
  readonly applyCalls: Array<{ path: string, invert: boolean }> = []
  parseJson = false
  filter: unknown = null
  failWith: unknown = null

  explore (centerX: number, centerZ: number): void {
    this.exploreCalls.push([centerX, centerZ])
  }

  applyJsonFilter (path: string, invert: boolean): void {
    this.applyCalls.push({ path, invert })
    if (this.failWith !== null) {
      throw this.failWith
    }
    if (this.parseJson) {
      const raw = readFileSync(path, 'utf8')
      this.filter = JSON.parse(raw)
    }
  }
}

class FakeFollowProcess implements HostFollowProcess {
  readonly followFilters: Array<(entity: EntityLike) => boolean> = []
  readonly pickupFilters: Array<(stack: ItemLike) => boolean> = []
  followingValue: EntityLike[] | null = null
  currentFilterValue: ((entity: EntityLike) => boolean) | null = null
  cancelCalls = 0

  follow (filter: (entity: EntityLike) => boolean): void {
    this.followFilters.push(filter)
  }

  pickup (filter: (stack: ItemLike) => boolean): void {
    this.pickupFilters.push(filter)
  }

  following (): EntityLike[] | null {
    return this.followingValue
  }

  currentFilter (): ((entity: EntityLike) => boolean) | null {
    return this.currentFilterValue
  }

  cancel (): void {
    this.cancelCalls++
  }
}

class FakeFarmProcess implements HostFarmProcess {
  readonly farmCalls: Array<{ range: number, pos: BlockPos | null }> = []

  farm (range: number, pos: BlockPos | null): void {
    this.farmCalls.push({ range, pos })
  }
}

class FakeGetToBlockProcess {
  active = true
  blacklistResult = true
  blacklistCalls = 0
  readonly getToBlockCalls: unknown[] = []

  getToBlock (block: unknown): void {
    this.getToBlockCalls.push(block)
  }

  isActive (): boolean {
    return this.active
  }

  blacklistClosest (): boolean {
    this.blacklistCalls++
    return this.blacklistResult
  }
}

function fakeEntity (opts: {
  name?: string
  type?: string
  living?: boolean
  display?: string
  id?: number
}): EntityLike {
  const display = opts.display ?? opts.name ?? 'entity'
  return {
    getName: () => opts.name ?? '',
    getType: opts.type === undefined ? undefined : () => opts.type!,
    isLiving: opts.living === undefined ? undefined : () => opts.living!,
    getId: opts.id === undefined ? undefined : () => opts.id!,
    equals: opts.id === undefined
      ? undefined
      : (other: unknown) => (other as { getId?: () => number } | null | undefined)?.getId?.() === opts.id,
    toString: () => display
  } as unknown as EntityLike
}

function itemStack (name: string): ItemLike {
  return {
    type: 0,
    name,
    count: 1,
    isEmpty: () => false
  }
}

let dirs: string[] = []

afterEach(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true })
  }
  dirs = []
})

function setup (): {
  host: FakeHost
  manager: CommandManager
  dir: string
  mine: FakeMineProcess
  explore: FakeExploreProcess
  follow: FakeFollowProcess
  farm: FakeFarmProcess
  getToBlock: FakeGetToBlockProcess
} {
  const dir = mkdtempSync(join(tmpdir(), 'baritone-p2d-'))
  dirs.push(dir)
  const host = new FakeHost(dir)
  const manager = new CommandManager(host)
  host.commandManager = manager
  const mine = new FakeMineProcess()
  const explore = new FakeExploreProcess()
  const follow = new FakeFollowProcess()
  const farm = new FakeFarmProcess()
  const getToBlock = new FakeGetToBlockProcess()
  host.mineProcessProvider = () => mine
  host.exploreProcessProvider = () => explore
  host.followProcessProvider = () => follow
  host.farmProcessProvider = () => farm
  host.getToBlockProcessProvider = () => getToBlock
  return { host, manager, dir, mine, explore, follow, farm, getToBlock }
}

function texts (host: FakeHost): string[] {
  return host.logs.map(entry => entry.message)
}

function errorEntry (host: FakeHost): { message: string, color: ChatFormatting | undefined } | undefined {
  return [...host.logs].reverse().find(entry => entry.color === ChatFormatting.RED)
}

describe('phase 2 command registration', () => {
  it('registers the phase-2 commands and aliases', () => {
    const { manager } = setup()
    expect(manager.getCommand('mine')).toBeInstanceOf(MineCommand)
    expect(manager.getCommand('explore')).toBeInstanceOf(ExploreCommand)
    expect(manager.getCommand('follow')).toBeInstanceOf(FollowCommand)
    expect(manager.getCommand('farm')).toBeInstanceOf(FarmCommand)
    expect(manager.getCommand('come')).toBeInstanceOf(ComeCommand)
    expect(manager.getCommand('thisway')).toBeInstanceOf(ThisWayCommand)
    expect(manager.getCommand('forward')).toBeInstanceOf(ThisWayCommand)
    expect(manager.getCommand('find')).toBeInstanceOf(FindCommand)
    expect(manager.getCommand('pickup')).toBeInstanceOf(PickupCommand)
    expect(manager.getCommand('click')).toBeInstanceOf(ClickCommand)
    expect(manager.getCommand('explorefilter')).toBeInstanceOf(ExploreFilterCommand)
    expect(manager.getCommand('blacklist')).toBeInstanceOf(BlacklistCommand)
  })
})

describe('mine command', () => {
  it('mines a block without a quantity', () => {
    const { host, manager, mine } = setup()
    expect(manager.execute('mine diamond_ore')).toBeInstanceOf(MineCommand)
    expect(host.repackCalls).toEqual([host.playerContext])
    expect(texts(host)).toEqual([
      'Mining [BlockOptionalMeta{block=Block{minecraft:diamond_ore},properties={}}]'
    ])
    expect(mine.mineCalls).toHaveLength(1)
    const call = mine.mineCalls[0]!
    expect(call.quantity).toBe(0)
    expect(call.filter.blocks().map(bom => bom.getBlock().name)).toEqual(['diamond_ore'])
  })

  it('parses the optional quantity and multiple blocks', () => {
    const { host, manager, mine } = setup()
    manager.execute('mine 5 stone')
    expect(mine.mineCalls[0]!.quantity).toBe(5)
    expect(mine.mineCalls[0]!.filter.blocks().map(bom => bom.getBlock().name)).toEqual(['stone'])

    host.logs.length = 0
    manager.execute('mine 3 minecraft:diamond_ore deepslate_diamond_ore')
    expect(mine.mineCalls[1]!.quantity).toBe(3)
    expect(mine.mineCalls[1]!.filter.blocks().map(bom => bom.getBlock().name)).toEqual([
      'diamond_ore',
      'deepslate_diamond_ore'
    ])
    expect(texts(host)[0]).toBe(
      'Mining [BlockOptionalMeta{block=Block{minecraft:diamond_ore},properties={}}, ' +
      'BlockOptionalMeta{block=Block{minecraft:deepslate_diamond_ore},properties={}}]'
    )
  })

  it('reports missing arguments and invalid blocks', () => {
    const { host, manager, mine } = setup()
    manager.execute('mine')
    expect(texts(host)).toContain('Not enough arguments (expected at least 1)')
    expect(mine.mineCalls).toHaveLength(0)

    host.logs.length = 0
    manager.execute('mine 5')
    expect(texts(host)).toContain('Not enough arguments (expected at least 2)')

    host.logs.length = 0
    manager.execute('mine not_a_block')
    expect(texts(host)).toContain('Error at argument #1: Expected ForBlockOptionalMeta')
  })

  it('reports when MineProcess is unavailable', () => {
    const { host, manager } = setup()
    host.mineProcessProvider = undefined
    manager.execute('mine stone')
    expect(errorEntry(host)?.message).toBe('MineProcess is not available')
    expect(host.repackCalls).toEqual([])
  })

  it('tab completes block ids after an optional quantity', () => {
    const { manager } = setup()
    expect(manager.tabComplete('mine ')).toContain('minecraft:stone')
    expect(manager.tabComplete('mine 5 ')).toContain('minecraft:stone')
    expect(manager.tabComplete('mine stone ')).toContain('minecraft:stone')
  })
})

describe('explore command', () => {
  it('explores from the current feet or explicit coordinates', () => {
    const { host, manager, explore } = setup()
    expect(manager.execute('explore')).toBeInstanceOf(ExploreCommand)
    expect(explore.exploreCalls).toEqual([[10, -3]])
    expect(texts(host)).toEqual(['Exploring from GoalXZ{x=10,z=-3}'])

    host.logs.length = 0
    manager.execute('explore 100 200')
    expect(explore.exploreCalls[1]).toEqual([100, 200])
    expect(texts(host)).toEqual(['Exploring from GoalXZ{x=100,z=200}'])

    host.logs.length = 0
    manager.execute('explore ~ ~5')
    expect(explore.exploreCalls[2]).toEqual([10, 2])
    expect(texts(host)).toEqual(['Exploring from GoalXZ{x=10,z=2}'])
  })

  it('validates argument counts and reports missing ExploreProcess', () => {
    const { host, manager, explore } = setup()
    manager.execute('explore 100')
    expect(texts(host)).toContain('Not enough arguments (expected at least 2)')
    host.logs.length = 0
    manager.execute('explore 1 2 3')
    expect(texts(host)).toContain('Too many arguments (expected at most 2)')
    expect(explore.exploreCalls).toHaveLength(0)

    host.exploreProcessProvider = undefined
    host.logs.length = 0
    manager.execute('explore')
    expect(errorEntry(host)?.message).toBe('ExploreProcess is not available')
  })

  it('tab completes and exposes descriptions', () => {
    const { manager } = setup()
    expect(manager.tabComplete('explore ')).toEqual(['~'])
    const command = manager.getCommand('explore') as ExploreCommand
    expect(command.getShortDesc()).toBe('Explore things')
  })
})

describe('follow command', () => {
  it('follows all living entities or players via group filters', () => {
    const { host, manager, follow } = setup()
    const zombie = fakeEntity({ name: 'Zombie', type: 'minecraft:zombie', living: true })
    const item = fakeEntity({ name: 'Item', type: 'minecraft:item', living: false })
    const player = fakeEntity({ name: 'Steve', type: 'minecraft:player', living: true })

    expect(manager.execute('follow entities')).toBeInstanceOf(FollowCommand)
    expect(texts(host)).toEqual(['Following all entities'])
    expect(follow.followFilters[0]!(zombie)).toBe(true)
    expect(follow.followFilters[0]!(item)).toBe(false)
    expect(follow.followFilters[0]!(player)).toBe(true)
    // Adapters that only expose the registry type still resolve LivingEntity via the registry.
    expect(follow.followFilters[0]!(fakeEntity({ name: 'Zombie', type: 'minecraft:zombie' }))).toBe(true)

    host.logs.length = 0
    manager.execute('follow players')
    expect(texts(host)).toEqual(['Following all players'])
    expect(follow.followFilters[1]!(player)).toBe(true)
    expect(follow.followFilters[1]!(zombie)).toBe(false)

    host.logs.length = 0
    manager.execute('follow PLAYERS')
    expect(texts(host)).toEqual(['Following all players'])
  })

  it('follows entity types by registry id', () => {
    const { host, manager, follow } = setup()
    const zombie = fakeEntity({ name: 'Zombie', type: 'minecraft:zombie', living: true })
    const creeper = fakeEntity({ name: 'Creeper', type: 'minecraft:creeper', living: true })

    manager.execute('follow entity zombie creeper')
    expect(texts(host)).toEqual([
      'Following these types of entities:',
      'minecraft:zombie',
      'minecraft:creeper'
    ])
    const filter = follow.followFilters[0]!
    expect(filter(zombie)).toBe(true)
    expect(filter(creeper)).toBe(true)
    expect(filter(fakeEntity({ name: 'Skeleton', type: 'minecraft:skeleton', living: true }))).toBe(false)
  })

  it('follows nearby players by username', () => {
    const { host, manager, follow, dir: _dir } = setup()
    const steve = fakeEntity({ name: 'Steve', type: 'minecraft:player', living: true, display: 'SteveEntity', id: 5 })
    const alex = fakeEntity({ name: 'Alex', type: 'minecraft:player', living: true, display: 'AlexEntity', id: 6 })
    host.playerContext.entityList = [steve, alex, fakeEntity({ name: 'Zombie', type: 'minecraft:zombie', living: true })]

    manager.execute('follow player steve')
    expect(texts(host)).toEqual([
      'Following these entities:',
      'SteveEntity'
    ])
    const filter = follow.followFilters[0]!
    expect(filter(steve)).toBe(true)
    expect(filter(alex)).toBe(false)
    expect(filter(host.playerContext.entityList[2]!)).toBe(false)
    // adapters hand out fresh wrappers per entities() call; identity follows the underlying entity id
    const steveAgain = fakeEntity({ name: 'Steve', type: 'minecraft:player', living: true, display: 'SteveEntity', id: 5 })
    expect(steveAgain).not.toBe(steve)
    expect(filter(steveAgain)).toBe(true)
  })

  it('resolves players from world().players() when entities() is empty', () => {
    const { host, manager, follow } = setup()
    const steve = fakeEntity({ name: 'Steve', type: 'minecraft:player', living: true, display: 'SteveEntity' })
    host.playerContext.world = () => ({
      players: () => [steve]
    }) as unknown as never
    manager.execute('follow player Steve')
    expect(texts(host)).toEqual(['Following these entities:', 'SteveEntity'])
    expect(follow.followFilters[0]!(steve)).toBe(true)
  })

  it('reports missing entities and invalid arguments', () => {
    const { host, manager, follow } = setup()
    host.playerContext.entityList = []
    manager.execute('follow player Nobody')
    expect(errorEntry(host)?.message).toBe('No valid entities in range!')
    expect(follow.followFilters).toHaveLength(1)

    host.logs.length = 0
    manager.execute('follow')
    expect(texts(host)).toContain('Not enough arguments (expected at least 1)')

    host.logs.length = 0
    manager.execute('follow bogus')
    expect(texts(host)).toContain('Error at argument #1: Expected FollowGroup')

    host.logs.length = 0
    manager.execute('follow entity not_an_entity')
    expect(texts(host)).toContain('Error at argument #2: Expected EntityClassById')

    host.logs.length = 0
    manager.execute('follow bogus extra')
    expect(texts(host)).toContain('Error at argument #1: Expected FollowList')
  })

  it('exports NoEntitiesException with the upstream message', () => {
    expect(new NoEntitiesException().getMessage()).toBe('No valid entities in range!')
  })

  it('reports when FollowProcess is unavailable', () => {
    const { host, manager } = setup()
    host.followProcessProvider = undefined
    manager.execute('follow entities')
    expect(errorEntry(host)?.message).toBe('FollowProcess is not available')
  })

  it('tab completes groups, lists, entity types and player names', () => {
    const { host, manager } = setup()
    host.playerContext.entityList = [
      fakeEntity({ name: 'Steve', type: 'minecraft:player', living: true }),
      fakeEntity({ name: 'Alex', type: 'minecraft:player', living: true })
    ]
    expect(manager.tabComplete('follow ')).toEqual(['entities', 'players', 'entity', 'player'])
    expect(manager.tabComplete('follow e')).toEqual(['entities', 'entity'])
    const entityTypes = manager.tabComplete('follow entity ')
    expect(entityTypes).toContain('minecraft:zombie')
    expect(entityTypes).toContain('minecraft:creeper')
    expect(manager.tabComplete('follow player ')).toEqual(['Alex', 'Steve'])
    expect(manager.tabComplete('follow player st')).toEqual(['Steve'])
    expect(manager.tabComplete('follow bogus ')).toEqual([])
  })
})

describe('farm command', () => {
  it('farms with default, explicit range and waypoint origins', () => {
    const { host, manager, farm } = setup()
    expect(manager.execute('farm')).toBeInstanceOf(FarmCommand)
    expect(farm.farmCalls[0]).toEqual({ range: 0, pos: null })
    expect(texts(host)).toEqual(['Farming'])

    host.logs.length = 0
    manager.execute('farm 20')
    expect(farm.farmCalls[1]).toEqual({ range: 20, pos: null })
    expect(texts(host)).toEqual(['Farming'])

    const home = new Waypoint('home', WaypointTag.HOME, new BetterBlockPos(1, 2, 3), 100)
    host.worldData.waypoints.addWaypoint(home)
    host.logs.length = 0
    manager.execute('farm 20 home')
    expect(farm.farmCalls[2]).toEqual({ range: 20, pos: new BetterBlockPos(1, 2, 3) })
    expect(texts(host)).toEqual(['Farming'])

    host.logs.length = 0
    host.worldData.waypoints.addWaypoint(new Waypoint('spot', WaypointTag.USER, new BetterBlockPos(4, 5, 6), 200))
    manager.execute('farm 10 spot')
    expect(farm.farmCalls[3]).toEqual({ range: 10, pos: new BetterBlockPos(4, 5, 6) })
  })

  it('reports missing or ambiguous waypoints and invalid args', () => {
    const { host, manager, farm } = setup()
    manager.execute('farm 20 missing')
    expect(errorEntry(host)?.message).toBe('No waypoints found')

    host.worldData.waypoints.addWaypoint(new Waypoint('a', WaypointTag.USER, new BetterBlockPos(1, 2, 3), 1))
    host.worldData.waypoints.addWaypoint(new Waypoint('b', WaypointTag.USER, new BetterBlockPos(4, 5, 6), 2))
    host.logs.length = 0
    manager.execute('farm 20 user')
    expect(errorEntry(host)?.message).toBe('Multiple waypoints were found')

    host.logs.length = 0
    manager.execute('farm 1 2 3')
    expect(texts(host)).toContain('Too many arguments (expected at most 2)')

    host.logs.length = 0
    manager.execute('farm abc')
    expect(texts(host)).toContain('Error at argument #1: Expected Integer')

    host.farmProcessProvider = undefined
    host.logs.length = 0
    manager.execute('farm')
    expect(errorEntry(host)?.message).toBe('FarmProcess is not available')
    expect(farm.farmCalls).toHaveLength(0)
  })

  it('has empty tab completion and upstream descriptions', () => {
    const { manager } = setup()
    expect(manager.tabComplete('farm ')).toEqual([])
    const command = manager.getCommand('farm') as FarmCommand
    expect(command.getShortDesc()).toBe('Farm nearby crops')
    expect(command.getLongDesc()).toEqual([
      'The farm command starts farming nearby plants. It harvests mature crops and plants new ones.',
      '',
      'Usage:',
      '> farm - farms every crop it can find.',
      '> farm <range> - farm crops within range from the starting position.',
      '> farm <range> <waypoint> - farm crops within range from waypoint.'
    ])
  })
})

describe('come and thisway commands', () => {
  it('come paths to viewerPos', () => {
    const { host, manager } = setup()
    host.playerContext.viewer = new BetterBlockPos(20, 70, 5)
    expect(manager.execute('come')).toBeInstanceOf(ComeCommand)
    expect(host.customGoalProcess.setGoalAndPathCalls).toEqual([new GoalBlock(20, 70, 5)])
    expect(texts(host)).toEqual(['Coming'])

    host.logs.length = 0
    manager.execute('come extra')
    expect(texts(host)).toContain('Too many arguments (expected at most 0)')
  })

  it('thisway and forward set a GoalXZ in the player heading', () => {
    const { host, manager } = setup()
    host.playerContext.yaw = 0
    expect(manager.execute('thisway 10')).toBeInstanceOf(ThisWayCommand)
    expect(host.customGoalProcess.setGoalCalls).toEqual([new GoalXZ(10, 7)])
    expect(texts(host)).toEqual(['Goal: GoalXZ{x=10,z=7}'])

    host.customGoalProcess.setGoalCalls = []
    host.logs.length = 0
    host.playerContext.yaw = 45
    expect(manager.execute('forward 10')).toBeInstanceOf(ThisWayCommand)
    expect(host.customGoalProcess.setGoalCalls).toEqual([
      GoalXZ.fromDirection(new Vec3(10, 64, -3), 45, 10)
    ])
    expect(texts(host)).toEqual([
      `Goal: ${GoalXZ.fromDirection(new Vec3(10, 64, -3), 45, 10).toString()}`
    ])

    // Upstream reads getYHeadRot when available (distinct from body yaw).
    host.customGoalProcess.setGoalCalls = []
    host.playerContext.yaw = 0
    host.playerContext.headYaw = 90
    manager.execute('thisway 10')
    expect(host.customGoalProcess.setGoalCalls).toEqual([
      GoalXZ.fromDirection(new Vec3(10, 64, -3), 90, 10)
    ])
  })

  it('thisway requires exactly one numeric argument', () => {
    const { host, manager } = setup()
    manager.execute('thisway')
    expect(texts(host)).toContain('Not enough arguments (expected at least 1)')
    host.logs.length = 0
    manager.execute('thisway 1 2')
    expect(texts(host)).toContain('Too many arguments (expected at most 1)')
    host.logs.length = 0
    manager.execute('thisway abc')
    expect(texts(host)).toContain('Error at argument #1: Expected Double')
  })
})

describe('find command', () => {
  it('queries the cached world for each block and logs positions', () => {
    const { host, manager } = setup()
    host.worldData.locationsByBlock.set('diamond_ore', [
      new BlockPos(5, 64, 6),
      new BlockPos(-2, 40, 9)
    ])
    expect(manager.execute('find diamond_ore')).toBeInstanceOf(FindCommand)
    expect(host.worldData.locationCalls).toEqual([{
      block: 'diamond_ore',
      maximum: 2147483647,
      centerX: 10,
      centerZ: -3,
      maxRegionDistanceSq: 4
    }])
    expect(texts(host)).toEqual([
      'BetterBlockPos{x=5,y=64,z=6}',
      'BetterBlockPos{x=-2,y=40,z=9}'
    ])
  })

  it('handles multiple blocks and no known positions', () => {
    const { host, manager } = setup()
    host.worldData.locationsByBlock.set('chest', [new BlockPos(1, 2, 3)])
    manager.execute('find chest diamond_ore')
    expect(host.worldData.locationCalls.map(call => call.block)).toEqual(['chest', 'diamond_ore'])
    expect(texts(host)).toEqual(['BetterBlockPos{x=1,y=2,z=3}'])

    host.logs.length = 0
    host.worldData.locationsByBlock.clear()
    manager.execute('find diamond_ore')
    expect(texts(host)).toEqual(['No positions known, are you sure the blocks are cached?'])
  })

  it('validates args and tab completes cached blocks', () => {
    const { host, manager } = setup()
    manager.execute('find')
    expect(texts(host)).toContain('Not enough arguments (expected at least 1)')
    host.logs.length = 0
    manager.execute('find not_a_block')
    expect(texts(host)).toContain('Error at argument #1: Expected BlockById')

    const completions = manager.tabComplete('find ')
    expect(completions).toContain('minecraft:chest')
    expect(completions).toContain('minecraft:furnace')
    expect(completions.every(id => id.startsWith('minecraft:'))).toBe(true)
    const filtered = manager.tabComplete('find chest')
    expect(filtered).toContain('minecraft:chest')
    expect(filtered.every(id => id.includes('chest'))).toBe(true)
  })
})

describe('pickup command', () => {
  it('pickups all items when no filter is given', () => {
    const { host, manager, follow } = setup()
    expect(manager.execute('pickup')).toBeInstanceOf(PickupCommand)
    expect(texts(host)).toEqual(['Picking up all items'])
    expect(follow.pickupFilters).toHaveLength(1)
    expect(follow.pickupFilters[0]!(itemStack('dirt'))).toBe(true)
    expect(follow.pickupFilters[0]!(itemStack('diamond'))).toBe(true)
  })

  it('pickups only listed items and logs them', () => {
    const { host, manager, follow } = setup()
    manager.execute('pickup diamond stone')
    expect(texts(host)).toEqual([
      'Picking up these items:',
      'minecraft:diamond',
      'minecraft:stone'
    ])
    const filter = follow.pickupFilters[0]!
    expect(filter(itemStack('diamond'))).toBe(true)
    expect(filter(itemStack('minecraft:stone'))).toBe(true)
    expect(filter(itemStack('dirt'))).toBe(false)
  })

  it('validates items, reports missing FollowProcess and tab completes item ids', () => {
    const { host, manager } = setup()
    manager.execute('pickup not_an_item')
    expect(texts(host)).toContain('Error at argument #1: Expected ItemById')

    host.logs.length = 0
    host.followProcessProvider = undefined
    manager.execute('pickup')
    expect(errorEntry(host)?.message).toBe('FollowProcess is not available')

    const all = manager.tabComplete('pickup ')
    expect(all).toContain('minecraft:diamond')
    expect(all).toContain('minecraft:stone')
    expect(manager.tabComplete('pickup diamond ')).toContain('minecraft:diamond')
    expect(manager.tabComplete('pickup bogus ')).toEqual([])
  })
})

describe('click and explorefilter commands', () => {
  it('click invokes openClick', () => {
    const { host, manager } = setup()
    expect(manager.execute('click')).toBeInstanceOf(ClickCommand)
    expect(host.openClickCalls).toBe(1)
    expect(texts(host)).toEqual(['aight dude'])

    host.logs.length = 0
    manager.execute('click extra')
    expect(texts(host)).toContain('Too many arguments (expected at most 0)')

    host.openClick = undefined
    host.logs.length = 0
    manager.execute('click')
    expect(errorEntry(host)?.message).toBe('openClick is not available')
  })

  it('explorefilter resolves files relative to the game directory parent and applies invert', () => {
    const { host, manager, explore, dir } = setup()
    const gameDir = join(dir, 'game')
    mkdirSync(gameDir)
    host.gameDirectoryValue = gameDir
    explore.parseJson = true
    const file = join(dir, 'filter.json')
    writeFileSync(file, '[{"x":0,"z":0}]')

    expect(manager.execute('explorefilter filter.json')).toBeInstanceOf(ExploreFilterCommand)
    expect(explore.applyCalls).toEqual([{ path: file, invert: false }])
    expect(explore.filter).toEqual([{ x: 0, z: 0 }])
    expect(texts(host)).toEqual(['Explore filter applied. Inverted: false'])

    host.logs.length = 0
    manager.execute('explorefilter filter.json INVERT')
    expect(explore.applyCalls[1]).toEqual({ path: file, invert: true })
    expect(texts(host)).toEqual(['Explore filter applied. Inverted: true'])
  })

  it('explorefilter reports invalid args, missing file and invalid json', () => {
    const { host, manager, explore, dir } = setup()
    const gameDir = join(dir, 'game')
    mkdirSync(gameDir)
    host.gameDirectoryValue = gameDir
    explore.parseJson = true

    manager.execute('explorefilter')
    expect(texts(host)).toContain('Error at argument #<unknown>: Expected RelativeFile')

    host.logs.length = 0
    manager.execute('explorefilter a b c')
    expect(texts(host)).toContain('Too many arguments (expected at most 2)')

    host.logs.length = 0
    manager.execute('explorefilter filter.json sideways')
    expect(texts(host)).toContain('Error at argument #2: Expected either "invert" or nothing')

    host.logs.length = 0
    manager.execute('explorefilter missing.json')
    expect(errorEntry(host)?.message).toBe('File not found')

    writeFileSync(join(dir, 'bad.json'), '{')
    host.logs.length = 0
    manager.execute('explorefilter bad.json')
    expect(errorEntry(host)?.message).toBe('Invalid JSON syntax')

    host.exploreProcessProvider = undefined
    writeFileSync(join(dir, 'ok.json'), '[]')
    host.logs.length = 0
    manager.execute('explorefilter ok.json')
    expect(errorEntry(host)?.message).toBe('ExploreProcess is not available')
  })

  it('explorefilter tab completes relative files against the game directory', () => {
    const { host, manager, dir } = setup()
    const gameDir = join(dir, 'game')
    mkdirSync(gameDir)
    mkdirSync(join(gameDir, 'sub'))
    writeFileSync(join(gameDir, 'data.json'), '[]')
    host.gameDirectoryValue = gameDir

    expect(manager.tabComplete('explorefilter d')).toEqual(['data.json'])
    const all = manager.tabComplete('explorefilter ')
    expect(all).toContain('data.json')
    expect(all).toContain('sub/')
    expect(manager.tabComplete('explorefilter a b')).toEqual([])
  })

  it('explorefilter headless fallback uses the settingsFile parent when getGameDirectory is absent', () => {
    const { host, manager, explore, dir } = setup()
    host.getGameDirectory = undefined
    expect(host.settingsFile()).toBe(join(dir, SETTINGS_DEFAULT_NAME))
    mkdirSync(join(dir, 'sub'))
    writeFileSync(join(dir, 'filter.json'), '[{"x":1,"z":2}]')
    explore.parseJson = true

    expect(manager.execute('explorefilter filter.json')).toBeInstanceOf(ExploreFilterCommand)
    expect(explore.applyCalls).toEqual([{ path: join(dir, 'filter.json'), invert: false }])
    expect(explore.filter).toEqual([{ x: 1, z: 2 }])

    expect(manager.tabComplete('explorefilter f')).toEqual(['filter.json'])
    const all = manager.tabComplete('explorefilter ')
    expect(all).toContain('filter.json')
    expect(all).toContain('sub/')
  })
})

describe('blacklist command', () => {
  it('blacklists the closest block when GetToBlockProcess is active', () => {
    const { host, manager, getToBlock } = setup()
    expect(manager.execute('blacklist')).toBeInstanceOf(BlacklistCommand)
    expect(getToBlock.blacklistCalls).toBe(1)
    expect(texts(host)).toEqual(['Blacklisted closest instances'])
  })

  it('reports invalid state and missing process', () => {
    const { host, manager, getToBlock } = setup()
    getToBlock.active = false
    manager.execute('blacklist')
    expect(errorEntry(host)?.message).toBe('GetToBlockProcess is not currently active')
    expect(getToBlock.blacklistCalls).toBe(0)

    host.logs.length = 0
    getToBlock.active = true
    getToBlock.blacklistResult = false
    manager.execute('blacklist')
    expect(errorEntry(host)?.message).toBe('No known locations, unable to blacklist')

    host.logs.length = 0
    host.getToBlockProcessProvider = undefined
    manager.execute('blacklist')
    expect(errorEntry(host)?.message).toBe('GetToBlockProcess is not available')

    host.logs.length = 0
    manager.execute('blacklist extra')
    expect(texts(host)).toContain('Too many arguments (expected at most 0)')
  })
})

describe('phase 2 command help metadata', () => {
  it('exposes upstream short descriptions', () => {
    const { manager } = setup()
    expect(manager.getCommand('mine')!.getShortDesc()).toBe('Mine some blocks')
    expect(manager.getCommand('explore')!.getShortDesc()).toBe('Explore things')
    expect(manager.getCommand('follow')!.getShortDesc()).toBe('Follow entity things')
    expect(manager.getCommand('farm')!.getShortDesc()).toBe('Farm nearby crops')
    expect(manager.getCommand('come')!.getShortDesc()).toBe('Start heading towards your camera')
    expect(manager.getCommand('thisway')!.getShortDesc()).toBe('Travel in your current direction')
    expect(manager.getCommand('find')!.getShortDesc()).toBe('Find positions of a certain block')
    expect(manager.getCommand('pickup')!.getShortDesc()).toBe('Pickup items')
    expect(manager.getCommand('click')!.getShortDesc()).toBe('Open click')
    expect(manager.getCommand('explorefilter')!.getShortDesc()).toBe('Explore chunks from a json')
    expect(manager.getCommand('blacklist')!.getShortDesc()).toBe('Blacklist closest block')
  })
})
