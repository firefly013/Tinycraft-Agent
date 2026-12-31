import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Settings, Vec3i } from '../../src/api/Settings'
import type { IBaritoneCommandHost } from '../../src/api/command/IBaritoneCommandHost'
import type { ICommandManager } from '../../src/api/command/ICommandManager'
import { ChatFormatting } from '../../src/api/command/ChatFormatting'
import { CommandManager } from '../../src/command/manager/CommandManager'
import { BuildCommand } from '../../src/command/defaults/BuildCommand'
import { LitematicaCommand } from '../../src/command/defaults/LitematicaCommand'
import { SchematicaCommand } from '../../src/command/defaults/SchematicaCommand'
import { TunnelCommand } from '../../src/command/defaults/TunnelCommand'
import { SurfaceCommand } from '../../src/command/defaults/SurfaceCommand'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { BlockPos } from '../../src/api/utils/BlockPos'
import type { IBuilderProcess } from '../../src/api/process/IBuilderProcess'
import type { ISchematic } from '../../src/api/schematic/ISchematic'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import { GoalStrictDirection } from '../../src/api/pathing/goals/GoalStrictDirection'
import type { Goal } from '../../src/api/pathing/goals/Goal'
import type { ICustomGoalProcess } from '../../src/api/process/ICustomGoalProcess'
import type { IPathingBehavior } from '../../src/api/behavior/IPathingBehavior'
import type { ILookBehavior } from '../../src/api/behavior/ILookBehavior'
import type { IInputOverrideHandler } from '../../src/api/utils/IInputOverrideHandler'
import type { IWorldProvider } from '../../src/api/cache/IWorldProvider'
import type { IEventBus } from '../../src/api/event/listener/IEventBus'
import type { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import type { IPathingControlManager } from '../../src/api/pathing/calc/IPathingControlManager'
import type { ISelectionManager } from '../../src/api/selection/ISelectionManager'
import { SelectionManager } from '../../src/selection/SelectionManager'
import { FakeContext, FakeWorld } from '../process/processHelpers'
import { TestPlayer, fakeWorldData } from '../pathing/movement/helpers'
import { compressedNbt, mceditRoot, spongeRoot } from '../schematic/nbtFixtures'
import { DEFAULT_PRIORITY } from '../../src/api/process/IBaritoneProcess'

interface BuildCall {
  kind: 'schematic' | 'file'
  name: string
  schematic: ISchematic | string
  origin: Vec3i
}

class FakeBuilder {
  readonly buildCalls: BuildCall[] = []
  readonly clearCalls: Array<{ corner1: BlockPos, corner2: BlockPos }> = []
  readonly openLitematicCalls: number[] = []
  openSchematicCalls = 0
  fileBuildResult = true
  paused = false

  build (name: string, schematic: ISchematic | string, origin: Vec3i): boolean | void {
    this.buildCalls.push({
      kind: typeof schematic === 'string' ? 'file' : 'schematic',
      name,
      schematic,
      origin
    })
    if (typeof schematic === 'string') {
      return this.fileBuildResult
    }
  }

  buildOpenSchematic (): void {
    this.openSchematicCalls++
  }

  buildOpenLitematic (i: number): void {
    this.openLitematicCalls.push(i)
  }

  clearArea (corner1: BlockPos, corner2: BlockPos): void {
    this.clearCalls.push({ corner1, corner2 })
  }

  pause (): void {
    this.paused = true
  }

  resume (): void {
    this.paused = false
  }

  isPaused (): boolean {
    return this.paused
  }

  isActive (): boolean {
    return false
  }

  onTick (): null {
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
    return 'Builder'
  }

  getApproxPlaceable (): [] {
    return []
  }

  getMinLayer (): null {
    return null
  }

  getMaxLayer (): null {
    return null
  }
}

class FakeCustomGoalProcess {
  goal: Goal | null = null
  setGoalAndPathCalls: Array<Goal | null> = []
  setGoalCalls: Array<Goal | null> = []

  setGoal (goal: Goal | null): void {
    this.goal = goal
    this.setGoalCalls.push(goal)
  }

  path (): void {}

  getGoal (): Goal | null {
    return this.goal
  }

  mostRecentGoal (): Goal | null {
    return this.goal
  }

  setGoalAndPath (goal: Goal | null): void {
    this.goal = goal
    this.setGoalAndPathCalls.push(goal)
  }

  isActive (): boolean {
    return false
  }

  onTick (): null {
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
    return 'Custom Goal'
  }
}

class SeaLevelFakeWorld extends FakeWorld {
  constructor (private readonly level: number | null = null) {
    super()
  }

  getSeaLevel (): number {
    if (this.level === null) {
      throw new Error('no sea level configured')
    }
    return this.level
  }
}

class FakeHost implements IBaritoneCommandHost {
  bsi = null
  readonly settingsState = new Settings()
  readonly logs: Array<{ message: string, color: ChatFormatting | undefined }> = []
  readonly notifications: Array<{ message: string, error: boolean }> = []
  readonly builder = new FakeBuilder()
  builderAvailable = true
  readonly customGoalProcess = new FakeCustomGoalProcess()
  readonly selectionManager: ISelectionManager = new SelectionManager()
  readonly ctx: FakeContext
  commandManager!: CommandManager
  gameDirectory: string | undefined

  constructor (readonly settingsDir: string, world: FakeWorld = new FakeWorld(), player?: TestPlayer) {
    this.ctx = new FakeContext({
      world,
      player: player ?? new TestPlayer({ pos: { x: 0.5, y: 64, z: 0.5 }, yaw: 0 }),
      settings: this.settingsState,
      worldData: fakeWorldData()
    })
    this.gameDirectory = settingsDir
  }

  getGameDirectory (): string | undefined {
    return this.gameDirectory
  }

  getElytraProcess (): never {
    throw new Error('unused')
  }

  getBuilderProcess (): IBuilderProcess {
    return this.builderAvailable ? this.builder as unknown as IBuilderProcess : undefined as unknown as IBuilderProcess
  }

  getCustomGoalProcess (): ICustomGoalProcess {
    return this.customGoalProcess as unknown as ICustomGoalProcess
  }

  getCommandManager (): ICommandManager {
    return this.commandManager
  }

  getPlayerContext (): IPlayerContext {
    return this.ctx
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

  settingsFile (name = 'settings.txt'): string {
    return join(this.settingsDir, name)
  }

  saveSettings (): void {}

  getPathingBehavior (): IPathingBehavior {
    throw new Error('unused')
  }

  getLookBehavior (): ILookBehavior {
    throw new Error('unused')
  }

  getWorldProvider (): IWorldProvider {
    return { getCurrentWorld: () => null, ifWorldLoaded: () => {} }
  }

  getPathingControlManager (): IPathingControlManager {
    return {
      registerProcess: () => {},
      mostRecentInControl: () => null,
      mostRecentCommand: () => null
    } as unknown as IPathingControlManager
  }

  getInputOverrideHandler (): IInputOverrideHandler {
    return { clearAllKeys: () => {} } as unknown as IInputOverrideHandler
  }

  getGameEventHandler (): IEventBus {
    return {} as unknown as IEventBus
  }

  getSelectionManager (): ISelectionManager {
    return this.selectionManager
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
}

let dirs: string[] = []

afterEach(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true })
  }
  dirs = []
})

