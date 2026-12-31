import { describe, expect, it } from 'vitest'
import { SelectionManager } from '../../../src/selection/SelectionManager'
import { ChatFormatting } from '../../../src/api/command/ChatFormatting'
import { GoalBlock } from '../../../src/api/pathing/goals/GoalBlock'
import { GoalXZ } from '../../../src/api/pathing/goals/GoalXZ'
import { CommandManager } from '../../../src/command/manager/CommandManager'
import { ElytraCommand } from '../../../src/command/defaults/ElytraCommand'
import type { IBaritoneCommandHost } from '../../../src/api/command/IBaritoneCommandHost'
import type { IElytraProcess } from '../../../src/api/process/IElytraProcess'
import type { BlockPos } from '../../../src/api/utils/BlockPos'
import type { BetterBlockPos } from '../../../src/api/utils/BetterBlockPos'
import type { Goal } from '../../../src/api/pathing/goals/Goal'
import { makeHarness } from './fakeElytraHarness'

interface FakeElytra {
  loaded: boolean
  pathToCalls: Array<Goal | BlockPos>
  resetCalls: number
  repackCalls: number
  pathToError: string | null
  resetError: string | null
  process: IElytraProcess
}

function setup (options: { loaded?: boolean; serverIp?: string | null } = {}) {
  const harness = makeHarness()
  const fake: FakeElytra = {
    loaded: options.loaded ?? true,
    pathToCalls: [],
    resetCalls: 0,
    repackCalls: 0,
    pathToError: null,
    resetError: null,
    process: null as unknown as IElytraProcess
  }
  const process = {
    isLoaded: () => fake.loaded,
    isActive: () => true,
    pathTo: (destination: Goal | BlockPos) => {
      if (fake.pathToError !== null) throw new Error(fake.pathToError)
      fake.pathToCalls.push(destination)
    },
    repackChunks: () => { fake.repackCalls++ },
    resetState: () => {
      if (fake.resetError !== null) throw new Error(fake.resetError)
      fake.resetCalls++
    },
    currentDestination: () => null,
    getPath: () => [] as BetterBlockPos[],
    isSafeToCancel: () => true,
    onTick: () => null,
    isTemporary: () => false,
    onLostControl: () => {},
    priority: () => 0,
    displayName: () => 'Elytra - Flying',
    displayName0: () => 'Elytra - Flying'
  } as unknown as IElytraProcess
  fake.process = process
  harness.host.elytra = process
  if (options.serverIp !== undefined) {
    harness.host.serverIp = options.serverIp
  }
  const host = harness.host as unknown as IBaritoneCommandHost & typeof harness.host
  let manager: CommandManager
  Object.assign(host, {
    getCommandManager: () => manager,
    getSelectionManager: () => new SelectionManager(),
    settingsFile: (name = 'settings.txt') => `/tmp/baritone-elytra-test-${name}`,
    saveSettings: () => {}
  })
  manager = new CommandManager(host)
  const texts = (): string[] => harness.host.logs.map(l => l.message)
  const clearLogs = (): void => { harness.host.logs.length = 0 }
  return { harness, host, manager, fake, texts, clearLogs, settings: harness.settings }
}

