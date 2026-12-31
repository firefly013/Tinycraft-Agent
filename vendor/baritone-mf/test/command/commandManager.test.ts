import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Settings } from '../../src/api/Settings'
import type { IBaritoneCommandHost } from '../../src/api/command/IBaritoneCommandHost'
import { ChatFormatting } from '../../src/api/command/ChatFormatting'
import type { ICommandManager } from '../../src/api/command/ICommandManager'
import type { IElytraProcess } from '../../src/api/process/IElytraProcess'
import { Command } from '../../src/command/Command'
import { CommandManager } from '../../src/command/manager/CommandManager'
import { CommandAlias } from '../../src/command/defaults/CommandAlias'
import { VersionCommand } from '../../src/command/defaults/VersionCommand'
import { GotoCommand } from '../../src/command/defaults/GotoCommand'
import { GoalCommand } from '../../src/command/defaults/GoalCommand'
import { HelpCommand } from '../../src/command/defaults/HelpCommand'
import { SetCommand } from '../../src/command/defaults/SetCommand'
import { PathCommand } from '../../src/command/defaults/PathCommand'
import { ProcCommand } from '../../src/command/defaults/ProcCommand'
import { ETACommand } from '../../src/command/defaults/ETACommand'
import { ForceCancelCommand } from '../../src/command/defaults/ForceCancelCommand'
import { IPathingBehavior } from '../../src/api/behavior/IPathingBehavior'
import type { IPathExecutor } from '../../src/api/pathing/path/IPathExecutor'
import type { IPathFinder } from '../../src/api/pathing/calc/IPathFinder'
import type { IPathingControlManager } from '../../src/api/pathing/calc/IPathingControlManager'
import type { ICustomGoalProcess } from '../../src/api/process/ICustomGoalProcess'
import type { IGetToBlockProcess } from '../../src/api/process/IGetToBlockProcess'
import { DEFAULT_PRIORITY, type IBaritoneProcess } from '../../src/api/process/IBaritoneProcess'
import type { IBuilderProcess } from '../../src/api/process/IBuilderProcess'

