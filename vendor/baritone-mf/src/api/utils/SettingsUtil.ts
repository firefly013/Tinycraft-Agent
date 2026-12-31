// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/SettingsUtil.java
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import registryFactory from 'prismarine-registry'
import { Color, Vec3i } from '../Settings'
import type { Setting, SettingType, Settings } from '../Settings'

export const SETTINGS_DEFAULT_NAME = 'settings.txt'

const SETTING_PATTERN = /^(?<setting>[^ ]+) +(?<value>.+)$/

export type SettingsLog = (message: string) => void

function defaultLog (message: string): void {
  // Mirrors upstream Helper.HELPER.logDirect when no log sink was supplied.
  console.log(message)
}

function isComment (line: string): boolean {
  return line.startsWith('#') || line.startsWith('//')
}

function forEachLine (filePath: string, consumer: (line: string) => void): void {
  const contents = readFileSync(filePath, 'utf8')
  for (const line of contents.split(/\r?\n/)) {
    if (line.length === 0 || isComment(line)) {
      continue
    }
    consumer(line)
  }
}

export class SettingsUtil {
  static readonly SETTINGS_DEFAULT_NAME = SETTINGS_DEFAULT_NAME

  static readAndApply (settings: Settings, filePath: string, log: SettingsLog = defaultLog): void {
    try {
      forEachLine(filePath, line => {
        const match = SETTING_PATTERN.exec(line)
        if (match?.groups === undefined) {
          log('Invalid syntax in setting file: ' + line)
          return
        }
        let settingName = match.groups.setting!.toLowerCase()
        const settingValue = match.groups.value!
        // TODO remove soonish (upstream compatibility alias)
        if (settingName === 'allowjumpat256') {
          settingName = 'allowjumpatbuildlimit'
        }
        try {
          SettingsUtil.parseAndApply(settings, settingName, settingValue)
        } catch {
          // Mirrors upstream: report the bad line and keep reading the rest.
          log('Unable to parse line ' + line)
        }
      })
    } catch (ex) {
      // Mirrors upstream: a missing file is not an error, any other read error is reported.
      if ((ex as NodeJS.ErrnoException).code === 'ENOENT') {
        log('Baritone settings file not found, resetting.')
      } else {
        log('Exception while reading Baritone settings, some settings may be reset to default values!')
      }
    }
  }

  static save (settings: Settings, filePath: string, log: SettingsLog = defaultLog): void {
    try {
      // The caller passes the file path, so ensure its parent directory exists.
      mkdirSync(dirname(filePath), { recursive: true })
      let contents = ''
      for (const setting of SettingsUtil.modifiedSettings(settings)) {
        contents += SettingsUtil.settingToString(setting) + '\n'
      }
      writeFileSync(filePath, contents, 'utf8')
    } catch {
      // Mirrors upstream: report the failure through the log sink.
      log('Exception thrown while saving Baritone settings!')
    }
  }

  static modifiedSettings (settings: Settings): Setting<unknown>[] {
    const modified: Setting<unknown>[] = []
    for (const setting of settings.allSettings) {
      if (setting.value === null || setting.value === undefined) {
        console.log('NULL SETTING?' + setting.getName())
        continue
      }
      if (setting.isJavaOnly()) {
        continue // NO
      }
      if (setting.value === setting.defaultValue) {
        continue
      }
      modified.push(setting)
    }
    return modified
  }

  static settingTypeToString (setting: Setting<unknown>): string {
    return setting.getType()
  }

  static settingValueToString<T> (setting: Setting<T>, value: T = setting.value): string {
    return serializeValue(setting.getType(), value, setting.getName())
  }

  static settingDefaultToString (setting: Setting<unknown>): string {
    return SettingsUtil.settingValueToString(setting, setting.defaultValue)
  }

  static settingToString (setting: Setting<unknown>): string {
    if (setting.isJavaOnly()) {
      return setting.getName()
    }
    return setting.getName() + ' ' + SettingsUtil.settingValueToString(setting)
  }

