import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Color, Settings, Vec3i } from '../../src/api/Settings'
import { SettingsUtil } from '../../src/api/utils/SettingsUtil'

describe('SettingsUtil', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'baritone-settings-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  describe('save / modifiedSettings', () => {
    it('writes only modified, non-javaOnly settings', () => {
      const settings = new Settings()
      const file = join(dir, 'settings.txt')
      SettingsUtil.save(settings, file)
      expect(existsSync(file)).toBe(true)
      expect(readFileSync(file, 'utf8')).toBe('')

      settings.allowParkour.value = true
      settings.prefix.value = '!'
      settings.allowJumpAt256.value = true // javaOnly: must never be saved
      SettingsUtil.save(settings, file)

      expect(readFileSync(file, 'utf8')).toBe('allowParkour true\nprefix !\n')
    })

    it('writes numeric values with Java toString formatting', () => {
      const settings = new Settings()
      settings.blockPlacementPenalty.value = 1.5
      settings.maxFallHeightNoWater.value = 4
      settings.blockReachDistance.value = 5
      settings.primaryTimeoutMS.value = 1000
      settings.buildRepeat.value = new Vec3i(1, 2, 3)
      settings.colorCurrentPath.value = new Color(1, 2, 3)
      settings.buildSchematicRotation.value = 'CLOCKWISE_90'
      settings.buildSchematicMirror.value = 'FRONT_BACK'
      settings.blocksToAvoid.value = ['dirt', 'stone']
      settings.buildSubstitutes.value = new Map([['stone', ['cobblestone', 'andesite']], ['dirt', ['grass_block']]])

      const file = join(dir, 'settings.txt')
      SettingsUtil.save(settings, file)
      const text = readFileSync(file, 'utf8')
      expect(text).toContain('blockPlacementPenalty 1.5\n')
      expect(text).toContain('maxFallHeightNoWater 4\n')
      expect(text).toContain('blockReachDistance 5.0\n')
      expect(text).toContain('primaryTimeoutMS 1000\n')
      expect(text).toContain('blocksToAvoid dirt,stone\n')
      expect(text).toContain('buildSubstitutes stone->cobblestone,andesite,dirt->grass_block\n')
      expect(text).toContain('buildRepeat 1,2,3\n')
      expect(text).toContain('buildSchematicRotation CLOCKWISE_90\n')
      expect(text).toContain('buildSchematicMirror FRONT_BACK\n')
      expect(text).toContain('colorCurrentPath 1,2,3\n')
    })

    it('reports defaults through settingValueToString / settingDefaultToString', () => {
      const settings = new Settings()
      expect(SettingsUtil.settingValueToString(settings.maxFallHeightNoWater)).toBe('3')
      expect(SettingsUtil.settingValueToString(settings.blockPlacementPenalty)).toBe('20.0')
      expect(SettingsUtil.settingValueToString(settings.avoidBreakingMultiplier)).toBe('0.1')
      expect(SettingsUtil.settingValueToString(settings.blockReachDistance)).toBe('4.5')
      expect(SettingsUtil.settingValueToString(settings.pathRenderLineWidthPixels)).toBe('5.0')
      expect(SettingsUtil.settingValueToString(settings.followOffsetDirection)).toBe('0.0')
      expect(SettingsUtil.settingValueToString(settings.followOffsetDistance)).toBe('0.0')
      expect(SettingsUtil.settingValueToString(settings.primaryTimeoutMS)).toBe('500')
      expect(SettingsUtil.settingValueToString(settings.elytraNetherSeed)).toBe('146008555100680')
      expect(SettingsUtil.settingValueToString(settings.allowBreak)).toBe('true')
      expect(SettingsUtil.settingValueToString(settings.prefix)).toBe('#')
      expect(SettingsUtil.settingValueToString(settings.acceptableThrowawayItems)).toBe('dirt,cobblestone,netherrack,stone')
      expect(SettingsUtil.settingValueToString(settings.blocksToAvoid)).toBe('tripwire')
      expect(SettingsUtil.settingValueToString(settings.colorCurrentPath)).toBe('255,0,0')
      expect(SettingsUtil.settingValueToString(settings.buildRepeat)).toBe('0,0,0')
      expect(SettingsUtil.settingValueToString(settings.buildSchematicRotation)).toBe('NONE')
      expect(SettingsUtil.settingValueToString(settings.buildSchematicMirror)).toBe('NONE')
      expect(SettingsUtil.settingValueToString(settings.buildSubstitutes)).toBe('')
      expect(SettingsUtil.settingDefaultToString(settings.allowBreak)).toBe('true')
      expect(SettingsUtil.settingToString(settings.allowBreak)).toBe('allowBreak true')
      expect(SettingsUtil.settingToString(settings.allowJumpAt256)).toBe('allowJumpAt256')
    })

    it('reports settingTypeToString names like upstream', () => {
      const settings = new Settings()
      expect(SettingsUtil.settingTypeToString(settings.allowBreak)).toBe('Boolean')
      expect(SettingsUtil.settingTypeToString(settings.maxFallHeightNoWater)).toBe('Integer')
      expect(SettingsUtil.settingTypeToString(settings.blockPlacementPenalty)).toBe('Double')
      expect(SettingsUtil.settingTypeToString(settings.blockReachDistance)).toBe('Float')
      expect(SettingsUtil.settingTypeToString(settings.primaryTimeoutMS)).toBe('Long')
      expect(SettingsUtil.settingTypeToString(settings.prefix)).toBe('String')
      expect(SettingsUtil.settingTypeToString(settings.blocksToAvoid)).toBe('List<Block>')
      expect(SettingsUtil.settingTypeToString(settings.acceptableThrowawayItems)).toBe('List<Item>')
      expect(SettingsUtil.settingTypeToString(settings.buildIgnoreProperties)).toBe('List<String>')
      expect(SettingsUtil.settingTypeToString(settings.buildSubstitutes)).toBe('Map<Block, List<Block>>')
      expect(SettingsUtil.settingTypeToString(settings.buildRepeat)).toBe('Vec3i')
      expect(SettingsUtil.settingTypeToString(settings.colorCurrentPath)).toBe('Color')
      expect(SettingsUtil.settingTypeToString(settings.buildSchematicRotation)).toBe('Rotation')
      expect(SettingsUtil.settingTypeToString(settings.buildSchematicMirror)).toBe('Mirror')
      expect(SettingsUtil.settingTypeToString(settings.logger)).toBe('Consumer<Component>')
      expect(SettingsUtil.settingTypeToString(settings.notifier)).toBe('BiConsumer<String, Boolean>')
      expect(SettingsUtil.settingTypeToString(settings.toaster)).toBe('BiConsumer<Component, Component>')
    })

    it('creates missing parent directories on save and logs save failures without throwing', () => {
      const settings = new Settings()
      settings.allowBreak.value = false
      const nested = join(dir, 'nested', 'deeper', 'settings.txt')
      SettingsUtil.save(settings, nested)
      expect(readFileSync(nested, 'utf8')).toBe('allowBreak false\n')

      const log = vi.fn()
      expect(() => SettingsUtil.save(settings, dir, log)).not.toThrow()
      expect(log).toHaveBeenCalledWith('Exception thrown while saving Baritone settings!')
    })

    it('modifiedSettings excludes defaults, javaOnly, and includes changed object references', () => {
      const settings = new Settings()
      expect(SettingsUtil.modifiedSettings(settings)).toEqual([])
      settings.allowBreak.value = false
      settings.allowJumpAt256.value = true
      const changed = SettingsUtil.modifiedSettings(settings)
      expect(changed.map(s => s.getName())).toEqual(['allowBreak'])
      settings.blocksToAvoid.value = ['tripwire']
      expect(SettingsUtil.modifiedSettings(settings).map(s => s.getName())).toEqual(['allowBreak', 'blocksToAvoid'])
    })
  })

  describe('readAndApply', () => {
    it('applies settings case-insensitively and supports allowjumpat256 alias', () => {
      const file = join(dir, 'settings.txt')
      writeFileSync(file, [
        '# comment line',
        '// another comment',
        '',
        'ALLOWPARKOUR true',
        'allowinventory TRUE',
        'allowjumpat256 true',
        'MAXFALLHEIGHTNOWATER 7'
      ].join('\n') + '\n')
      const settings = new Settings()
      const log = vi.fn()
      SettingsUtil.readAndApply(settings, file, log)

      expect(log).not.toHaveBeenCalled()
      expect(settings.allowParkour.value).toBe(true)
      expect(settings.allowInventory.value).toBe(true)
      expect(settings.allowJumpAtBuildLimit.value).toBe(true)
      expect(settings.allowJumpAt256.value).toBe(false)
      expect(settings.maxFallHeightNoWater.value).toBe(7)
    })

    it('logs invalid lines without throwing and keeps reading subsequent lines', () => {
      const file = join(dir, 'settings.txt')
      writeFileSync(file, [
        'noSpaceHere',
        'nonexistentsetting true',
        'maxFallHeightNoWater nope',
        'blocksToAvoid does_not_exist',
        'buildSchematicRotation SIDEWAYS',
        'allowBreak false'
      ].join('\n') + '\n')
      const settings = new Settings()
      const log = vi.fn()
      expect(() => SettingsUtil.readAndApply(settings, file, log)).not.toThrow()

      expect(log).toHaveBeenCalledWith('Invalid syntax in setting file: noSpaceHere')
      expect(log).toHaveBeenCalledWith('Unable to parse line nonexistentsetting true')
      expect(log).toHaveBeenCalledWith('Unable to parse line maxFallHeightNoWater nope')
      expect(log).toHaveBeenCalledWith('Unable to parse line blocksToAvoid does_not_exist')
      expect(log).toHaveBeenCalledWith('Unable to parse line buildSchematicRotation SIDEWAYS')
      expect(log).toHaveBeenCalledTimes(5)
      expect(settings.allowBreak.value).toBe(false)
      expect(settings.maxFallHeightNoWater.value).toBe(3)
      expect(settings.blocksToAvoid.value).toEqual(['tripwire'])
    })

    it('logs a missing settings file without throwing', () => {
      const settings = new Settings()
      const log = vi.fn()
      expect(() => SettingsUtil.readAndApply(settings, join(dir, 'missing.txt'), log)).not.toThrow()
      expect(log).toHaveBeenCalledWith('Baritone settings file not found, resetting.')
      expect(settings.allowBreak.value).toBe(true)
    })

    it('logs the generic read error for unreadable paths without throwing', () => {
      const settings = new Settings()
      const log = vi.fn()
      expect(() => SettingsUtil.readAndApply(settings, dir, log)).not.toThrow()
      expect(log).toHaveBeenCalledWith('Exception while reading Baritone settings, some settings may be reset to default values!')
    })

    it('accepts a value with spaces and # for string settings', () => {
      const file = join(dir, 'settings.txt')
      writeFileSync(file, 'prefix # foo\n')
      const settings = new Settings()
      const log = vi.fn()
      SettingsUtil.readAndApply(settings, file, log)
      expect(log).not.toHaveBeenCalled()
      expect(settings.prefix.value).toBe('# foo')
    })

    it('skips java-only function settings with an error log line', () => {
      const file = join(dir, 'settings.txt')
      writeFileSync(file, 'logger foo\n')
      const settings = new Settings()
      const log = vi.fn()
      SettingsUtil.readAndApply(settings, file, log)
      expect(log).toHaveBeenCalledWith('Unable to parse line logger foo')
    })
  })

  describe('parseAndApply / parseValue', () => {
    it('round-trips every supported value kind', () => {
      const s = new Settings()
      SettingsUtil.parseAndApply(s, 'allowbreak', 'FALSE')
      expect(s.allowBreak.value).toBe(false)
      expect(SettingsUtil.settingValueToString(s.allowBreak)).toBe('false')

      SettingsUtil.parseAndApply(s, 'allowbreak', 'true')
      expect(s.allowBreak.value).toBe(true)

      SettingsUtil.parseAndApply(s, 'maxfallheightnowater', '7')
      expect(s.maxFallHeightNoWater.value).toBe(7)
      expect(SettingsUtil.settingValueToString(s.maxFallHeightNoWater)).toBe('7')

      SettingsUtil.parseAndApply(s, 'blockplacementpenalty', '3.25')
      expect(s.blockPlacementPenalty.value).toBe(3.25)
      expect(SettingsUtil.settingValueToString(s.blockPlacementPenalty)).toBe('3.25')

      SettingsUtil.parseAndApply(s, 'blockreachdistance', '5.5')
      expect(s.blockReachDistance.value).toBe(5.5)
      expect(SettingsUtil.settingValueToString(s.blockReachDistance)).toBe('5.5')
      SettingsUtil.parseAndApply(s, 'blockreachdistance', '5')
      expect(SettingsUtil.settingValueToString(s.blockReachDistance)).toBe('5.0')

      SettingsUtil.parseAndApply(s, 'primarytimeoutms', '123456789012')
      expect(s.primaryTimeoutMS.value).toBe(123456789012)
      expect(SettingsUtil.settingValueToString(s.primaryTimeoutMS)).toBe('123456789012')

      SettingsUtil.parseAndApply(s, 'prefix', '::')
      expect(s.prefix.value).toBe('::')
      expect(SettingsUtil.settingValueToString(s.prefix)).toBe('::')

      SettingsUtil.parseAndApply(s, 'blockstoavoid', 'dirt, stone')
      expect(s.blocksToAvoid.value).toEqual(['dirt', 'stone'])
      expect(SettingsUtil.settingValueToString(s.blocksToAvoid)).toBe('dirt,stone')

      SettingsUtil.parseAndApply(s, 'blockstoavoid', 'minecraft:dirt,minecraft:stone')
      expect(s.blocksToAvoid.value).toEqual(['dirt', 'stone'])

      SettingsUtil.parseAndApply(s, 'acceptablethrowawayitems', 'diamond_pickaxe,stone')
      expect(s.acceptableThrowawayItems.value).toEqual(['diamond_pickaxe', 'stone'])
      expect(SettingsUtil.settingValueToString(s.acceptableThrowawayItems)).toBe('diamond_pickaxe,stone')

      SettingsUtil.parseAndApply(s, 'buildignoreproperties', 'axis,waterlogged')
      expect(s.buildIgnoreProperties.value).toEqual(['axis', 'waterlogged'])
      expect(SettingsUtil.settingValueToString(s.buildIgnoreProperties)).toBe('axis,waterlogged')

      SettingsUtil.parseAndApply(s, 'buildsubstitutes', 'stone->cobblestone,andesite,dirt->grass_block')
      expect(s.buildSubstitutes.value).toEqual(new Map([
        ['stone', ['cobblestone', 'andesite']],
        ['dirt', ['grass_block']]
      ]))
      expect(SettingsUtil.settingValueToString(s.buildSubstitutes)).toBe('stone->cobblestone,andesite,dirt->grass_block')

      SettingsUtil.parseAndApply(s, 'buildschematicrotation', 'CLOCKWISE_90')
      expect(s.buildSchematicRotation.value).toBe('CLOCKWISE_90')
      expect(SettingsUtil.settingValueToString(s.buildSchematicRotation)).toBe('CLOCKWISE_90')

      SettingsUtil.parseAndApply(s, 'buildschematicmirror', 'FRONT_BACK')
      expect(s.buildSchematicMirror.value).toBe('FRONT_BACK')
      expect(SettingsUtil.settingValueToString(s.buildSchematicMirror)).toBe('FRONT_BACK')

      SettingsUtil.parseAndApply(s, 'colorcurrentpath', '1,2,3')
      expect(s.colorCurrentPath.value).toBeInstanceOf(Color)
      expect(s.colorCurrentPath.value.toString()).toBe('1,2,3')
      expect(SettingsUtil.settingValueToString(s.colorCurrentPath)).toBe('1,2,3')

      SettingsUtil.parseAndApply(s, 'buildrepeat', '-1,2,3')
      expect(s.buildRepeat.value).toBeInstanceOf(Vec3i)
      expect(s.buildRepeat.value.toString()).toBe('-1,2,3')
      expect(SettingsUtil.settingValueToString(s.buildRepeat)).toBe('-1,2,3')
    })

    it('matches Java split behavior for trailing commas in lists', () => {
      const s = new Settings()
      SettingsUtil.parseAndApply(s, 'blockstoavoid', 'dirt,')
      expect(s.blocksToAvoid.value).toEqual(['dirt'])
    })

    it('rejects malformed values without changing the setting', () => {
      const s = new Settings()
      const cases: Array<[string, string]> = [
        ['maxfallheightnowater', '1.5'],
        ['maxfallheightnowater', 'abc'],
        ['maxfallheightnowater', ' 7'],
        ['maxfallheightnowater', '2147483648'],
        ['primarytimeoutms', 'abc'],
        ['primarytimeoutms', '1.5'],
        ['blockplacementpenalty', ''],
        ['blockplacementpenalty', 'abc'],
        ['blockplacementpenalty', '0x10'],
        ['blockstoavoid', 'not_a_real_block'],
        ['acceptablethrowawayitems', 'not_a_real_item'],
        ['buildschematicrotation', 'clockwise_90'],
        ['buildschematicmirror', 'SIDEWAYS'],
        ['colorcurrentpath', '300,0,0'],
        ['colorcurrentpath', '1,2'],
        ['colorcurrentpath', '1,2,x'],
        ['buildrepeat', '1,2'],
        ['buildrepeat', '1,2,x'],
        ['buildsubstitutes', 'stone'],
        ['buildsubstitutes', 'bad_block->cobblestone']
      ]
      for (const [name, raw] of cases) {
        expect(() => SettingsUtil.parseAndApply(s, name, raw), `${name}=${raw}`).toThrow()
      }
      expect(s.maxFallHeightNoWater.value).toBe(3)
      expect(s.blocksToAvoid.value).toEqual(['tripwire'])
      expect(s.colorCurrentPath.value.toString()).toBe('255,0,0')
      expect(s.buildRepeat.value.toString()).toBe('0,0,0')
    })

    it('throws on unknown setting names', () => {
      const s = new Settings()
      expect(() => SettingsUtil.parseAndApply(s, 'nope', 'true')).toThrow('No setting by that name')
    })

    it('exposes parseValue directly', () => {
      const s = new Settings()
      expect(SettingsUtil.parseValue(s.maxFallHeightNoWater, '42')).toBe(42)
      expect(SettingsUtil.parseValue(s.prefix, 'hi')).toBe('hi')
      expect(SettingsUtil.parseValue(s.allowBreak, 'TRUE')).toBe(true)
      expect(SettingsUtil.settingValueToString(s.maxFallHeightNoWater, 9)).toBe('9')
      expect(() => SettingsUtil.parseValue(s.logger, 'x')).toThrow()
    })
  })

  describe('file round trip', () => {
    it('saves and reloads modified settings into a fresh Settings instance', () => {
      const source = new Settings()
      source.allowParkour.value = true
      source.prefix.value = '?'
      source.maxFallHeightNoWater.value = 5
      source.blockPlacementPenalty.value = 1.25
      source.blockReachDistance.value = 6
      source.blocksToAvoid.value = ['dirt', 'stone']
      source.acceptableThrowawayItems.value = ['cobblestone']
      source.buildIgnoreProperties.value = ['axis']
      source.buildSubstitutes.value = new Map([['stone', ['cobblestone']]])
      source.buildSchematicRotation.value = 'COUNTERCLOCKWISE_90'
      source.buildSchematicMirror.value = 'LEFT_RIGHT'
      source.colorSelection.value = new Color(10, 20, 30)
      source.buildRepeat.value = new Vec3i(4, 5, 6)
      source.cachedChunksExpirySeconds.value = 1234567890123

      const file = join(dir, 'settings.txt')
      SettingsUtil.save(source, file)

      const loaded = new Settings()
      const log = vi.fn()
      SettingsUtil.readAndApply(loaded, file, log)
      expect(log).not.toHaveBeenCalled()

      expect(loaded.allowParkour.value).toBe(true)
      expect(loaded.prefix.value).toBe('?')
      expect(loaded.maxFallHeightNoWater.value).toBe(5)
      expect(loaded.blockPlacementPenalty.value).toBe(1.25)
      expect(loaded.blockReachDistance.value).toBe(6)
      expect(loaded.blocksToAvoid.value).toEqual(['dirt', 'stone'])
      expect(loaded.acceptableThrowawayItems.value).toEqual(['cobblestone'])
      expect(loaded.buildIgnoreProperties.value).toEqual(['axis'])
      expect(loaded.buildSubstitutes.value).toEqual(new Map([['stone', ['cobblestone']]]))
      expect(loaded.buildSchematicRotation.value).toBe('COUNTERCLOCKWISE_90')
      expect(loaded.buildSchematicMirror.value).toBe('LEFT_RIGHT')
      expect(loaded.colorSelection.value.toString()).toBe('10,20,30')
      expect(loaded.buildRepeat.value.toString()).toBe('4,5,6')
      expect(loaded.cachedChunksExpirySeconds.value).toBe(1234567890123)
      expect(loaded.allowBreak.value).toBe(true)

      // Re-saving the loaded settings reproduces the same set of lines.
      const file2 = join(dir, 'settings2.txt')
      SettingsUtil.save(loaded, file2)
      expect(readFileSync(file2, 'utf8')).toBe(readFileSync(file, 'utf8'))
    })
  })
})