function setup (world: FakeWorld = new FakeWorld(), player?: TestPlayer): {
  host: FakeHost
  manager: CommandManager
  dir: string
  schematics: string
} {
  const dir = mkdtempSync(join(tmpdir(), 'baritone-buildcmd-'))
  dirs.push(dir)
  const schematics = join(dir, 'schematics')
  mkdirSync(schematics, { recursive: true })
  writeFileSync(join(schematics, 'test.schem'), compressedNbt(spongeRoot({
    width: 1,
    height: 1,
    length: 1,
    palette: { 'minecraft:stone': 0 },
    blockData: [0]
  })))
  writeFileSync(join(schematics, 'test.schematic'), compressedNbt(mceditRoot({
    width: 1,
    height: 1,
    length: 1,
    blocks: [1]
  })))
  writeFileSync(join(schematics, 'test.litematic'), compressedNbt({
    Version: { type: 'int', value: 7 },
    Regions: { type: 'compound', value: {} }
  }))
  writeFileSync(join(schematics, 'test.foo'), 'whatever')
  writeFileSync(join(schematics, 'notes.txt'), 'not a schematic')
  writeFileSync(join(schematics, 'rawfile'), 'no extension')
  const host = new FakeHost(dir, world, player)
  const manager = new CommandManager(host)
  host.commandManager = manager
  return { host, manager, dir, schematics }
}

