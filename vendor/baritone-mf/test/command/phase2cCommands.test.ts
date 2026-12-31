import { mkdtempSync, rmSync } from 'node:fs'
import type { BlockStateInterface } from '../../src/utils/BlockStateInterface'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Settings } from '../../src/api/Settings'
import type { IBaritoneCommandHost } from '../../src/api/command/IBaritoneCommandHost'
import { ChatFormatting } from '../../src/api/command/ChatFormatting'
import type { ICommandManager } from '../../src/api/command/ICommandManager'
import { CommandManager } from '../../src/command/manager/CommandManager'
import { SaveAllCommand } from '../../src/command/defaults/SaveAllCommand'
import { ReloadAllCommand } from '../../src/command/defaults/ReloadAllCommand'
import { GcCommand } from '../../src/command/defaults/GcCommand'
import { RepackCommand } from '../../src/command/defaults/RepackCommand'
import { RenderCommand } from '../../src/command/defaults/RenderCommand'
import { AxisCommand } from '../../src/command/defaults/AxisCommand'
import { InvertCommand } from '../../src/command/defaults/InvertCommand'
import { WaypointsCommand } from '../../src/command/defaults/WaypointsCommand'
import { SelCommand } from '../../src/command/defaults/SelCommand'
import { IPathingBehavior } from '../../src/api/behavior/IPathingBehavior'
import type { IPathExecutor } from '../../src/api/pathing/path/IPathExecutor'
import type { IPathFinder } from '../../src/api/pathing/calc/IPathFinder'
import type { IPathingControlManager } from '../../src/api/pathing/calc/IPathingControlManager'
import type { ICustomGoalProcess } from '../../src/api/process/ICustomGoalProcess'
import { DEFAULT_PRIORITY, type IBaritoneProcess } from '../../src/api/process/IBaritoneProcess'
import type { IBuilderProcess } from '../../src/api/process/IBuilderProcess'
import { CompositeSchematic } from '../../src/api/schematic/CompositeSchematic'
import type { ISchematic } from '../../src/api/schematic/ISchematic'
import type { Vec3i } from '../../src/api/Settings'
import { BlockState } from '../../src/utils/BlockState'
import { FakeWorld } from '../process/processHelpers'
import { PathingCommand } from '../../src/api/process/PathingCommand'
import type { Goal } from '../../src/api/pathing/goals/Goal'
import { GoalAxis } from '../../src/api/pathing/goals/GoalAxis'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import { GoalInverted } from '../../src/api/pathing/goals/GoalInverted'
import type { IInputOverrideHandler } from '../../src/api/utils/IInputOverrideHandler'
import type { IWorldProvider } from '../../src/api/cache/IWorldProvider'
import type { IWorldData } from '../../src/api/cache/IWorldData'
import type { IWaypoint, WaypointTag } from '../../src/api/cache/IWaypoint'
import { WaypointTag as WaypointTagClass } from '../../src/api/cache/IWaypoint'
import { Waypoint } from '../../src/api/cache/Waypoint'
import type { IWaypointCollection } from '../../src/api/cache/IWaypointCollection'
import type { ICachedWorld } from '../../src/api/cache/ICachedWorld'
import type { IEventBus } from '../../src/api/event/listener/IEventBus'
import { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { Rotation } from '../../src/api/utils/Rotation'
import { SettingsUtil, SETTINGS_DEFAULT_NAME } from '../../src/api/utils/SettingsUtil'
import { SelectionManager } from '../../src/selection/SelectionManager'
import { Selection } from '../../src/selection/Selection'
import { Direction } from '../../src/api/utils/Direction'

function sameWaypoint (a: IWaypoint, b: IWaypoint): boolean {
  return a.getName() === b.getName() && a.getTag() === b.getTag() && a.getLocation().equals(b.getLocation())
}

class FakeWaypointCollection implements IWaypointCollection {
  private readonly waypoints = new Map<WaypointTag, IWaypoint[]>()

  constructor () {
    for (const tag of WaypointTagClass.values()) {
      this.waypoints.set(tag, [])
    }
  }

  addWaypoint (waypoint: IWaypoint): void {
    const list = this.waypoints.get(waypoint.getTag())
    if (list === undefined) return
    if (!list.some(existing => sameWaypoint(existing, waypoint))) {
      list.push(waypoint)
    }
  }

  removeWaypoint (waypoint: IWaypoint): void {
    const list = this.waypoints.get(waypoint.getTag())
    if (list === undefined) return
    const index = list.findIndex(existing => sameWaypoint(existing, waypoint))
    if (index !== -1) list.splice(index, 1)
  }

  getMostRecentByTag (tag: WaypointTag): IWaypoint | null {
    const list = this.waypoints.get(tag) ?? []
    let recent: IWaypoint | null = null
    for (const waypoint of list) {
      if (recent === null || waypoint.getCreationTimestamp() > recent.getCreationTimestamp()) {
        recent = waypoint
      }
    }
    return recent
  }

  getByTag (tag: WaypointTag): Set<IWaypoint> {
    return new Set(this.waypoints.get(tag) ?? [])
  }

  getAllWaypoints (): Set<IWaypoint> {
    const all = new Set<IWaypoint>()
    for (const list of this.waypoints.values()) {
      for (const waypoint of list) all.add(waypoint)
    }
    return all
  }
}

class FakeCachedWorld implements ICachedWorld {
  saveCalls = 0
  reloadCalls = 0

  getRegion (): null {
    return null
  }

  queueForPacking (): void {}

  isCached (): boolean {
    return false
  }

  getLocationsOf (): [] {
    return []
  }

  reloadAllFromDisk (): void {
    this.reloadCalls++
  }

  save (): void {
    this.saveCalls++
  }
}

class FakePlayerContext extends IPlayerContext {
  readonly cachedWorld = new FakeCachedWorld()
  readonly worldDataObj: IWorldData
  readonly worldObj = new FakeWorld()

  constructor (
    private readonly feet: BetterBlockPos,
    readonly waypoints: FakeWaypointCollection
  ) {
    super()
    this.worldDataObj = {
      getCachedWorld: () => this.cachedWorld,
      getWaypoints: () => this.waypoints
    }
  }

  override playerFeet (): BetterBlockPos {
    return this.feet
  }

  override viewerPos (): BetterBlockPos {
    return this.feet
  }

  override playerRotations (): Rotation {
    return new Rotation(0, 0)
  }

  override worldData (): IWorldData {
    return this.worldDataObj
  }

  player (): never {
    throw new Error('unused')
  }

  playerController (): never {
    throw new Error('unused')
  }

  world (): FakeWorld {
    return this.worldObj
  }

  objectMouseOver (): null {
    return null
  }

  entities (): never {
    throw new Error('unused')
  }
}

class FakePathingBehavior extends IPathingBehavior {
  cancelCalls = 0
  forceCancelCalls = 0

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
    this.cancelCalls++
    return true
  }

  forceCancel (): void {
    this.forceCancelCalls++
  }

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
  pathCalls = 0

  setGoal (goal: Goal | null): void {
    this.goal = goal
    this.recentGoal = goal
    this.setGoalCalls.push(goal)
  }

  path (): void {
    this.pathCalls++
  }

  getGoal (): Goal | null {
    return this.goal
  }

  mostRecentGoal (): Goal | null {
    return this.recentGoal
  }

  setGoalAndPath (goal: Goal | null): void {
    this.setGoalAndPathCalls.push(goal)
    this.setGoal(goal)
    this.path()
  }

  isActive (): boolean {
    return false
  }

  onTick (): PathingCommand | null {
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

class FakeHost implements IBaritoneCommandHost {
  bsi: BlockStateInterface | null = null
  readonly settingsState = new Settings()
  readonly waypoints = new FakeWaypointCollection()
  readonly playerContext = new FakePlayerContext(new BetterBlockPos(10, 64, -3), this.waypoints)
  readonly pathingBehavior = new FakePathingBehavior()
  readonly customGoalProcess = new FakeCustomGoalProcess()
  readonly controlManager = new FakeControlManager()
  readonly selectionManager = new SelectionManager()
  readonly logs: Array<{ message: string, color: ChatFormatting | undefined }> = []
  readonly notifications: Array<{ message: string, error: boolean }> = []
  readonly saveCalls: string[] = []
  commandManager: CommandManager | undefined
  worldScanner: { repack(ctx: IPlayerContext): number } | undefined
  builder: IBuilderProcess | undefined

  constructor (readonly settingsDir: string) {}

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

  getGetToBlockProcess (): never {
    throw new Error('unused')
  }

  getMineProcess (): never {
    throw new Error('unused')
  }

  getFollowProcess (): never {
    throw new Error('unused')
  }

  getFarmProcess (): never {
    throw new Error('unused')
  }

  getExploreProcess (): never {
    throw new Error('unused')
  }

  getCustomGoalProcess (): ICustomGoalProcess {
    return this.customGoalProcess
  }

  getWorldProvider (): IWorldProvider {
    return {
      getCurrentWorld: () => this.playerContext.worldDataObj,
      ifWorldLoaded: (callback) => {
        callback(this.playerContext.worldDataObj)
      }
    }
  }

  getPathingControlManager (): IPathingControlManager {
    return this.controlManager
  }

  getInputOverrideHandler (): IInputOverrideHandler {
    return { clearAllKeys: () => {} } as unknown as IInputOverrideHandler
  }

  getPlayerContext (): IPlayerContext {
    return this.playerContext
  }

  getGameEventHandler (): IEventBus {
    return {} as unknown as IEventBus
  }

  getElytraProcess (): never {
    throw new Error('unused')
  }

  getSelectionManager (): SelectionManager {
    return this.selectionManager
  }

  getWorldScanner (): { repack(ctx: IPlayerContext): number } | undefined {
    return this.worldScanner
  }

  getBuilderProcess (): IBuilderProcess {
    return this.builder as IBuilderProcess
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

let dirs: string[] = []

afterEach(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true })
  }
  dirs = []
})