type IBaritoneProcessForTest = IBuilderProcess
import { PathingCommand } from '../../src/api/process/PathingCommand'
import { PathingCommandType } from '../../src/api/process/PathingCommandType'
import type { Goal } from '../../src/api/pathing/goals/Goal'
import { GoalBlock, GoalXZ, GoalYLevel } from '../../src/api/pathing/goals'
import type { IInputOverrideHandler } from '../../src/api/utils/IInputOverrideHandler'
import type { IWorldProvider } from '../../src/api/cache/IWorldProvider'
import type { IEventBus } from '../../src/api/event/listener/IEventBus'
import { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { Rotation } from '../../src/api/utils/Rotation'
import { BlockOptionalMeta } from '../../src/api/utils/BlockOptionalMeta'
import { Blocks } from '../../src/utils/BlockState'
import { SettingsUtil, SETTINGS_DEFAULT_NAME } from '../../src/api/utils/SettingsUtil'
import { SelectionManager } from '../../src/selection/SelectionManager'
import { ChatEvent } from '../../src/api/event/events/ChatEvent'
import { ExampleBaritoneControl } from '../../src/command/ExampleBaritoneControl'
import type { BlockStateInterface } from '../../src/utils/BlockStateInterface'

class FakePlayerContext extends IPlayerContext {
  constructor (private readonly feet: BetterBlockPos) {
    super()
  }

  override playerFeet (): BetterBlockPos {
    return this.feet
  }

  override playerRotations (): Rotation {
    return new Rotation(0, 0)
  }

  player (): never {
    throw new Error('unused')
  }

  playerController (): never {
    throw new Error('unused')
  }

  world (): never {
    throw new Error('unused')
  }

  worldData (): never {
    throw new Error('unused')
  }

  objectMouseOver (): null {
    return null
  }

  viewerPos (): BetterBlockPos {
    return this.feet
  }

  entities (): never {
    throw new Error('unused')
  }
}

class FakePathingBehavior extends IPathingBehavior {
  segmentTicks: number | null = null
  goalTicks: number | null = null
  cancelCalls = 0
  forceCancelCalls = 0

  override ticksRemainingInSegment (_includeCurrentMovement = true): number | null {
    return this.segmentTicks
  }

  estimatedTicksToGoal (): number | null {
    return this.goalTicks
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
  pathCalls = 0
  setGoalCalls: Array<Goal | null> = []
  setGoalAndPathCalls: Array<Goal | null> = []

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

class FakeHost implements IBaritoneCommandHost {
  bsi: BlockStateInterface | null = null
  readonly settingsState = new Settings()
  readonly playerContext = new FakePlayerContext(new BetterBlockPos(10, 64, -3))
  readonly pathingBehavior = new FakePathingBehavior()
  readonly customGoalProcess = new FakeCustomGoalProcess()
  readonly controlManager = new FakeControlManager()
  readonly clearAllKeys = vi.fn()
  readonly logs: Array<{ message: string, color: ChatFormatting | undefined }> = []
  readonly notifications: Array<{ message: string, error: boolean }> = []
  readonly saveCalls: string[] = []
  readonly selectionManager = new SelectionManager()
  commandManager: CommandManager | undefined

  getToBlockProcess: { getToBlock(destination: BlockOptionalMeta): void, isActive(): boolean, blacklistClosest(): boolean } | undefined

  getGetToBlockProcess (): IGetToBlockProcess {
    // undefined models a host without a GetToBlockProcess for the command error-path test.
    return this.getToBlockProcess as unknown as IGetToBlockProcess
  }
  builderProcessProvider?: () => IBaritoneProcessForTest

  getBuilderProcess (): IBuilderProcess {
    return this.builderProcessProvider?.() as unknown as IBuilderProcess
  }
  getWorldScanner?: () => { repack(ctx: IPlayerContext): number }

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

  getCustomGoalProcess (): ICustomGoalProcess {
    return this.customGoalProcess
  }

  getMineProcess (): never {
    throw new Error('unused')
  }

  getWorldProvider (): IWorldProvider {
    return {
      getCurrentWorld: () => null,
      ifWorldLoaded: () => {}
    }
  }

  getElytraProcess (): IElytraProcess {
    return {
      isLoaded: () => true,
      isActive: () => false,
      pathTo: () => {},
      repackChunks: () => {},
      resetState: () => {},
      currentDestination: () => null,
      getPath: () => [],
      isSafeToCancel: () => true,
      onTick: () => null,
      isTemporary: () => false,
      onLostControl: () => {},
      priority: () => 0,
      displayName: () => 'INACTIVE',
      displayName0: () => 'Elytra - Flying'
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

  getSelectionManager (): SelectionManager {
    return this.selectionManager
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
  const dir = mkdtempSync(join(tmpdir(), 'baritone-command-'))
  dirs.push(dir)
  const host = new FakeHost(dir)
  const manager = new CommandManager(host)
  host.commandManager = manager
  return { host, manager, dir }
}

function texts (host: FakeHost): string[] {
  return host.logs.map(entry => entry.message)
}

class DemoProcess implements IBaritoneProcess {
  constructor (
    private readonly priorityValue = -0.5,
    private readonly temporary = true,
    private readonly name = 'Demo Display'
  ) {}

  isActive (): boolean {
    return true
  }

  onTick (_calcFailed: boolean, _isSafeToCancel: boolean): PathingCommand | null {
    return null
  }

  isTemporary (): boolean {
    return this.temporary
  }

  onLostControl (): void {}

  priority (): number {
    return this.priorityValue
  }

  displayName (): string {
    return this.name
  }

  displayName0 (): string {
    return 'Demo'
  }
}

describe('CommandManager registration and dispatch', () => {
  it('registers all phase-1 commands and aliases in upstream order', () => {
    const { manager } = setup()
    const names = manager.getRegistry().descendingStream().flatMap(command => command.getNames())
    expect(names).toEqual([
      'help',
      '?',
      'set',
      'setting',
      'settings',
      'modified',
      'mod',
      'baritone',
      'modifiedsettings',
      'reset',
      'goal',
      'goto',
      'path',
      'proc',
      'eta',
      'version',
      'repack',
      'rescan',
      'build',
      'litematica',
      'come',
      'axis',
      'highway',
      'forcecancel',
      'gc',
      'invert',
      'tunnel',
      'render',
      'farm',
      'follow',
      'pickup',
      'explorefilter',
      'reloadall',
      'saveall',
      'explore',
      'blacklist',
      'find',
      'mine',
      'click',
      'surface',
      'top',
      'thisway',
      'forward',
      'waypoints',
      'waypoint',
      'wp',
      'sethome',
      'home',
      'sel',
      'selection',
      's',
      'elytra',
      'pause',
      'p',
      'paws',
      'resume',
      'r',
      'unpause',
      'unpaws',
      'paused',
      'cancel',
      'c',
      'stop',
    ])
    expect(manager.getRegistry().entries[0]?.getNames()[0]).toBe('cancel')
  })

  it('finds commands case-insensitively and exposes command metadata', () => {
    const { manager } = setup()
    expect(manager.getCommand('GOTO')).toBeInstanceOf(GotoCommand)
    expect(manager.getCommand('goal')).toBeInstanceOf(GoalCommand)
    expect(manager.getCommand('help')).toBeInstanceOf(HelpCommand)
    expect(manager.getCommand('set')).toBeInstanceOf(SetCommand)
    expect(manager.getCommand('path')).toBeInstanceOf(PathCommand)
    expect(manager.getCommand('proc')).toBeInstanceOf(ProcCommand)
    expect(manager.getCommand('eta')).toBeInstanceOf(ETACommand)
    expect(manager.getCommand('version')).toBeInstanceOf(VersionCommand)
    expect(manager.getCommand('forcecancel')).toBeInstanceOf(ForceCancelCommand)
    expect(manager.getCommand('modified')).toBeInstanceOf(CommandAlias)
    expect(manager.getCommand('nope')).toBe(null)

    const modified = manager.getCommand('modified') as CommandAlias
    expect(modified.getShortDesc()).toBe('List modified settings')
    expect(modified.getLongDesc()).toEqual(['This command is an alias, for: set modified ...'])
    expect(modified.target).toBe('set modified')
    const reset = manager.getCommand('reset') as CommandAlias
    expect(reset.getNames()).toEqual(['reset'])
    expect(reset.getShortDesc()).toBe('Reset all settings or just one')
    expect(reset.target).toBe('set reset')

    for (const command of manager.getRegistry().entries) {
      expect(command.getNames().every(name => name === name.toLowerCase())).toBe(true)
      expect(typeof command.getShortDesc()).toBe('string')
      expect(Array.isArray(command.getLongDesc())).toBe(true)
      expect(command.hiddenFromHelp()).toBe(false)
    }
  })

  it('silently returns null for unknown commands (upstream CommandManager#execute)', () => {
    const { host, manager } = setup()
    expect(manager.execute('unknown')).toBe(null)
    expect(texts(host)).toEqual([])

    expect(manager.execute('')).toBe(null)
    expect(manager.execute('   ')).toBe(null)
    expect(texts(host)).toEqual([])
  })

  it('accepts the configured chat prefix on the programmatic entry points', () => {
    const { host, manager } = setup()
    const command = manager.execute('#goto 1 64 2')
    expect(command).toBeInstanceOf(GotoCommand)
    expect(host.customGoalProcess.setGoalAndPathCalls).toEqual([new GoalBlock(1, 64, 2)])

    host.customGoalProcess.setGoalAndPathCalls = []
    expect(manager.executeArgs(['#goto', '~', '~', '~'])).toBeInstanceOf(GotoCommand)
    expect(host.customGoalProcess.setGoalAndPathCalls).toEqual([new GoalBlock(10, 64, -3)])

    const logsBefore = host.logs.length
    expect(manager.execute('#nope')).toBe(null)
    expect(host.logs.length).toBe(logsBefore)

    host.settings().prefix.value = '!'
    host.customGoalProcess.setGoalAndPathCalls = []
    expect(manager.execute('!goto 1 2 3')).toBeInstanceOf(GotoCommand)
    expect(host.customGoalProcess.setGoalAndPathCalls).toEqual([new GoalBlock(1, 2, 3)])
    expect(manager.execute('#goto 1 2 3')).toBe(null)
  })

  it('supports executeArgs for programmatic invocations', () => {
    const { host, manager } = setup()
    expect(manager.executeArgs([])).toBe(null)
    expect(manager.executeArgs(['goto', '1', '64', '2'])).toBeInstanceOf(GotoCommand)
    expect(host.customGoalProcess.setGoalAndPathCalls).toEqual([new GoalBlock(1, 64, 2)])
  })

  it('handles exceptions thrown by commands and wraps non-command errors', () => {
    const { host, manager } = setup()
    const label = 'boom'
    manager.getRegistry().register(new (class extends Command {
      constructor () {
        super(host, label)
      }

      execute (): void {
        throw new Error('unexpected failure')
      }

      tabComplete (): string[] {
        return []
      }

      getShortDesc (): string {
        return 'test'
      }

      getLongDesc (): string[] {
        return []
      }
    })())

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(manager.execute('boom')).not.toBe(null)
      expect(texts(host)).toContain(
        "An unhandled exception occurred. The error is in your game's log, please report this at https://github.com/cabaletta/baritone/issues"
      )
      expect(host.logs.at(-1)?.color).toBe(ChatFormatting.RED)
      expect(errorSpy).toHaveBeenCalled()
    } finally {
      errorSpy.mockRestore()
    }
  })
})

describe('goto and goal commands', () => {
  it('goto resolves absolute and relative coordinates to goals', () => {
    const { host, manager } = setup()
    expect(manager.execute('goto 1 64 2')).toBeInstanceOf(GotoCommand)
    expect(host.customGoalProcess.setGoalAndPathCalls).toEqual([new GoalBlock(1, 64, 2)])
    expect(texts(host)).toContain('Going to: GoalBlock{x=1,y=64,z=2}')

    host.customGoalProcess.setGoalAndPathCalls = []
    manager.execute('goto ~ ~ ~')
    manager.execute('goto ~ ~')
    manager.execute('goto ~')
    manager.execute('goto ~5 ~-2 ~10')
    manager.execute('goto 1 64')
    expect(host.customGoalProcess.setGoalAndPathCalls).toEqual([
      new GoalBlock(10, 64, -3),
      new GoalXZ(10, -3),
      new GoalYLevel(64),
      new GoalBlock(15, 62, 7),
      new GoalXZ(1, 64)
    ])
    expect(texts(host)).toContain('Going to: GoalBlock{x=10,y=64,z=-3}')
    expect(texts(host)).toContain('Going to: GoalYLevel{y=64}')
  })

  it('goto rejects too many coordinate arguments', () => {
    const { host, manager } = setup()
    expect(manager.execute('goto 1 64 2 3')).toBeInstanceOf(GotoCommand)
    expect(host.customGoalProcess.setGoalAndPathCalls).toEqual([])
    const error = host.logs.find(entry => entry.message === 'Too many arguments (expected at most 3)')
    expect(error).toBeDefined()
    expect(error?.color).toBe(ChatFormatting.RED)
  })

  it('goto delegates block destinations to the GetToBlockProcess hook', () => {
    const { host, manager } = setup()
    const calls: BlockOptionalMeta[] = []
    host.getToBlockProcess = {
      getToBlock: (destination: BlockOptionalMeta) => calls.push(destination),
      isActive: () => true,
      blacklistClosest: () => true
    }

    manager.execute('goto stone')
    manager.execute('goto oak_stairs[facing=east,half=top]')
    expect(calls).toHaveLength(2)
    expect(calls[0]?.getBlock()).toBe(Blocks.STONE)
    expect(calls[1]?.getBlock().name).toBe('oak_stairs')
    expect(calls[1]!.getAnyBlockState()!.getValue('facing')).toBe('east')
    expect(calls[1]!.getAnyBlockState()!.getValue('half')).toBe('top')

    manager.execute('goto stone extra')
    expect(texts(host)).toContain('Too many arguments (expected at most 1)')
  })

  it('goto reports when no GetToBlockProcess is available', () => {
    const { host, manager } = setup()
    expect(manager.execute('goto stone')).toBeInstanceOf(GotoCommand)
    expect(texts(host)).toContain('GetToBlockProcess is not available')
  })

  it('goto with no arguments produces the upstream argument error', () => {
    const { host, manager } = setup()
    manager.execute('goto')
    expect(texts(host)).toContain('Error at argument #<unknown>: Expected ForBlockOptionalMeta')
  })

  it('goal sets relative goals and clears them', () => {
    const { host, manager } = setup()
    expect(manager.execute('goal clear')).toBeInstanceOf(GoalCommand)
    expect(texts(host)).toContain('There was no goal to clear')
    expect(host.customGoalProcess.goal).toBe(null)

    manager.execute('goal 1 2 3')
    expect(host.customGoalProcess.goal).toEqual(new GoalBlock(1, 2, 3))
    expect(texts(host)).toContain('Goal: GoalBlock{x=1,y=2,z=3}')

    manager.execute('goal ~ ~ ~')
    expect(host.customGoalProcess.goal).toEqual(new GoalBlock(10, 64, -3))
    manager.execute('goal ~ ~')
    expect(host.customGoalProcess.goal).toEqual(new GoalXZ(10, -3))
    manager.execute('goal ~')
    expect(host.customGoalProcess.goal).toEqual(new GoalYLevel(64))
    manager.execute('goal')
    expect(host.customGoalProcess.goal).toEqual(new GoalBlock(10, 64, -3))

    host.customGoalProcess.setGoalCalls = []
    manager.execute('goal clear')
    expect(host.customGoalProcess.goal).toBe(null)
    expect(host.customGoalProcess.setGoalCalls).toEqual([null])
    expect(texts(host)).toContain('Cleared goal')

    expect(manager.execute('goal reset')).toBeInstanceOf(GoalCommand)
    expect(texts(host)).toContain('There was no goal to clear')
  })

  it('goal enforces argument limits', () => {
    const { host, manager } = setup()
    manager.execute('goal 1 2 3 4')
    expect(texts(host)).toContain('Too many arguments (expected at most 3)')
    manager.execute('goal clear extra')
    expect(texts(host)).toContain('Too many arguments (expected at most 1)')
  })
})

describe('set command', () => {
  it('sets a setting, logs old value and saves settings.txt', () => {
    const { host, manager } = setup()
    expect(manager.execute('set allowParkour true')).toBeInstanceOf(SetCommand)
    expect(host.settings().allowParkour.value).toBe(true)
    expect(host.saveCalls).toHaveLength(1)
    expect(readFileSync(host.settingsFile(), 'utf8')).toBe('allowParkour true\n')
    expect(texts(host)).toEqual([
      'Successfully set allowParkour to true',
      'Old value: false'
    ])
  })

  it('views a setting value and still saves at the end like upstream', () => {
    const { host, manager } = setup()
    manager.execute('set allowParkour')
    expect(texts(host)).toEqual([
      'Value of setting allowParkour:',
      'false'
    ])
    expect(host.saveCalls).toHaveLength(1)
  })

  it('handles unknown settings, java-only settings and invalid values', () => {
    const { host, manager } = setup()
    manager.execute('set notASetting true')
    expect(texts(host)).toContain('Error at argument #1: Expected a valid setting')
    expect(host.saveCalls).toHaveLength(0)

    manager.execute('set allowJumpAt256 true')
    const javaOnly = host.logs.find(
      entry => entry.message === 'Setting allowJumpAt256 can only be used via the api.'
    )
    expect(javaOnly).toBeDefined()
    expect(javaOnly?.color).toBe(ChatFormatting.RED)
    expect(host.saveCalls).toHaveLength(0)

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      manager.execute('set maxFallHeightNoWater abc')
      expect(texts(host)).toContain('Error at argument #2: Expected a valid value')
      expect(host.settings().maxFallHeightNoWater.value).toBe(3)
      expect(host.saveCalls).toHaveLength(0)
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('toggles boolean settings and rejects non-boolean toggles', () => {
    const { host, manager } = setup()
    manager.execute('set toggle allowParkour')
    expect(host.settings().allowParkour.value).toBe(true)
    expect(texts(host)).toEqual([
      'Toggled setting allowParkour to true',
      'Old value: false'
    ])
    expect(host.saveCalls).toHaveLength(1)

    manager.execute('set toggle prefix')
    expect(texts(host)).toContain(
      'Error at argument #2: Expected a toggleable setting, but got some other setting instead'
    )
    expect(host.settings().prefix.value).toBe('#')
  })

  it('resets one setting or all settings', () => {
    const { host, manager } = setup()
    host.settings().allowParkour.value = true
    host.settings().allowSprint.value = false

    manager.execute('set reset allowParkour')
    expect(host.settings().allowParkour.value).toBe(false)
    expect(texts(host)).toEqual([
      'Successfully reset allowParkour to false',
      'Old value: true'
    ])

    host.settings().allowParkour.value = true
    manager.execute('set reset')
    expect(texts(host)).toContain(
      "Please specify 'all' as an argument to reset to confirm you'd really like to do this"
    )
    expect(texts(host)).toContain(
      "ALL settings will be reset. Use the 'set modified' or 'modified' commands to see what will be reset."
    )
    expect(texts(host)).toContain(
      "Specify a setting name instead of 'all' to only reset one setting"
    )
    expect(host.settings().allowParkour.value).toBe(true)
    const savesBeforeAll = host.saveCalls.length

    manager.execute('set reset all')
    expect(host.settings().allowParkour.value).toBe(false)
    expect(host.settings().allowSprint.value).toBe(true)
    expect(texts(host)).toContain('All settings have been reset to their default values')
    expect(host.saveCalls.length).toBe(savesBeforeAll + 1)
    expect(readFileSync(host.settingsFile(), 'utf8')).toBe('')
  })

  it('saves and reloads settings from the default or a custom file', () => {
    const { host, manager, dir } = setup()
    manager.execute('set allowParkour true')
    manager.execute('set save')
    expect(texts(host)).toContain('Settings saved')

    host.settings().allowParkour.value = false
    host.settings().allowSprint.value = false
    manager.execute('set load')
    expect(texts(host)).toContain('Settings reloaded from settings.txt')
    expect(host.settings().allowParkour.value).toBe(true)
    expect(host.settings().allowSprint.value).toBe(true)

    writeFileSync(join(dir, 'custom.txt'), 'allowSprint false\n')
    manager.execute('set load custom.txt')
    expect(texts(host)).toContain('Settings reloaded from custom.txt')
    expect(host.settings().allowSprint.value).toBe(false)
  })

  it('lists modified settings and paginates all settings', () => {
    const { host, manager } = setup()
    host.settings().allowParkour.value = true
    manager.execute('set modified')
    expect(texts(host)).toContain('All modified settings:')
    expect(texts(host)).toContain('allowParkour (Boolean)')
    expect(texts(host)).toContain('<< | >> 1/1')

    manager.execute('set modified parkour')
    expect(texts(host)).toContain("All modified settings containing the string 'parkour':")

    manager.execute('set list')
    expect(texts(host)).toContain('All settings:')
    const nonJavaOnly = host.settings().allSettings.filter(s => !s.isJavaOnly()).length
    const maxPage = Math.floor((nonJavaOnly - 1) / 8) + 1
    expect(texts(host)).toContain(`<< | >> 1/${maxPage}`)

    manager.execute('set list 999')
    expect(texts(host)).toContain(
      `Error at argument #2: Expected a valid page (1-${maxPage}), but got 999 instead`
    )
  })

  it('warns when disabling chat controls', () => {
    const { host, manager } = setup()
    manager.execute('set chatControl false')
    expect(texts(host)).toContain(
      'Warning: Chat commands will no longer work. If you want to revert this change, use prefix control (if enabled) or click the old value listed above.'
    )
    manager.execute('set prefixControl false')
    expect(texts(host)).toContain(
      'Warning: Prefixed commands will no longer work. If you want to revert this change, use chat control (if enabled) or click the old value listed above.'
    )
  })

  it('tab completes setting actions, names and values', () => {
    const { host, manager, dir } = setup()
    writeFileSync(join(dir, 'custom.txt'), '')

    expect(manager.tabComplete('set allowParkour ')).toEqual(['false', 'true'])
    expect(manager.tabComplete('set allowParkour t')).toEqual(['true'])
    const names = manager.tabComplete('set allowParkour')
    expect(names).toContain('allowParkour')
    expect(names).toContain('allowParkourPlace')

    const actions = manager.tabComplete('set ')
    expect(actions.slice(0, 6)).toEqual(['list', 'modified', 'reset', 'toggle', 'save', 'load'])
    expect(actions).toContain('allowParkour')
    expect(actions).not.toContain('allowJumpAt256')

    host.settings().allowParkour.value = true
    expect(manager.tabComplete('set reset ')).toEqual(['all', 'allowParkour'])
    const toggles = manager.tabComplete('set toggle ')
    expect(toggles).toContain('allowParkour')
    expect(toggles).toContain('allowJumpAt256') // upstream getAllValuesByType(Boolean) includes javaOnly

    expect(manager.tabComplete('set load ')).toContain('custom.txt')
  })
})

describe('aliases', () => {
  it('modified/mod/baritone/modifiedsettings run `set modified`', () => {
    const { host, manager } = setup()
    host.settings().allowParkour.value = true
    for (const alias of ['modified', 'mod', 'baritone', 'modifiedsettings']) {
      const before = host.logs.length
      expect(manager.execute(alias)).toBeInstanceOf(CommandAlias)
      const added = texts(host).slice(before)
      expect(added).toContain('All modified settings:')
      expect(added).toContain('allowParkour (Boolean)')
    }
  })

  it('reset runs `set reset` with remaining arguments', () => {
    const { host, manager } = setup()
    expect(manager.execute('reset')).toBeInstanceOf(CommandAlias)
    expect(texts(host)).toContain(
      "Please specify 'all' as an argument to reset to confirm you'd really like to do this"
    )
    host.logs.length = 0
    manager.execute('reset all')
    expect(texts(host)).toContain('All settings have been reset to their default values')
  })
})

describe('help, version, proc, eta', () => {
  it('help paginates all commands and shows long descriptions', () => {
    const { host, manager } = setup()
    expect(manager.execute('help')).toBeInstanceOf(HelpCommand)
    const first = texts(host)
    expect(first[0]).toBe('All Baritone commands (clickable):')
    expect(first).toContain('help - View all commands or help on specific ones')
    expect(first).toContain('set - View or change settings')
    expect(first).toContain('modified - List modified settings')
    expect(first).toContain('reset - Reset all settings or just one')
    expect(first).toContain('goal - Set or clear the goal')
    expect(first).toContain('goto - Go to a coordinate or block')
    expect(first).toContain('path - Start heading towards the goal')
    expect(first).toContain('proc - View process state information')
    expect(first).toContain('<< | >> 1/6')

    host.logs.length = 0
    manager.execute('help 2')
    const second = texts(host)
    expect(second).toContain('eta - View the current ETA')
    expect(second).toContain('version - View the Baritone version')
    expect(second).toContain('repack - Re-cache chunks')
    expect(second).toContain('build - Build a schematic')
    expect(second).toContain('litematica - Builds the loaded schematic')
    expect(second).toContain('come - Start heading towards your camera')
    expect(second).toContain('axis - Set a goal to the axes')
    expect(second).toContain('forcecancel - Force cancel')
    expect(second).toContain('<< | >> 2/6')

    host.logs.length = 0
    manager.execute('help 3')
    const third = texts(host)
    expect(third).toContain('gc - Call System.gc()')
    expect(third).toContain('invert - Run away from the current goal')
    expect(third).toContain('tunnel - Set a goal to tunnel in your current direction')
    expect(third).toContain('render - Fix glitched chunks')
    expect(third).toContain('farm - Farm nearby crops')
    expect(third).toContain('follow - Follow entity things')
    expect(third).toContain('pickup - Pickup items')
    expect(third).toContain('explorefilter - Explore chunks from a json')
    expect(third).toContain('<< | >> 3/6')

    host.logs.length = 0
    manager.execute('help 4')
    const fourth = texts(host)
    expect(fourth).toContain('reloadall - Reloads Baritone\'s cache for this world')
    expect(fourth).toContain('saveall - Saves Baritone\'s cache for this world')
    expect(fourth).toContain('explore - Explore things')
    expect(fourth).toContain('blacklist - Blacklist closest block')
    expect(fourth).toContain('find - Find positions of a certain block')
    expect(fourth).toContain('mine - Mine some blocks')
    expect(fourth).toContain('click - Open click')
    expect(fourth).toContain('surface - Used to get out of caves, mines, ...')
    expect(fourth).toContain('<< | >> 4/6')

    host.logs.length = 0
    manager.execute('help 5')
    const fifth = texts(host)
    expect(fifth).toContain('thisway - Travel in your current direction')
    expect(fifth).toContain('waypoints - Manage waypoints')
    expect(fifth).toContain('sethome - Sets your home waypoint')
    expect(fifth).toContain('home - Path to your home waypoint')
    expect(fifth).toContain('sel - WorldEdit-like commands')
    expect(fifth).toContain('elytra - elytra time')
    expect(fifth).toContain('pause - Pauses Baritone until you use resume')
    expect(fifth).toContain('resume - Resumes Baritone after a pause')
    expect(fifth).toContain('<< | >> 5/6')

    host.logs.length = 0
    manager.execute('help 6')
    const sixth = texts(host)
    expect(sixth).toContain('paused - Tells you if Baritone is paused')
    expect(sixth).toContain('cancel - Cancel what Baritone is currently doing')
    expect(sixth).toContain('--')
    expect(sixth).toContain('<< | >> 6/6')
  })

  it('help <command> prints the upstream long description lines', () => {
    const { host, manager } = setup()
    manager.execute('help goto')
    expect(texts(host)).toEqual([
      'goto - Go to a coordinate or block',
      '',
      'The goto command tells Baritone to head towards a given goal or block.',
      '',
      'Wherever a coordinate is expected, you can use ~ just like in regular Minecraft commands. Or, you can just use regular numbers.',
      '',
      'Usage:',
      '> goto <block> - Go to a block, wherever it is in the world',
      '> goto <y> - Go to a Y level',
      '> goto <x> <z> - Go to an X,Z position',
      '> goto <x> <y> <z> - Go to an X,Y,Z position',
      '',
      'Click to return to the help menu'
    ])

    host.logs.length = 0
    expect(manager.execute('? goal')).toBeInstanceOf(HelpCommand)
    expect(texts(host)[0]).toBe('goal - Set or clear the goal')
  })

  it('help reports unknown commands and invalid pages', () => {
    const { host, manager } = setup()
    expect(manager.execute('help nope')).toBeInstanceOf(HelpCommand)
    expect(texts(host)).toEqual(['Command not found: nope'])

    host.logs.length = 0
    manager.execute('help 99')
    expect(texts(host)).toContain(
      'Error at argument #1: Expected a valid page (1-6), but got 99 instead'
    )

    host.logs.length = 0
    manager.execute('help a b')
    expect(texts(host)).toContain('Too many arguments (expected at most 1)')
  })

  it('help tab completes command names', () => {
    const { manager } = setup()
    expect(manager.tabComplete('help go')).toEqual(['goal', 'goto'])
    expect(manager.tabComplete('help zz')).toEqual([])
    const all = manager.tabComplete('help ')
    expect(all).toContain('goto')
    expect(all).toContain('?')
    expect(all).toContain('stop')
  })

  it('goal and goto tab completion', () => {
    const { manager } = setup()
    expect(manager.tabComplete('goal ')).toEqual(['reset', 'clear', 'none', '~'])
    expect(manager.tabComplete('goal r')).toEqual(['reset'])
    expect(manager.tabComplete('goal 1 ')).toEqual(['~'])
    expect(manager.tabComplete('goto ')).toContain('minecraft:stone')
    expect(manager.tabComplete('#goto ')).toContain('minecraft:stone')
    // Upstream quirk: CommandManager.tabComplete(String) expands with
    // preserveEmptyLast=true, so a bare label always yields one empty argument and
    // never reaches the addCommands branch. Command-name completion in upstream lives in
    // ExampleBaritoneControl; `help` exposes the same TabCompleteHelper path.
    expect(manager.tabComplete('go')).toEqual([])
  })

  it('version prints the package version or the upstream dev error', () => {
    const { host, manager } = setup()
    expect(manager.execute('version')).toBeInstanceOf(VersionCommand)
    expect(texts(host)).toEqual(['You are running Baritone v0.1.0'])
    manager.execute('version extra')
    expect(texts(host)).toContain('Too many arguments (expected at most 0)')

    host.logs.length = 0
    const devVersion = new VersionCommand(host, null)
    manager.getRegistry().register(devVersion)
    manager.execute('version')
    expect(texts(host)).toEqual(['Null version (this is normal in a dev environment)'])
    expect(host.logs[0]?.color).toBe(ChatFormatting.RED)
  })

  it('proc prints process state information', () => {
    const { host, manager } = setup()
    host.controlManager.inControl = new DemoProcess()
    host.controlManager.command = new PathingCommand(
      new GoalBlock(1, 2, 3),
      PathingCommandType.SET_GOAL_AND_PATH
    )
    expect(manager.execute('proc')).toBeInstanceOf(ProcCommand)
    expect(texts(host)).toEqual([
      'Class: DemoProcess',
      'Priority: -0.500000',
      'Temporary: true',
      'Display name: Demo Display',
      'Last command: SET_GOAL_AND_PATH GoalBlock{x=1,y=2,z=3}'
    ])

    host.logs.length = 0
    host.controlManager.command = null
    manager.execute('proc')
    expect(texts(host)).toContain('Last command: None')

    host.logs.length = 0
    host.controlManager.inControl = null
    manager.execute('proc')
    expect(texts(host)).toEqual(['No process in control'])

    host.logs.length = 0
    manager.execute('proc extra')
    expect(texts(host)).toContain('Too many arguments (expected at most 0)')
  })

  it('eta formats next segment and goal estimates', () => {
    const { host, manager } = setup()
    host.controlManager.inControl = new DemoProcess()
    host.pathingBehavior.segmentTicks = 30
    host.pathingBehavior.goalTicks = 2400
    expect(manager.execute('eta')).toBeInstanceOf(ETACommand)
    expect(texts(host)).toEqual([
      'Next segment: 30 ticks',
      '        Goal: 2 minutes (2400 ticks)'
    ])

    host.logs.length = 0
    host.pathingBehavior.segmentTicks = null
    host.pathingBehavior.goalTicks = null
    manager.execute('eta')
    expect(texts(host)).toEqual([
      'Next segment: NaN',
      '        Goal: NaN'
    ])

    host.logs.length = 0
    host.pathingBehavior.segmentTicks = 40
    host.pathingBehavior.goalTicks = Infinity
    manager.execute('eta')
    expect(texts(host)).toEqual([
      'Next segment: 2 seconds (40 ticks)',
      '        Goal: Infinity'
    ])

    host.logs.length = 0
    host.pathingBehavior.segmentTicks = 1200
    host.pathingBehavior.goalTicks = 24192000
    manager.execute('eta')
    expect(texts(host)).toEqual([
      'Next segment: 60 seconds (1200 ticks)',
      '        Goal: 2 weeks (24192000 ticks)',
      "Please don't do this to me."
    ])

    host.logs.length = 0
    host.controlManager.inControl = null
    manager.execute('eta')
    expect(texts(host)).toEqual(['No process in control'])

    host.logs.length = 0
    manager.execute('eta extra')
    expect(texts(host)).toContain('Too many arguments (expected at most 0)')
  })
})

describe('path and execution control commands', () => {
  it('path requires a goal and repacks the world scanner', () => {
    const { host, manager } = setup()
    expect(manager.execute('path')).toBeInstanceOf(PathCommand)
    expect(texts(host)).toEqual(['No goal set'])
    expect(host.customGoalProcess.pathCalls).toBe(0)

    host.logs.length = 0
    host.customGoalProcess.goal = new GoalBlock(1, 2, 3)
    const repackCalls: unknown[] = []
    host.getWorldScanner = () => ({
      repack: (ctx: IPlayerContext) => {
        repackCalls.push(ctx)
        return 1
      }
    })
    manager.execute('path')
    expect(texts(host)).toEqual(['Now pathing'])
    expect(host.customGoalProcess.pathCalls).toBe(1)
    expect(repackCalls).toEqual([host.playerContext])

    host.logs.length = 0
    manager.execute('path extra')
    expect(texts(host)).toContain('Too many arguments (expected at most 0)')
  })

  it('registers the pause process and pauses/resumes/cancels', () => {
    const { host, manager } = setup()
    const pauseProcess = host.controlManager.processes.find(
      process => process.displayName0() === 'Pause/Resume Commands'
    )
    expect(pauseProcess).toBeDefined()
    expect(pauseProcess!.priority()).toBe(DEFAULT_PRIORITY + 1)
    expect(pauseProcess!.isTemporary()).toBe(true)
    expect(pauseProcess!.isActive()).toBe(false)
    expect(pauseProcess!.displayName()).toBe('INACTIVE')

    expect(manager.execute('pause')).not.toBe(null)
    expect(texts(host)).toEqual(['Paused'])
    expect(pauseProcess!.isActive()).toBe(true)
    expect(pauseProcess!.displayName()).toBe('Pause/Resume Commands')

    const command = pauseProcess!.onTick(false, false)
    expect(host.clearAllKeys).toHaveBeenCalledTimes(1)
    expect(command?.goal).toBe(null)
    expect(command?.commandType).toBe(PathingCommandType.REQUEST_PAUSE)

    host.logs.length = 0
    manager.execute('p')
    expect(texts(host)).toEqual(['Already paused'])
    expect(host.logs[0]?.color).toBe(ChatFormatting.RED)

    host.logs.length = 0
    manager.execute('paused')
    expect(texts(host)).toEqual(['Baritone is paused'])

    host.logs.length = 0
    manager.execute('resume')
    expect(texts(host)).toEqual(['Resumed'])
    expect(pauseProcess!.isActive()).toBe(false)

    host.logs.length = 0
    manager.execute('paused')
    expect(texts(host)).toEqual(['Baritone is not paused'])

    host.logs.length = 0
    manager.execute('resume')
    expect(texts(host)).toEqual(['Not paused'])
    expect(host.logs[0]?.color).toBe(ChatFormatting.RED)

    host.logs.length = 0
    manager.execute('pause')
    expect(pauseProcess!.isActive()).toBe(true)
    host.logs.length = 0
    manager.execute('cancel')
    expect(texts(host)).toEqual(['ok canceled'])
    expect(pauseProcess!.isActive()).toBe(false)
    expect(host.pathingBehavior.cancelCalls).toBe(1)
  })

  it('resume also resumes a paused BuilderProcess hook', () => {
    const { host, manager } = setup()
    const resume = vi.fn()
    let paused = true
    host.builderProcessProvider = () => ({
      isPaused: () => paused,
      resume
    }) as unknown as IBaritoneProcessForTest
    manager.execute('resume')
    expect(resume).toHaveBeenCalledTimes(1)
    expect(texts(host)).toContain('Resumed')

    host.logs.length = 0
    paused = false
    manager.execute('resume')
    expect(texts(host)).toEqual(['Not paused'])
  })

  it('cancel aliases and forcecancel', () => {
    const { host, manager } = setup()
    manager.execute('stop')
    expect(host.pathingBehavior.cancelCalls).toBe(1)
    manager.execute('c')
    expect(host.pathingBehavior.cancelCalls).toBe(2)

    host.logs.length = 0
    expect(manager.execute('forcecancel')).toBeInstanceOf(ForceCancelCommand)
    expect(texts(host)).toEqual(['ok force canceled'])
    expect(host.pathingBehavior.cancelCalls).toBe(3)
    expect(host.pathingBehavior.forceCancelCalls).toBe(1)

    host.logs.length = 0
    manager.execute('pause 1')
    expect(texts(host)).toContain('Too many arguments (expected at most 0)')
  })
})

describe('ExampleBaritoneControl', () => {
  it('runs prefix commands and cancels the ChatEvent', () => {
    const { host } = setup()
    const control = new ExampleBaritoneControl(host)
    const event = new ChatEvent('#goto 1 100 2')
    control.onSendChatMessage(event)
    expect(event.isCancelled()).toBe(true)
    expect(host.customGoalProcess.getGoal()?.toString()).toBe('GoalBlock{x=1,y=100,z=2}')
    expect(texts(host)).toContain('> goto 1 100 2')
    expect(texts(host)).toContain('Going to: GoalBlock{x=1,y=100,z=2}')
  })

  it('accepts setting-name shorthands from chat', () => {
    const { host } = setup()
    const control = new ExampleBaritoneControl(host)
    const toggle = new ChatEvent('allowParkour')
    control.onSendChatMessage(toggle)
    expect(toggle.isCancelled()).toBe(true)
    expect(host.settingsState.allowParkour.value).toBe(true)

    const value = new ChatEvent('allowParkour false')
    control.onSendChatMessage(value)
    expect(value.isCancelled()).toBe(true)
    expect(host.settingsState.allowParkour.value).toBe(false)
  })

  it('leaves unknown plain chat untouched without logging and reports an unknown #command once', () => {
    const { host } = setup()
    const control = new ExampleBaritoneControl(host)
    const plain = new ChatEvent('hello world')
    control.onSendChatMessage(plain)
    expect(plain.isCancelled()).toBe(false)
    expect(texts(host)).toEqual([])

    const prefixed = new ChatEvent('#nope')
    control.onSendChatMessage(prefixed)
    expect(prefixed.isCancelled()).toBe(true)
    expect(texts(host)).toEqual(['Command not found: nope'])

    const upperDamn = new ChatEvent('DAMN')
    control.onSendChatMessage(upperDamn)
    expect(upperDamn.isCancelled()).toBe(false)
    expect(texts(host).slice(-1)).toEqual(['daniel'])
  })

  it('leaves plain chat untouched when prefix and chat control are disabled', () => {
    const { host } = setup()
    host.settingsState.prefixControl.value = false
    host.settingsState.chatControl.value = false
    const control = new ExampleBaritoneControl(host)
    const event = new ChatEvent('hello world')
    control.onSendChatMessage(event)
    expect(event.isCancelled()).toBe(false)
    expect(host.customGoalProcess.getGoal()).toBeNull()
  })
})
