import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Settings } from '../../../src/api/Settings'
import { SettingsUtil } from '../../../src/api/utils/SettingsUtil'
import { CommandManager } from '../../../src/command/manager/CommandManager'
import type { IBaritoneCommandHost } from '../../../src/api/command/IBaritoneCommandHost'
import { JavaRandom } from '../../../src/process/elytra/pathfinder/JavaRandom'
import { seedToBigInt } from '../../../src/process/elytra/seed'
import { applySettingsSnapshot, snapshotSettings } from '../../../src/worker/settingsSnapshot'
import { GoalBlock } from '../../../src/api/pathing/goals/GoalBlock'
import { makeHarness } from './fakeElytraHarness'
import { NETHER } from '../../../src/cache/DimensionInfo'
import { NetherPathfinderContext } from '../../../src/process/elytra/NetherPathfinderContext'
import { createFakeElytraWorkerFactory } from './fakeElytraWorker'
import { SelectionManager } from '../../../src/selection/SelectionManager'
import type { IElytraProcess } from '../../../src/api/process/IElytraProcess'

const OLD_2B2T_SEED = -4100785268875389365n
const NEW_2B2T_SEED = 146008555100680n

describe('64-bit seed precision', () => {
  it('parses, saves and reloads the old 2b2t seed exactly', () => {
    const dir = mkdtempSync(join(tmpdir(), 'baritone-seed-'))
    try {
      const settings = new Settings()
      SettingsUtil.parseAndApply(settings, 'elytranetherseed', OLD_2B2T_SEED.toString())
      expect(settings.elytraNetherSeed.value).toBe(OLD_2B2T_SEED)
      expect(typeof settings.elytraNetherSeed.value).toBe('bigint')
      expect(SettingsUtil.settingValueToString(settings.elytraNetherSeed)).toBe('-4100785268875389365')

      const file = join(dir, 'settings.txt')
      SettingsUtil.save(settings, file)
      const text = readFileSync(file, 'utf8')
      expect(text).toContain('elytraNetherSeed -4100785268875389365\n')
      expect(text).not.toContain('n\n')

      const loaded = new Settings()
      const log = vi.fn()
      SettingsUtil.readAndApply(loaded, file, log)
      expect(log).not.toHaveBeenCalled()
      expect(loaded.elytraNetherSeed.value).toBe(OLD_2B2T_SEED)
      expect(typeof loaded.elytraNetherSeed.value).toBe('bigint')

      // Values inside the safe integer range stay numbers (timeouts and the default seed).
      SettingsUtil.parseAndApply(settings, 'primarytimeoutms', '123456789012')
      expect(settings.primaryTimeoutMS.value).toBe(123456789012)
      expect(typeof settings.primaryTimeoutMS.value).toBe('number')
      SettingsUtil.parseAndApply(settings, 'elytranetherseed', NEW_2B2T_SEED.toString())
      expect(settings.elytraNetherSeed.value).toBe(146008555100680)
      expect(typeof settings.elytraNetherSeed.value).toBe('number')

      // int64 bounds still enforced.
      expect(() => SettingsUtil.parseAndApply(settings, 'elytranetherseed', '9223372036854775808')).toThrow()
      expect(() => SettingsUtil.parseAndApply(settings, 'elytranetherseed', '-9223372036854775809')).toThrow()
      // Values just outside the safe integer range round-trip as bigint.
      SettingsUtil.parseAndApply(settings, 'elytranetherseed', '9007199254740992')
      expect(settings.elytraNetherSeed.value).toBe(9007199254740992n)
      SettingsUtil.parseAndApply(settings, 'elytranetherseed', '-9007199254740992')
      expect(settings.elytraNetherSeed.value).toBe(-9007199254740992n)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses to silently convert an unsafe number seed', () => {
    expect(() => seedToBigInt(Number(OLD_2B2T_SEED))).toThrow('outside the safe integer range')
    expect(seedToBigInt(OLD_2B2T_SEED)).toBe(OLD_2B2T_SEED)
    expect(seedToBigInt(146008555100680)).toBe(NEW_2B2T_SEED)
  })

  it('set command stores the exact old seed and ElytraCommand recognizes it as the older 2b2t seed', () => {
    const harness = makeHarness()
    const pathToCalls: unknown[] = []
    harness.host.elytra = {
      isLoaded: () => true,
      isActive: () => true,
      pathTo: (goal: unknown) => { pathToCalls.push(goal) },
      repackChunks: () => {},
      resetState: () => {},
      currentDestination: () => null,
      getPath: () => [],
      isSafeToCancel: () => true,
      onTick: () => null,
      isTemporary: () => false,
      onLostControl: () => {},
      priority: () => 0,
      displayName: () => 'Elytra',
      displayName0: () => 'Elytra'
    } as unknown as IElytraProcess
    const host = harness.host as unknown as IBaritoneCommandHost & typeof harness.host
    const savedFiles: string[] = []
    let manager: CommandManager
    Object.assign(host, {
      getCommandManager: () => manager,
      getSelectionManager: () => new SelectionManager(),
      settingsFile: (name = 'settings.txt') => `/nonexistent-baritone-seed-test-${name}`,
      saveSettings: () => { savedFiles.push('save') }
    })
    manager = new CommandManager(host)

    manager.execute('set elytraNetherSeed -4100785268875389365')
    expect(harness.settings.elytraNetherSeed.value).toBe(OLD_2B2T_SEED)
    expect(typeof harness.settings.elytraNetherSeed.value).toBe('bigint')
    expect(savedFiles).toEqual(['save'])
    expect(harness.host.logs.map(l => l.message)).toContain('Successfully set elytraNetherSeed to -4100785268875389365')

    // Accepted as the older 2b2t seed: no "incorrect seed" warning, and gatekeep names the older seed.
    harness.host.serverIp = '2b2t.org'
    harness.settings.elytraTermsAccepted.value = true
    harness.settings.elytraPredictTerrain.value = true
    harness.customGoal.recentGoal = new GoalBlock(1, 64, 2)
    harness.host.logs.length = 0
    manager.execute('elytra')
    expect(harness.host.logs.some(l => l.message.includes('elytraNetherSeed is incorrect'))).toBe(false)
    expect(pathToCalls).toHaveLength(1)

    harness.settings.elytraTermsAccepted.value = false
    harness.host.logs.length = 0
    manager.execute('elytra')
    expect(harness.host.logs.some(l => l.message.includes('You are using the older seed.'))).toBe(true)
    expect(harness.host.logs.some(l => l.message.includes('Defaulting to the newer seed.'))).toBe(false)

    // A different oversized seed is not mistaken for either 2b2t seed.
    harness.settings.elytraNetherSeed.value = -4100785268875389364n
    harness.host.logs.length = 0
    manager.execute('elytra')
    expect(harness.host.logs.some(l => l.message.includes('You are using the older seed.'))).toBe(false)
    expect(harness.host.logs.some(l => l.message.includes('Defaulting to the newer seed.'))).toBe(true)
  })

  it('JavaRandom matches Java for a large negative seed', () => {
    // Ground truth from Java 21:
    //   Random r = new Random(-4100785268875389365L);
    //   r.nextInt(100) == 83; r.nextDouble() == 0.5404977914626253; r.nextInt(7) == 3
    const random = new JavaRandom(OLD_2B2T_SEED)
    expect(random.nextInt(100)).toBe(83)
    expect(random.nextDouble()).toBeCloseTo(0.5404977914626253, 15)
    expect(random.nextInt(7)).toBe(3)
    // A separate stream also begins at the exact seed (fresh instance, same first outputs).
    const second = new JavaRandom(OLD_2B2T_SEED)
    expect(second.nextInt(100)).toBe(83)
  })

  it('snapshotSettings preserves bigint seeds through structured clone', () => {
    const source = new Settings()
    source.elytraNetherSeed.value = OLD_2B2T_SEED
    const snapshot = snapshotSettings(source)
    expect(snapshot.elytraNetherSeed).toBe(OLD_2B2T_SEED)
    const cloned = structuredClone(snapshot)
    expect(cloned.elytraNetherSeed).toBe(OLD_2B2T_SEED)
    const copy = new Settings()
    applySettingsSnapshot(copy, cloned)
    expect(copy.elytraNetherSeed.value).toBe(OLD_2B2T_SEED)
    expect(typeof copy.elytraNetherSeed.value).toBe('bigint')
  })

  it('propagates the exact bigint seed through NetherPathfinderContext and worker init', async () => {
    const harness = makeHarness()
    const factory = createFakeElytraWorkerFactory(() => () => {})
    const context = new NetherPathfinderContext(OLD_2B2T_SEED, null, harness.world, {
      settings: harness.settings,
      dimension: NETHER,
      createWorker: factory.createWorker
    })
    expect(context.getSeed()).toBe(OLD_2B2T_SEED)
    context.queueCacheCulling(0, 0, 100)
    await context.whenWritesDrained()
    expect(factory.initData()!.seed).toBe(OLD_2B2T_SEED)
    context.destroy()
    expect(() => new NetherPathfinderContext(Number(OLD_2B2T_SEED), null, harness.world, { dimension: NETHER }))
      .toThrow('outside the safe integer range')
  })
})