function setup (): { host: FakeHost, manager: CommandManager, dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'baritone-p2c-'))
  dirs.push(dir)
  const host = new FakeHost(dir)
  const manager = new CommandManager(host)
  host.commandManager = manager
  return { host, manager, dir }
}

function texts (host: FakeHost): string[] {
  return host.logs.map(entry => entry.message)
}

function waypointLine (waypoint: IWaypoint): string {
  const name = waypoint.getName()
  return `${waypoint.getTag().name} ${name.length > 0 ? name : '<empty>'} @ ${new Date(waypoint.getCreationTimestamp()).toString()}`
}

describe('sel command', () => {
  it('sets pos1 and pos2, creates selections and clears them', () => {
    const { host, manager } = setup()
    expect(manager.execute('sel pos1')).toBeInstanceOf(SelCommand)
    expect(texts(host)).toEqual(['Position 1 has been set'])

    expect(manager.execute('sel pos2')).toBeInstanceOf(SelCommand)
    expect(texts(host)).toEqual(['Position 1 has been set', 'Selection added'])
    expect(host.selectionManager.getSelections()).toHaveLength(1)
    const selection = host.selectionManager.getSelections()[0]!
    expect(selection.pos1()).toEqual(new BetterBlockPos(10, 64, -3))
    expect(selection.pos2()).toEqual(new BetterBlockPos(10, 64, -3))
    expect(selection.size().getX()).toBe(1)

    host.logs.length = 0
    manager.execute('selection pos1 ~1 ~2 ~3')
    expect(texts(host)).toContain('Position 1 has been set')
    // selection/alias names work; pos1 is now at player + (1, 2, 3)
    expect(texts(host)).not.toContain('Selection added')

    host.logs.length = 0
    manager.execute('sel 2 1 64 2')
    const added = host.selectionManager.getLastSelection()!
    expect(added.pos1()).toEqual(new BetterBlockPos(11, 66, 0))
    expect(added.pos2()).toEqual(new BetterBlockPos(1, 64, 2))
    expect(added.min()).toEqual(new BetterBlockPos(1, 64, 0))
    expect(added.max()).toEqual(new BetterBlockPos(11, 66, 2))
    expect(texts(host)).toEqual(['Selection added'])

    host.logs.length = 0
    expect(manager.execute('sel clear')).toBeInstanceOf(SelCommand)
    expect(texts(host)).toEqual(['Removed 2 selections'])
    expect(host.selectionManager.getSelections()).toEqual([])

    host.logs.length = 0
    manager.execute('sel pos2')
    expect(texts(host)).toEqual(['Set pos1 first before using pos2'])
    expect(host.logs[0]?.color).toBe(ChatFormatting.RED)
  })

  it('undoes pos1 and selections like upstream', () => {
    const { host, manager } = setup()
    manager.execute('sel pos1 1 2 3')
    host.logs.length = 0
    manager.execute('sel undo')
    expect(texts(host)).toEqual(['Undid pos1'])

    manager.execute('sel pos1 1 2 3')
    manager.execute('sel pos2 4 5 6')
    expect(host.selectionManager.getSelections()).toHaveLength(1)
    host.logs.length = 0
    manager.execute('sel undo')
    expect(texts(host)).toEqual(['Undid pos2'])
    expect(host.selectionManager.getSelections()).toEqual([])
    // pos1 was restored to the removed selection's first corner
    host.logs.length = 0
    manager.execute('sel pos2 7 8 9')
    expect(host.selectionManager.getSelections()).toHaveLength(1)
    expect(host.selectionManager.getLastSelection()!.pos1()).toEqual(new BetterBlockPos(1, 2, 3))
    expect(host.selectionManager.getLastSelection()!.pos2()).toEqual(new BetterBlockPos(7, 8, 9))

    manager.execute('sel clear')
    host.logs.length = 0
    manager.execute('sel undo')
    expect(texts(host)).toEqual(['Nothing to undo!'])
  })

  it('expands, contracts and shifts selections with all/newest/oldest targets', () => {
    const { host, manager } = setup()
    manager.execute('sel pos1 0 0 0')
    manager.execute('sel pos2 2 2 2')
    host.logs.length = 0
    manager.execute('sel expand all up 2')
    expect(texts(host)).toEqual(['Transformed 1 selections'])
    expect(host.selectionManager.getLastSelection()!.max()).toEqual(new BetterBlockPos(2, 4, 2))

    host.logs.length = 0
    manager.execute('sel contract newest down 1')
    expect(texts(host)).toEqual(['Transformed 1 selections'])
    expect(host.selectionManager.getLastSelection()!.max()).toEqual(new BetterBlockPos(2, 3, 2))

    host.logs.length = 0
    manager.execute('sel shift oldest west 2')
    expect(texts(host)).toEqual(['Transformed 1 selections'])
    expect(host.selectionManager.getLastSelection()!.min()).toEqual(new BetterBlockPos(-2, 0, 0))
    expect(host.selectionManager.getLastSelection()!.max()).toEqual(new BetterBlockPos(0, 3, 2))

    // Two selections: newest transforms only the newer one
    manager.execute('sel pos1 10 10 10')
    manager.execute('sel pos2 11 11 11')
    const [first, second] = host.selectionManager.getSelections()
    host.logs.length = 0
    manager.execute('sel expand n east 1')
    expect(texts(host)).toEqual(['Transformed 1 selections'])
    expect(host.selectionManager.getSelections()[0]).toBe(first)
    expect(host.selectionManager.getSelections()[1]).not.toBe(second)
    expect(host.selectionManager.getSelections()[1]!.max()).toEqual(new BetterBlockPos(12, 11, 11))

    host.logs.length = 0
    manager.execute('sel shift a north 2')
    expect(texts(host)).toEqual(['Transformed 2 selections'])
    expect(host.selectionManager.getSelections()[0]!.min()).toEqual(new BetterBlockPos(-2, 0, -2))
    expect(host.selectionManager.getSelections()[1]!.min()).toEqual(new BetterBlockPos(10, 10, 8))
  })

  it('reports selection transform errors', () => {
    const { host, manager } = setup()
    manager.execute('sel expand all up 1')
    expect(texts(host)).toContain('No selections found')

    manager.execute('sel pos1 0 0 0')
    manager.execute('sel pos2 1 1 1')
    host.logs.length = 0
    manager.execute('sel expand bogus up 1')
    expect(texts(host)).toEqual(['Invalid transform type'])

    host.logs.length = 0
    manager.execute('sel expand all sideways 1')
    expect(texts(host).some(text => text.includes('Expected ForDirection'))).toBe(true)

    host.logs.length = 0
    manager.execute('sel expand all up')
    expect(texts(host)).toContain('Not enough arguments (expected at least 4)')

    host.logs.length = 0
    manager.execute('sel expand all up 1 2')
    expect(texts(host)).toContain('Too many arguments (expected at most 4)')
  })

  it('rejects unknown actions and missing arguments', () => {
    const { host, manager } = setup()
    manager.execute('sel')
    expect(texts(host)).toContain('Not enough arguments (expected at least 1)')

    host.logs.length = 0
    manager.execute('sel nope')
    expect(texts(host)).toContain('Error at argument #1: Expected an action')
    expect(host.logs[0]?.color).toBe(ChatFormatting.RED)

    host.logs.length = 0
    manager.execute('sel pos1 1 2 3 4')
    expect(texts(host)).toContain('Too many arguments (expected at most 4)')
  })

  it('builds fill/copy/paste schematics through BuilderProcess', () => {
    const { host, manager } = setup()
    const buildCalls: Array<{ name: string, schematic: ISchematic, origin: Vec3i }> = []
    const builder = {
      build (name: string, schematic: ISchematic, origin: Vec3i): void {
        buildCalls.push({ name, schematic, origin })
      },
      isPaused: () => false,
      resume: () => {}
    } as unknown as IBuilderProcess

    manager.execute('sel set stone')
    expect(texts(host)).toContain('No selections')

    manager.execute('sel pos1 0 0 0')
    manager.execute('sel pos2 1 1 1')
    host.logs.length = 0
    manager.execute('sel set stone')
    expect(texts(host)).toEqual(['BuilderProcess is not available'])

    host.builder = builder
    host.logs.length = 0
    manager.execute('sel set stone')
    expect(texts(host)).toEqual(['Filling now'])
    expect(buildCalls).toHaveLength(1)
    expect(buildCalls[0]!.name).toBe('Fill')
    expect(buildCalls[0]!.origin).toEqual(new BetterBlockPos(0, 0, 0))
    expect(buildCalls[0]!.schematic).toBeInstanceOf(CompositeSchematic)
    expect(buildCalls[0]!.schematic.desiredState(0, 0, 0, null, [])).toBe(BlockState.fromName('stone'))

    host.logs.length = 0
    manager.execute('sel set stone extra')
    expect(texts(host)).toContain('Too many arguments (expected at most 2)')

    host.logs.length = 0
    manager.execute('sel replace stone dirt')
    expect(texts(host)).toEqual(['Filling now'])
    expect(buildCalls).toHaveLength(2)
    expect(buildCalls[1]!.schematic.inSchematic(0, 0, 0, BlockState.fromName('stone'))).toBe(true)
    expect(buildCalls[1]!.schematic.desiredState(0, 0, 0, BlockState.fromName('stone'), [])).toBe(BlockState.fromName('dirt'))

    host.logs.length = 0
    manager.execute('sel replace stone')
    expect(texts(host).some(text => text.includes('Not enough arguments'))).toBe(true)

    host.logs.length = 0
    manager.execute('sel cylinder stone x')
    expect(texts(host)).toEqual(['Filling now'])
    expect(buildCalls).toHaveLength(3)

    host.logs.length = 0
    manager.execute('sel cylinder stone nope')
    expect(texts(host).some(text => text.includes('Expected ForAxis'))).toBe(true)

    host.logs.length = 0
    manager.execute('sel cleararea')
    expect(texts(host)).toEqual(['Filling now'])
    expect(buildCalls).toHaveLength(4)

    host.logs.length = 0
    manager.execute('sel copy')
    expect(texts(host)).toEqual(['Selection copied'])

    host.logs.length = 0
    manager.execute('sel paste')
    expect(texts(host)).toEqual(['Building now'])
    expect(buildCalls).toHaveLength(5)
    expect(buildCalls[4]!.name).toBe('Paste')
    expect(buildCalls[4]!.origin).toEqual(new BetterBlockPos(0, 0, 0))
    expect(buildCalls[4]!.schematic).toBeInstanceOf(CompositeSchematic)

    host.selectionManager.removeAllSelections()
    host.logs.length = 0
    const freshHost = setup()
    freshHost.manager.execute('sel paste')
    expect(texts(freshHost.host)).toEqual(['You need to copy a selection first'])
  })

  it('tab completes actions, positions, fill arguments and transform targets', () => {
    const { manager } = setup()
    const actions = manager.tabComplete('sel ')
    expect(actions).toContain('pos1')
    expect(actions).toContain('pos2')
    expect(actions).toContain('clear')
    expect(actions).toContain('expand')
    expect(actions).toContain('set')
    expect(actions).toContain('cylinder')
    expect(manager.tabComplete('sel pos')).toEqual(['pos1', 'pos2'])
    expect(manager.tabComplete('sel pos1 ')).toEqual(['~'])
    expect(manager.tabComplete('sel expand ')).toEqual(['a', 'all', 'n', 'newest', 'o', 'oldest'])
    expect(manager.tabComplete('sel expand all ')).toEqual(['down', 'up', 'north', 'south', 'west', 'east'])
    expect(manager.tabComplete('sel cylinder stone ')).toEqual(['x', 'y', 'z'])
    expect(manager.tabComplete('sel set ')).toContain('minecraft:stone')
  })
})