describe('ElytraCommand', () => {
  it('is registered with upstream metadata and tab completion', () => {
    const { manager } = setup()
    const command = manager.getCommand('elytra')
    expect(command).toBeInstanceOf(ElytraCommand)
    expect(command!.getShortDesc()).toBe('elytra time')
    expect(command!.getLongDesc()).toEqual([
      'The elytra command tells baritone to, in the nether, automatically fly to the current goal.',
      '',
      'Usage:',
      '> elytra - fly to the current goal',
      '> elytra reset - Resets the state of the process, but will try to keep flying to the same goal.',
      '> elytra repack - Queues all of the chunks in render distance to be given to the native library.',
      '> elytra supported - Tells you if baritone ships a native library that is compatible with your PC.'
    ])
    expect(manager.tabComplete('elytra ')).toEqual(['reset', 'repack', 'supported'])
    expect(manager.tabComplete('elytra r')).toEqual(['reset', 'repack'])
    expect(manager.tabComplete('elytra sup')).toEqual(['supported'])
    expect(manager.tabComplete('elytra z')).toEqual([])
  })

  it('answers "supported" from isLoaded and rejects commands when not loaded', () => {
    const loaded = setup()
    expect(loaded.manager.execute('elytra supported')).toBeInstanceOf(ElytraCommand)
    expect(loaded.texts()).toEqual(['yes'])

    const unloaded = setup({ loaded: false })
    unloaded.manager.execute('elytra supported')
    expect(unloaded.texts()[0]).toContain('Failed loading native library. Your CPU is')
    unloaded.clearLogs()
    unloaded.manager.execute('elytra')
    expect(unloaded.texts()[0]).toContain('Failed loading native library.')
  })

  it('gatekeeps with terms unread and updates terrain prediction defaults', () => {
    const { manager, texts, settings, host } = setup()
    settings.elytraTermsAccepted.value = false
    settings.elytraPredictTerrain.value = true
    manager.execute('elytra')
    const messages = texts()
    expect(messages.some(m => m.startsWith('To disable this message, enable the setting elytraTermsAccepted'))).toBe(true)
    expect(messages.some(m => m.startsWith('Baritone Elytra is an experimental feature.'))).toBe(true)
    expect(messages.some(m => m.includes('Baritone Elytra for use in the Nether, wants to know the seed'))).toBe(true)
    expect(messages).toContain("Baritone doesn't know the seed of your world. Set it with: #set elytraNetherSeed seedgoeshere")
    expect(messages).toContain('For the time being, elytraPredictTerrain is defaulting to false since the seed is unknown.')
    expect(messages).toContain('No goal has been set')
    expect(settings.elytraPredictTerrain.value).toBe(false)
    expect(host.logs.at(-1)?.color).toBe(ChatFormatting.RED)
  })

  it('logs seed prediction state and calls pathTo with the most recent goal', () => {
    const s = setup()
    s.settings.elytraTermsAccepted.value = false
    s.settings.elytraNetherSeed.value = 999
    s.settings.elytraPredictTerrain.value = true
    const goal = new GoalXZ(5, 6)
    s.harness.customGoal.recentGoal = goal
    s.manager.execute('elytra')
    expect(s.texts()).toContain('Baritone Elytra is predicting terrain assuming that 999 is the correct seed. Change that with #set elytraNetherSeed seedgoeshere, or disable it with #set elytraPredictTerrain false')
    expect(s.fake.pathToCalls).toEqual([goal])

    s.clearLogs()
    s.settings.elytraPredictTerrain.value = false
    s.manager.execute('elytra')
    expect(s.texts()).toContain("Baritone Elytra is not predicting terrain. If you don't know the seed, this is the correct thing to do. If you do know the seed, input it with #set elytraNetherSeed seedgoeshere, and then enable it with #set elytraPredictTerrain true")
    expect(s.fake.pathToCalls).toHaveLength(2)

    // No goal with terms accepted.
    const empty = setup()
    empty.settings.elytraTermsAccepted.value = true
    empty.manager.execute('elytra')
    expect(empty.texts()).toEqual(['No goal has been set'])
  })

  it('warns about 2b2t seeds when detected', () => {
    const { manager, texts, settings, fake, harness } = setup({ serverIp: 'play.2b2t.org:25565' })
    settings.elytraTermsAccepted.value = true
    settings.elytraPredictTerrain.value = true
    settings.elytraNetherSeed.value = 123
    const goal = new GoalBlock(1, 64, 2)
    harness.customGoal.recentGoal = goal
    manager.execute('elytra')
    expect(texts()).toContain("It looks like you're on 2b2t, but elytraNetherSeed is incorrect.")
    expect(texts().some(m => m.startsWith('Within a few hundred blocks of spawn/axis/highways/etc'))).toBe(true)
    expect(fake.pathToCalls).toEqual([goal])
  })

  it('gatekeep on 2b2t defaults an unknown seed to the newer 2b2t seed', () => {
    const { manager, texts, settings, harness } = setup({ serverIp: '2b2t.org' })
    settings.elytraTermsAccepted.value = false
    settings.elytraPredictTerrain.value = true
    settings.elytraNetherSeed.value = 42
    harness.customGoal.recentGoal = new GoalBlock(1, 64, 2)
    manager.execute('elytra')
    expect(settings.elytraNetherSeed.value).toBe(146008555100680n)
    expect(texts().some(m => m.includes("It looks like you're on 2b2t. Terrain prediction can be used but new nether terrain can not be predicted on 2b2t."))).toBe(true)
    expect(texts().some(m => m.includes('Defaulting to the newer seed.'))).toBe(true)
  })

  it('handles reset, repack, invalid actions and errors', () => {
    const { manager, texts, fake, clearLogs } = setup()
    manager.execute('elytra reset')
    expect(fake.resetCalls).toBe(1)
    expect(texts()).toEqual(['Reset state but still flying to same goal'])

    clearLogs()
    manager.execute('elytra repack')
    expect(fake.repackCalls).toBe(1)
    expect(texts()).toEqual(['Queued all loaded chunks for repacking'])

    clearLogs()
    manager.execute('elytra bogus')
    expect(texts()).toEqual(['Invalid action'])

    clearLogs()
    fake.resetError = 'bad reset'
    manager.execute('elytra reset')
    expect(texts()).toEqual(['bad reset'])

    clearLogs()
    const s = setup()
    s.settings.elytraTermsAccepted.value = true
    s.harness.customGoal.recentGoal = new GoalXZ(1, 1)
    s.fake.pathToError = 'The goal must be within bounds to use elytra flight.'
    s.manager.execute('elytra')
    expect(s.texts()).toEqual(['The goal must be within bounds to use elytra flight.'])
  })
})