function texts (host: FakeHost): string[] {
  return host.logs.map(entry => entry.message)
}

describe('build command', () => {
  it('loads a schematic file relative to <gameDirectory>/schematics and logs origin', () => {
    const { host, manager, schematics } = setup()
    expect(manager.execute('build test.schem')).toBeInstanceOf(BuildCommand)
    expect(host.builder.buildCalls).toHaveLength(1)
    const call = host.builder.buildCalls[0]!
    expect(call.kind).toBe('file')
    expect(call.name).toBe('test.schem')
    expect(call.schematic).toBe(join(schematics, 'test.schem'))
    expect(call.origin).toEqual(new BetterBlockPos(0, 64, 0))
    expect(texts(host)).toEqual([
      'Successfully loaded schematic for building',
      'Origin: BetterBlockPos{x=0,y=64,z=0}'
    ])
  })

  it('resolves relative origin coordinates and falls back to schematicFallbackExtension', () => {
    const { host, manager, schematics } = setup()
    host.settingsState.schematicFallbackExtension.value = 'schem'
    manager.execute('build test ~2 ~1 ~-1')
    expect(host.builder.buildCalls).toHaveLength(1)
    expect(host.builder.buildCalls[0]!.schematic).toBe(join(schematics, 'test.schem'))
    expect(host.builder.buildCalls[0]!.origin).toEqual(new BetterBlockPos(2, 65, -1))
    manager.execute('build test 1 65 -2')
    expect(host.builder.buildCalls[1]!.origin).toEqual(new BetterBlockPos(1, 65, -2))
  })

  it('reports missing, unknown and unsupported files with upstream messages', () => {
    const { host, manager, schematics } = setup()
    manager.execute('build missing')
    expect(texts(host)).toContain(`Cannot find ${join(schematics, 'missing.schematic')}`)

    host.logs.length = 0
    manager.execute('build notes.txt')
    expect(texts(host)).toEqual([
      'Unsupported schematic format. Reckognized file extensions are: litematic, schem, schematic'
    ])

    host.logs.length = 0
    manager.execute('build rawfile')
    expect(texts(host)).toEqual([
      `Cannot load ${join(schematics, 'rawfile.schematic')} because I do not know which schematic format ` +
      'that is. Please rename the file to include the correct file extension.'
    ])

    host.logs.length = 0
    host.builder.fileBuildResult = false
    manager.execute('build test.schem')
    expect(texts(host)).toEqual([
      "Couldn't load the schematic. Either your schematic is corrupt or this is a bug."
    ])

    host.logs.length = 0
    host.builderAvailable = false
    manager.execute('build test.schem')
    expect(texts(host)).toEqual(['BuilderProcess is not available'])
  })

  it('validates argument counts', () => {
    const { host, manager } = setup()
    manager.execute('build')
    expect(texts(host)).toContain('Error at argument #<unknown>: Expected RelativeFile')
    host.logs.length = 0
    manager.execute('build test.schem 1 2 3 4')
    expect(texts(host)).toEqual(['Too many arguments (expected at most 4)'])
  })

  it('tab-completes schematic files and relative coordinates', () => {
    const { manager } = setup()
    const files = manager.tabComplete('build ')
    expect(files).toContain('test.schem')
    expect(files).toContain('test.litematic')
    expect(files).toContain('notes.txt')
    expect(manager.tabComplete('build test.schem ')).toContain('~')
  })
})