describe('waypoints command', () => {
  it('saves, lists and selects waypoints', () => {
    const { host, manager } = setup()
    expect(manager.execute('wp')).toBeInstanceOf(WaypointsCommand)
    expect(texts(host)).toEqual(['No waypoints found'])

    host.logs.length = 0
    manager.execute('wp save home base')
    const home = [...host.waypoints.getByTag(WaypointTagClass.HOME)][0]!
    expect(home.getName()).toBe('base')
    expect(home.getLocation()).toEqual(new BetterBlockPos(10, 64, -3))
    expect(texts(host)).toEqual([`Waypoint added: ${waypointLine(home)}`])

    host.logs.length = 0
    manager.execute('wp s')
    const unnamed = [...host.waypoints.getByTag(WaypointTagClass.USER)][0]!
    expect(unnamed.getName()).toBe('')
    expect(unnamed.getLocation()).toEqual(new BetterBlockPos(10, 64, -3))
    expect(texts(host)).toEqual([`Waypoint added: USER <empty> @ ${new Date(unnamed.getCreationTimestamp()).toString()}`])

    host.logs.length = 0
    manager.execute('wp save home cave 1 2 3')
    const cave = [...host.waypoints.getByTag(WaypointTagClass.HOME)].find(w => w.getName() === 'cave')!
    expect(cave.getLocation()).toEqual(new BetterBlockPos(1, 2, 3))

    host.logs.length = 0
    manager.execute('wp list')
    const list = texts(host)
    expect(list[0]).toBe('All waypoints:')
    expect(list).toContain(waypointLine(home))
    expect(list).toContain(waypointLine(unnamed))
    expect(list).toContain(waypointLine(cave))
    expect(list).toContain('<< | >> 1/1')

    host.logs.length = 0
    manager.execute('wp list home')
    const byTag = texts(host)
    expect(byTag[0]).toBe('All waypoints by tag HOME:')
    expect(byTag).toContain(waypointLine(home))
    expect(byTag).not.toContain(waypointLine(unnamed))

    host.logs.length = 0
    manager.execute('wp info cave')
    const info = texts(host)
    expect(info[0]).toBe(waypointLine(cave))
    expect(info).toContain('Position: BetterBlockPos{x=1,y=2,z=3}')
    expect(info).toContain('Click to delete this waypoint')
    expect(info).toContain('Click to return to the waypoints list')

    host.logs.length = 0
    manager.execute('wp info bogus')
    expect(texts(host)).toEqual(['No waypoints found'])
  })

  it('sorts waypoints newest first', () => {
    const { host, manager } = setup()
    host.waypoints.addWaypoint(new Waypoint('old', WaypointTagClass.USER, new BetterBlockPos(1, 1, 1), 100))
    host.waypoints.addWaypoint(new Waypoint('new', WaypointTagClass.USER, new BetterBlockPos(3, 3, 3), 300))
    host.waypoints.addWaypoint(new Waypoint('mid', WaypointTagClass.USER, new BetterBlockPos(2, 2, 2), 200))

    manager.execute('wp list')
    const lines = texts(host).filter(line => line.startsWith('USER '))
    expect(lines).toEqual([
      `USER new @ ${new Date(300).toString()}`,
      `USER mid @ ${new Date(200).toString()}`,
      `USER old @ ${new Date(100).toString()}`
    ])
  })

  it('sets goals and paths to waypoints', () => {
    const { host, manager } = setup()
    manager.execute('wp save home base')
    host.customGoalProcess.setGoalCalls = []
    host.customGoalProcess.setGoalAndPathCalls = []
    host.logs.length = 0

    manager.execute('wp goal home')
    expect(host.customGoalProcess.setGoalCalls).toEqual([new GoalBlock(10, 64, -3)])
    expect(host.customGoalProcess.setGoalAndPathCalls).toEqual([])
    expect(texts(host)).toEqual(['Goal: GoalBlock{x=10,y=64,z=-3}'])

    host.logs.length = 0
    manager.execute('wp goto home')
    expect(host.customGoalProcess.setGoalAndPathCalls).toEqual([new GoalBlock(10, 64, -3)])
    expect(texts(host)).toEqual(['Going to: GoalBlock{x=10,y=64,z=-3}'])

    host.logs.length = 0
    manager.execute('wp g base')
    expect(host.customGoalProcess.setGoalCalls.at(-1)).toEqual(new GoalBlock(10, 64, -3))
  })

  it('handles multiple waypoints with pagination and @ timestamps', () => {
    const { host, manager } = setup()
    const older = new Waypoint('first', WaypointTagClass.HOME, new BetterBlockPos(1, 2, 3), 1000)
    const newer = new Waypoint('second', WaypointTagClass.HOME, new BetterBlockPos(4, 5, 6), 2000)
    host.waypoints.addWaypoint(older)
    host.waypoints.addWaypoint(newer)

    host.logs.length = 0
    manager.execute('wp goal home')
    const lines = texts(host)
    expect(lines).toContain('Multiple waypoints were found:')
    expect(lines).toContain(`HOME second @ ${new Date(2000).toString()}`)
    expect(lines).toContain(`HOME first @ ${new Date(1000).toString()}`)
    expect(lines).toContain('<< | >> 1/1')
    expect(host.customGoalProcess.setGoalCalls).toEqual([])

    host.logs.length = 0
    manager.execute('wp goal home @ 1000')
    expect(host.customGoalProcess.setGoalCalls).toEqual([new GoalBlock(1, 2, 3)])
    expect(texts(host)).toEqual(['Goal: GoalBlock{x=1,y=2,z=3}'])

    host.logs.length = 0
    manager.execute('wp goto home @ 9999')
    expect(texts(host)).toEqual(['Timestamp was specified but no waypoint was found'])
  })

  it('deletes, clears and restores waypoints', () => {
    const { host, manager } = setup()
    manager.execute('wp save home base')
    const home = [...host.waypoints.getByTag(WaypointTagClass.HOME)][0]!
    host.logs.length = 0

    manager.execute('wp delete base')
    expect(texts(host)).toEqual(['That waypoint has successfully been deleted, click to restore it'])
    expect(host.waypoints.getByTag(WaypointTagClass.HOME).size).toBe(0)

    host.logs.length = 0
    manager.execute('wp restore 1')
    expect(texts(host)).toEqual(['Restored 1 waypoints'])
    expect([...host.waypoints.getByTag(WaypointTagClass.HOME)]).toEqual([home])

    host.logs.length = 0
    manager.execute('wp save user a')
    manager.execute('wp save user b')
    host.logs.length = 0
    manager.execute('wp clear user')
    expect(texts(host)).toEqual(['Cleared 2 waypoints, click to restore them'])
    expect(host.waypoints.getByTag(WaypointTagClass.USER).size).toBe(0)

    host.logs.length = 0
    manager.execute('wp restore 2')
    expect(texts(host)).toEqual(['Restored 2 waypoints'])
    expect(host.waypoints.getByTag(WaypointTagClass.USER).size).toBe(2)

    host.logs.length = 0
    manager.execute('wp clear bogus')
    expect(texts(host)).toEqual(['Invalid tag, "bogus"'])
  })

  it('deletes and restores a specific waypoint by @ timestamp', () => {
    const { host, manager } = setup()
    const first = new Waypoint('one', WaypointTagClass.USER, new BetterBlockPos(1, 2, 3), 111)
    const second = new Waypoint('two', WaypointTagClass.USER, new BetterBlockPos(4, 5, 6), 222)
    host.waypoints.addWaypoint(first)
    host.waypoints.addWaypoint(second)

    host.logs.length = 0
    manager.execute('wp delete user @ 222')
    expect(texts(host)).toEqual(['That waypoint has successfully been deleted, click to restore it'])
    expect([...host.waypoints.getByTag(WaypointTagClass.USER)]).toEqual([first])

    host.logs.length = 0
    manager.execute('wp restore @ 222')
    expect(texts(host)).toEqual(['Restored 1 waypoints'])
    expect([...host.waypoints.getByTag(WaypointTagClass.USER)].map(w => w.getName())).toEqual(['one', 'two'])

    host.logs.length = 0
    manager.execute('wp restore')
    expect(texts(host).some(text => text.includes('Not enough arguments'))).toBe(true)
  })

  it('supports sethome and home aliases', () => {
    const { host, manager } = setup()
    manager.execute('sethome')
    expect(host.waypoints.getByTag(WaypointTagClass.HOME).size).toBe(1)
    expect(texts(host).at(-1)).toMatch(/^Waypoint added: HOME <empty> @ /)

    const home = [...host.waypoints.getByTag(WaypointTagClass.HOME)][0]!
    host.logs.length = 0
    manager.execute('home')
    expect(host.customGoalProcess.setGoalAndPathCalls).toEqual([new GoalBlock(home.getLocation())])
    expect(texts(host)).toEqual([`Going to: ${new GoalBlock(home.getLocation()).toString()}`])
  })

  it('tab completes actions, tags, names and relative positions', () => {
    const { host, manager } = setup()
    expect(manager.tabComplete('wp ')).toEqual([
      'c', 'clear', 'd', 'delete', 'g', 'get', 'goal', 'goto',
      'i', 'info', 'l', 'list', 'restore', 's', 'save', 'show'
    ])
    expect(manager.tabComplete('wp s')).toEqual(['s', 'save', 'show'])
    expect(manager.tabComplete('wp list ')).toEqual([
      'base', 'bed', 'death', 'home', 'spawn', 'user'
    ])

    manager.execute('wp save home castle')
    expect(manager.tabComplete('wp info ')).toContain('castle')
    expect(manager.tabComplete('wp info ')).toEqual(expect.arrayContaining([
      'home', 'base', 'death', 'bed', 'spawn', 'user'
    ]))
    expect(manager.tabComplete('wp info ca')).toEqual(['castle'])
    expect(manager.tabComplete('wp save home name 1 ')).toEqual(['~'])
  })
})