  static parseAndApply (settings: Settings, settingName: string, settingValue: string): void {
    const setting = settings.byLowerName.get(settingName)
    if (setting === undefined) {
      throw new Error('No setting by that name')
    }
    setting.value = SettingsUtil.parseValue(setting, settingValue)
  }

  static parseValue (setting: Setting<unknown>, raw: string): unknown {
    return parseValueOfType(setting.getType(), raw, setting.getName())
  }

  /** Deprecated upstream; use Setting.isJavaOnly() instead. */
  static javaOnlySetting (setting: Setting<unknown>): boolean {
    return setting.isJavaOnly()
  }
}

function serializeValue (type: SettingType, value: unknown, name: string): string {
  switch (type) {
    case 'Boolean':
      return String(value)
    case 'Integer':
      return String(value)
    case 'Long':
      return typeof value === 'bigint' ? value.toString() : String(value)
    case 'Float':
    case 'Double':
      return floatingToString(value as number)
    case 'String':
    case 'Rotation':
    case 'Mirror':
      return String(value)
    case 'Block':
    case 'Item':
      return stripMinecraftNamespace(String(value))
    case 'Color':
      if (!(value instanceof Color)) {
        throw new Error(`Invalid Color value for ${name}`)
      }
      return value.toString()
    case 'Vec3i':
      if (!(value instanceof Vec3i)) {
        throw new Error(`Invalid Vec3i value for ${name}`)
      }
      return value.toString()
    case 'List<Block>':
    case 'List<Item>':
    case 'List<String>':
      if (!Array.isArray(value)) {
        throw new Error(`Missing ${type} ${name}`)
      }
      return (value as unknown[]).map(element => serializeValue(listElementType(type), element, name)).join(',')
    case 'Map<Block, List<Block>>':
      if (!(value instanceof Map)) {
        throw new Error(`Missing ${type} ${name}`)
      }
      return [...(value as Map<string, string[]>).entries()]
        .map(([key, list]) => `${serializeValue('Block', key, name)}->${(list as unknown[]).map(element => serializeValue('Block', element, name)).join(',')}`)
        .join(',')
    default:
      throw new Error(`Missing ${type} ${name}`)
  }
}

function listElementType (type: SettingType): SettingType {
  switch (type) {
    case 'List<Block>':
      return 'Block'
    case 'List<Item>':
      return 'Item'
    case 'List<String>':
      return 'String'
    default:
      throw new Error(`Not a list type: ${type}`)
  }
}

function floatingToString (value: number): string {
  if (Number.isNaN(value)) return 'NaN'
  if (value === Infinity) return 'Infinity'
  if (value === -Infinity) return '-Infinity'
  if (Object.is(value, -0)) return '-0.0'
  if (Number.isInteger(value) && Math.abs(value) < 1e7) return `${value}.0`
  return String(value)
}

function parseValueOfType (type: SettingType, raw: string, name: string): unknown {
  switch (type) {
    case 'Boolean':
      return raw.toLowerCase() === 'true'
    case 'Integer':
      return parseIntegerString(raw)
    case 'Long':
      return parseLongString(raw)
    case 'Float':
    case 'Double':
      return parseFloatingString(raw)
    case 'String':
      return raw
    case 'Block':
      return parseBlockName(raw)
    case 'Item':
      return parseItemName(raw)
    case 'Rotation':
      if (raw === 'NONE' || raw === 'CLOCKWISE_90' || raw === 'CLOCKWISE_180' || raw === 'COUNTERCLOCKWISE_90') {
        return raw
      }
      throw new Error(`Invalid Rotation ${raw}`)
    case 'Mirror':
      if (raw === 'NONE' || raw === 'LEFT_RIGHT' || raw === 'FRONT_BACK') {
        return raw
      }
      throw new Error(`Invalid Mirror ${raw}`)
    case 'Color': {
      const parts = javaSplit(raw, ',')
      if (parts.length < 3) {
        throw new Error(`Invalid Color ${raw}`)
      }
      return new Color(parseIntegerString(parts[0]!), parseIntegerString(parts[1]!), parseIntegerString(parts[2]!))
    }
    case 'Vec3i': {
      const parts = javaSplit(raw, ',')
      if (parts.length < 3) {
        throw new Error(`Invalid Vec3i ${raw}`)
      }
      return new Vec3i(parseIntegerString(parts[0]!), parseIntegerString(parts[1]!), parseIntegerString(parts[2]!))
    }
    case 'List<Block>':
    case 'List<Item>':
    case 'List<String>': {
      const elementType = listElementType(type)
      return javaSplit(raw, ',').map(part => parseValueOfType(elementType, part, name))
    }
    case 'Map<Block, List<Block>>': {
      const result = new Map<string, string[]>()
      for (const entry of raw.split(/,(?=[^,]*->)/)) {
        const parts = javaSplit(entry, '->')
        if (parts.length < 2) {
          throw new Error(`Invalid Map entry ${entry}`)
        }
        const key = parseBlockName(parts[0]!)
        if (result.has(key)) {
          throw new Error(`Duplicate key ${key}`)
        }
        const list = parseValueOfType('List<Block>', parts[1]!, name) as string[]
        result.set(key, list)
      }
      return result
    }
    default:
      throw new Error(`Missing ${type} ${name}`)
  }
}