describe('litematica and schematica commands', () => {
  it('litematica keeps the upstream placement index form and adds file-path form', () => {
    const { host, manager, schematics } = setup()
    expect(manager.execute('litematica')).toBeInstanceOf(LitematicaCommand)
    expect(host.builder.openLitematicCalls).toEqual([0])
    manager.execute('litematica 2')
    expect(host.builder.openLitematicCalls).toEqual([0, 1])
    manager.execute('litematica 1 2')
    expect(texts(host)).toContain('Too many arguments (expected at most 1)')

    host.logs.length = 0
    host.builder.buildCalls.length = 0
    manager.execute('litematica test.litematic')
    expect(host.builder.buildCalls).toHaveLength(1)
    expect(host.builder.buildCalls[0]!.schematic).toBe(join(schematics, 'test.litematic'))
    expect(texts(host)).toContain('Successfully loaded schematic for building')

    manager.execute('litematica test 3 64 4')
    expect(host.builder.buildCalls[1]!.schematic).toBe(join(schematics, 'test.litematic'))
    expect(host.builder.buildCalls[1]!.origin).toEqual(new BetterBlockPos(3, 64, 4))
  })

  it('schematica is omitted from DefaultCommands but its class supports open + file paths', () => {
    const { host, manager, schematics } = setup()
    expect(manager.getCommand('schematica')).toBe(null)
    manager.getRegistry().register(new SchematicaCommand(host))
    expect(manager.execute('schematica')).toBeInstanceOf(SchematicaCommand)
    expect(host.builder.openSchematicCalls).toBe(1)
    manager.execute('schematica test.schematic')
    expect(host.builder.buildCalls).toHaveLength(1)
    expect(host.builder.buildCalls[0]!.schematic).toBe(join(schematics, 'test.schematic'))
    expect(texts(host)).toContain('Successfully loaded schematic for building')
  })
})

describe('tunnel command', () => {
  it('with no args sets a GoalStrictDirection in the player facing direction', () => {
    const player = new TestPlayer({ pos: { x: 0.5, y: 64, z: 0.5 }, yaw: 0 })
    const { host, manager } = setup(new FakeWorld(), player)
    expect(manager.execute('tunnel')).toBeInstanceOf(TunnelCommand)
    expect(host.customGoalProcess.setGoalAndPathCalls).toHaveLength(1)
    const goal = host.customGoalProcess.setGoalAndPathCalls[0]
    expect(goal).toBeInstanceOf(GoalStrictDirection)
    expect((goal as GoalStrictDirection).dx).toBe(0)
    expect((goal as GoalStrictDirection).dz).toBe(1)
    expect(texts(host)).toEqual([
      'Goal: GoalStrictDirection{x=0, y=64, z=0, dx=0, dz=1}'
    ])
  })

  it('creates a clearArea corridor with height/width/depth and validates limits', () => {
    const player = new TestPlayer({ pos: { x: 0.5, y: 64, z: 0.5 }, yaw: 0 })
    const { host, manager } = setup(new FakeWorld(), player)
    expect(manager.execute('tunnel 3 3 5')).toBeInstanceOf(TunnelCommand)
    expect(host.builder.clearCalls).toHaveLength(1)
    expect(host.builder.clearCalls[0]!.corner1).toEqual(new BlockPos(1, 64, 0))
    expect(host.builder.clearCalls[0]!.corner2).toEqual(new BlockPos(-1, 66, 5))
    expect(texts(host)).toEqual([
      'Creating a tunnel 3 block(s) high, 3 block(s) wide, and 5 block(s) deep'
    ])

    // yaw -90 => EAST; odd width adds one block on the far side
    player.yaw = -90
    host.logs.length = 0
    manager.execute('tunnel 2 2 3')
    expect(host.builder.clearCalls).toHaveLength(2)
    expect(host.builder.clearCalls[1]!.corner1).toEqual(new BlockPos(0, 64, 0))
    expect(host.builder.clearCalls[1]!.corner2).toEqual(new BlockPos(3, 65, 1))
    expect(texts(host)).toEqual([
      'Creating a tunnel 2 block(s) high, 2 block(s) wide, and 3 block(s) deep'
    ])

    host.logs.length = 0
    manager.execute('tunnel 1 1 1')
    expect(texts(host)).toEqual([
      'Width and depth must at least be 1 block; Height must at least be 2 blocks, and cannot be greater than the build limit.'
    ])
    expect(host.builder.clearCalls).toHaveLength(2)

    host.logs.length = 0
    manager.execute('tunnel 400 1 1')
    expect(texts(host)).toEqual([
      'Width and depth must at least be 1 block; Height must at least be 2 blocks, and cannot be greater than the build limit.'
    ])

    host.logs.length = 0
    manager.execute('tunnel 1 2 3 4')
    expect(texts(host)).toEqual(['Too many arguments (expected at most 3)'])
  })
})