describe('utility commands', () => {
  it('saveall and reloadall dispatch to the cached world', () => {
    const { host, manager } = setup()
    expect(manager.execute('saveall')).toBeInstanceOf(SaveAllCommand)
    expect(host.playerContext.cachedWorld.saveCalls).toBe(1)
    expect(texts(host)).toEqual(['Saved'])

    host.logs.length = 0
    expect(manager.execute('reloadall')).toBeInstanceOf(ReloadAllCommand)
    expect(host.playerContext.cachedWorld.reloadCalls).toBe(1)
    expect(texts(host)).toEqual(['Reloaded'])

    host.logs.length = 0
    manager.execute('saveall extra')
    expect(texts(host)).toContain('Too many arguments (expected at most 0)')
    host.logs.length = 0
    manager.execute('reloadall extra')
    expect(texts(host)).toContain('Too many arguments (expected at most 0)')
  })

  it('gc invokes the runtime gc hook when present and logs upstream message', () => {
    const { host, manager } = setup()
    const globalWithGc = globalThis as typeof globalThis & { gc?: () => void }
    const previous = globalWithGc.gc
    const gcSpy = vi.fn()
    globalWithGc.gc = gcSpy
    try {
      expect(manager.execute('gc')).toBeInstanceOf(GcCommand)
      expect(gcSpy).toHaveBeenCalledTimes(1)
      expect(texts(host)).toEqual(['ok called System.gc()'])
    } finally {
      if (previous === undefined) {
        delete globalWithGc.gc
      } else {
        globalWithGc.gc = previous
      }
    }

    host.logs.length = 0
    manager.execute('gc extra')
    expect(texts(host)).toContain('Too many arguments (expected at most 0)')
  })

  it('repack dispatches to the world scanner and reports unavailable without one', () => {
    const { host, manager } = setup()
    expect(manager.execute('repack')).toBeInstanceOf(RepackCommand)
    expect(texts(host)).toEqual(['WorldScanner is not available'])
    expect(host.logs[0]?.color).toBe(ChatFormatting.RED)

    const calls: IPlayerContext[] = []
    host.worldScanner = {
      repack: (ctx: IPlayerContext) => {
        calls.push(ctx)
        return 7
      }
    }
    host.logs.length = 0
    manager.execute('rescan')
    expect(texts(host)).toEqual(['Queued 7 chunks for repacking'])
    expect(calls).toEqual([host.playerContext])

    host.logs.length = 0
    manager.execute('repack extra')
    expect(texts(host)).toContain('Too many arguments (expected at most 0)')
  })

  it('render explains it is not applicable in the headless port', () => {
    const { host, manager } = setup()
    expect(manager.execute('render')).toBeInstanceOf(RenderCommand)
    expect(texts(host)).toHaveLength(1)
    expect(texts(host)[0]).toContain('render')
    expect(texts(host)[0]).toContain('not applicable')
    expect(texts(host)[0]).toContain('headless')

    host.logs.length = 0
    manager.execute('render extra')
    expect(texts(host)).toContain('Too many arguments (expected at most 0)')
  })

  it('axis sets a GoalAxis without starting pathing', () => {
    const { host, manager } = setup()
    expect(manager.execute('axis')).toBeInstanceOf(AxisCommand)
    expect(host.customGoalProcess.goal).toBeInstanceOf(GoalAxis)
    expect(host.customGoalProcess.setGoalAndPathCalls).toEqual([])
    expect(texts(host)).toEqual(['Goal: GoalAxis'])

    host.logs.length = 0
    expect(manager.execute('highway')).toBeInstanceOf(AxisCommand)
    expect(texts(host)).toEqual(['Goal: GoalAxis'])

    host.logs.length = 0
    manager.execute('axis extra')
    expect(texts(host)).toContain('Too many arguments (expected at most 0)')
  })

  it('invert toggles the current goal and reports a missing goal', () => {
    const { host, manager } = setup()
    expect(manager.execute('invert')).toBeInstanceOf(InvertCommand)
    expect(texts(host)).toEqual(['No goal'])
    expect(host.logs[0]?.color).toBe(ChatFormatting.RED)

    host.customGoalProcess.setGoal(new GoalBlock(1, 2, 3))
    host.customGoalProcess.setGoalAndPathCalls = []
    host.logs.length = 0
    manager.execute('invert')
    const inverted = host.customGoalProcess.setGoalAndPathCalls.at(-1)!
    expect(inverted).toBeInstanceOf(GoalInverted)
    expect((inverted as GoalInverted).origin).toEqual(new GoalBlock(1, 2, 3))
    expect(texts(host)).toEqual(['Goal: GoalInverted{GoalBlock{x=1,y=2,z=3}}'])

    host.logs.length = 0
    manager.execute('invert')
    const restored = host.customGoalProcess.setGoalAndPathCalls.at(-1)!
    expect(restored).toEqual(new GoalBlock(1, 2, 3))
    expect(texts(host)).toEqual(['Goal: GoalBlock{x=1,y=2,z=3}'])

    host.logs.length = 0
    manager.execute('invert extra')
    expect(texts(host)).toContain('Too many arguments (expected at most 0)')
  })

  it('selection manager is wired and exposes selections for external use', () => {
    const { host, manager } = setup()
    const added = host.selectionManager.addSelection(
      new BetterBlockPos(0, 0, 0),
      new BetterBlockPos(1, 1, 1)
    )
    expect(manager.getBaritone().getSelectionManager().getSelections()).toEqual([added])
    // Sanity-check Selection API equivalence used by the command layer.
    expect(added).toBeInstanceOf(Selection)
    expect((added as Selection).shift(Direction.UP, 1).min()).toEqual(new BetterBlockPos(0, 1, 0))
  })
})