function javaSplit (raw: string, separator: string): string[] {
  // Java String.split(regex) with limit 0 keeps leading empty strings but drops
  // trailing ones, except that splitting the empty string returns [""].
  if (raw === '') {
    return ['']
  }
  const parts = raw.split(separator)
  while (parts.length > 0 && parts[parts.length - 1] === '') {
    parts.pop()
  }
  return parts
}

function parseIntegerString (raw: string): number {
  if (!/^[+-]?\d+$/.test(raw)) {
    throw new Error(`For input string: "${raw}"`)
  }
  const value = Number(raw)
  if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647) {
    throw new Error(`For input string: "${raw}"`)
  }
  return value === 0 ? 0 : value
}

function parseLongString (raw: string): number | bigint {
  if (!/^[+-]?\d+$/.test(raw)) {
    throw new Error(`For input string: "${raw}"`)
  }
  const value = BigInt(raw)
  if (value < -(1n << 63n) || value > (1n << 63n) - 1n) {
    throw new Error(`For input string: "${raw}"`)
  }
  // Values that fit in a JS safe integer stay numbers (settings such as timeouts are
  // consumed as numbers); wider Long values stay exact as bigints.
  if (value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)) {
    const number = Number(value)
    return number === 0 ? 0 : number
  }
  return value
}

function parseFloatingString (raw: string): number {
  const trimmed = raw.trim()
  if (trimmed === 'NaN') return NaN
  if (trimmed === 'Infinity' || trimmed === '+Infinity') return Infinity
  if (trimmed === '-Infinity') return -Infinity
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?[fFdD]?$/.test(trimmed)) {
    throw new Error(`For input string: "${raw}"`)
  }
  return Number(trimmed.replace(/[fFdD]$/, ''))
}

type RegistryLookup = {
  blocksByName: Record<string, unknown>
  itemsByName: Record<string, unknown>
}

let cachedRegistry: RegistryLookup | null = null

function getRegistryLookup (): RegistryLookup {
  if (cachedRegistry === null) {
    const registry = registryFactory('1.21.4') as unknown as RegistryLookup
    cachedRegistry = {
      blocksByName: registry.blocksByName,
      itemsByName: registry.itemsByName
    }
  }
  return cachedRegistry
}

function stripMinecraftNamespace (raw: string): string {
  return raw.startsWith('minecraft:') ? raw.slice('minecraft:'.length) : raw
}

function parseBlockName (raw: string): string {
  const trimmed = raw.trim()
  const name = stripMinecraftNamespace(trimmed)
  if (!Object.prototype.hasOwnProperty.call(getRegistryLookup().blocksByName, name)) {
    throw new Error(`Invalid block name ${trimmed}`)
  }
  return name
}

function parseItemName (raw: string): string {
  const trimmed = raw.trim()
  const name = stripMinecraftNamespace(trimmed)
  if (!Object.prototype.hasOwnProperty.call(getRegistryLookup().itemsByName, name)) {
    throw new Error(`Invalid item name ${trimmed}`)
  }
  return name
}