describe('surface command', () => {
  it('finds the first non-air block above the sea level and paths above it', () => {
    const world = new SeaLevelFakeWorld(63)
    world.set(0, 70, 0, 'stone')
    const player = new TestPlayer({ pos: { x: 0.5, y: 60, z: 0.5 } })
    const { host, manager } = setup(world, player)
    expect(manager.execute('surface')).toBeInstanceOf(SurfaceCommand)
    expect(host.customGoalProcess.setGoalAndPathCalls).toEqual([new GoalBlock(0, 71, 0)])
    expect(texts(host)).toEqual(['Going to: GoalBlock{x=0,y=71,z=0}'])

    host.customGoalProcess.setGoalAndPathCalls = []
    host.logs.length = 0
    expect(manager.execute('top')).toBeInstanceOf(SurfaceCommand)
    expect(host.customGoalProcess.setGoalAndPathCalls).toEqual([new GoalBlock(0, 71, 0)])
  })

  it('reports already being at the surface or no higher location', () => {
    const world = new SeaLevelFakeWorld(63)
    const highPlayer = new TestPlayer({ pos: { x: 0.5, y: 70, z: 0.5 } })
    const { host, manager } = setup(world, highPlayer)
    manager.execute('surface')
    expect(texts(host)).toEqual(['Already at surface'])
    expect(host.customGoalProcess.setGoalAndPathCalls).toEqual([])

    const lowWorld = new SeaLevelFakeWorld(63)
    const lowPlayer = new TestPlayer({ pos: { x: 0.5, y: 60, z: 0.5 } })
    const second = setup(lowWorld, lowPlayer)
    second.manager.execute('surface extra')
    expect(texts(second.host)).toEqual(['No higher location found'])
    expect(second.host.customGoalProcess.setGoalAndPathCalls).toEqual([])
  })

  it('uses the dimension sea level fallback when WorldLike.getSeaLevel is absent', () => {
    const world = new FakeWorld()
    world.set(0, 50, 0, 'stone')
    const player = new TestPlayer({ pos: { x: 0.5, y: 40, z: 0.5 } })
    const { host, manager } = setup(world, player)
    // overworld fallback sea level 63 means the block at y=50 is skipped
    manager.execute('surface')
    expect(texts(host)).toEqual(['No higher location found'])
    world.set(0, 70, 0, 'stone')
    host.logs.length = 0
    manager.execute('surface')
    expect(texts(host)).toEqual(['Going to: GoalBlock{x=0,y=71,z=0}'])
  })
})
