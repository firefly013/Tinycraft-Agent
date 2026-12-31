import registryLoader from 'prismarine-registry'
import blockLoader from 'prismarine-block'
import type { BlockDef } from './BlockState'

/**
 * Offline 1.21.4 block registry backed by prismarine-registry + prismarine-block.
 * Does not require a bot or a network connection.
 */

export interface BlockStatePropertyDef {
  name: string
  type: 'bool' | 'enum' | 'int'
  num_values: number
  values?: string[]
}

export interface RegistryBlock {
  id: number
  name: string
  defaultState: number
  minStateId: number
  maxStateId: number
  states?: BlockStatePropertyDef[]
}

export interface PrismarineBlock {
  stateId: number
  name: string
  hardness: number
  diggable: boolean
  boundingBox: string
  shapes: number[][]
  isWaterlogged?: boolean
  getProperties (): Record<string, string | number | boolean>
}

interface PrismarineBlockCtor {
  fromStateId (stateId: number, biomeId: number): PrismarineBlock
  fromProperties (
    typeId: string | number,
    properties: Record<string, string | number | boolean>,
    biomeId: number
  ): PrismarineBlock
}

interface RegistryData {
  blocksByName: Record<string, RegistryBlock>
  blocksByStateId: Array<RegistryBlock | undefined>
}

export const registry = registryLoader('1.21.4')
const data = registry as unknown as RegistryData
const BlockCtor = blockLoader(registry) as unknown as PrismarineBlockCtor

export function normalizeBlockName (name: string): string {
  return name.startsWith('minecraft:') ? name.slice('minecraft:'.length) : name
}

export function getRegistryBlock (name: string): RegistryBlock {
  const normalized = normalizeBlockName(name)
  const block = Object.prototype.hasOwnProperty.call(data.blocksByName, normalized)
    ? data.blocksByName[normalized]
    : undefined
  if (!block) throw new Error(`Unknown block: ${name}`)
  return block
}

export function getRegistryBlockForStateId (stateId: number): RegistryBlock {
  if (!Number.isInteger(stateId)) {
    throw new RangeError(`Invalid block state id: ${stateId}`)
  }
  const block = data.blocksByStateId[stateId]
  if (!block) throw new RangeError(`Unknown block state id: ${stateId}`)
  return block
}

const blockDefById = new Map<number, BlockDef>()

export function getBlockDefForRegistryBlock (block: RegistryBlock): BlockDef {
  let def = blockDefById.get(block.id)
  if (!def) {
    def = Object.freeze({ id: block.id, name: block.name })
    blockDefById.set(block.id, def)
  }
  return def
}

export function getBlockDefForName (name: string): BlockDef {
  return getBlockDefForRegistryBlock(getRegistryBlock(name))
}

export function getBlockDefForStateId (stateId: number): BlockDef {
  return getBlockDefForRegistryBlock(getRegistryBlockForStateId(stateId))
}

export function createBlockForStateId (stateId: number): PrismarineBlock {
  const regBlock = getRegistryBlockForStateId(stateId)
  const block = BlockCtor.fromStateId(stateId, 0)
  if (block.name !== regBlock.name) {
    throw new Error(`Block state ${stateId} resolved to ${block.name}, expected ${regBlock.name}`)
  }
  return block
}

function normalizePropertyValue (
  blockName: string,
  def: BlockStatePropertyDef,
  value: string | number | boolean
): string | number | boolean {
  switch (def.type) {
    case 'bool': {
      if (typeof value === 'boolean') return value
      if (value === 'true') return true
      if (value === 'false') return false
      throw new Error(`Invalid boolean value ${JSON.stringify(value)} for property "${def.name}" of block ${blockName}`)
    }
    case 'enum': {
      if (typeof value === 'boolean') {
        throw new Error(`Invalid enum value ${JSON.stringify(value)} for property "${def.name}" of block ${blockName}`)
      }
      const normalized = String(value)
      if (!def.values?.includes(normalized)) {
        throw new Error(
          `Invalid value ${JSON.stringify(value)} for property "${def.name}" of block ${blockName}; ` +
          `expected one of ${JSON.stringify(def.values)}`
        )
      }
      return normalized
    }
    case 'int': {
      if (def.values) {
        if (typeof value === 'boolean') {
          throw new Error(`Invalid integer value ${JSON.stringify(value)} for property "${def.name}" of block ${blockName}`)
        }
        const normalized = String(value)
        if (!def.values.includes(normalized)) {
          throw new Error(
            `Invalid value ${JSON.stringify(value)} for property "${def.name}" of block ${blockName}; ` +
            `expected one of ${JSON.stringify(def.values)}`
          )
        }
        return normalized
      }
      const numeric = typeof value === 'number'
        ? value
        : typeof value === 'string' && value.trim() !== ''
          ? Number(value)
          : Number.NaN
      if (!Number.isInteger(numeric)) {
        throw new Error(`Invalid integer value ${JSON.stringify(value)} for property "${def.name}" of block ${blockName}`)
      }
      return numeric
    }
    default:
      throw new Error(`Unsupported property type for "${def.name}" of block ${blockName}`)
  }
}

function propertyValueEquals (
  expected: string | number | boolean,
  actual: string | number | boolean | undefined
): boolean {
  if (typeof expected === 'boolean' || typeof actual === 'boolean') return expected === actual
  if (typeof expected === 'number' || typeof actual === 'number') {
    return Number(expected) === Number(actual)
  }
  return expected === actual
}

export function createBlockFromName (
  name: string,
  properties?: Record<string, string | number | boolean>
): PrismarineBlock {
  const regBlock = getRegistryBlock(name)
  const defaults = BlockCtor.fromStateId(regBlock.defaultState, 0).getProperties()
  const stateDefs = regBlock.states ?? []
  const normalized: Record<string, string | number | boolean> = {}

  if (properties) {
    for (const [prop, rawValue] of Object.entries(properties)) {
      const def = stateDefs.find(state => state.name === prop)
      if (!def) {
        throw new Error(`Block ${regBlock.name} has no property "${prop}"`)
      }
      normalized[prop] = normalizePropertyValue(regBlock.name, def, rawValue)
    }
  }

  const merged = { ...defaults, ...normalized }
  let block: PrismarineBlock
  try {
    block = BlockCtor.fromProperties(regBlock.name, merged, 0)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`Failed to resolve state for block ${regBlock.name} with properties ${JSON.stringify(normalized)}: ${message}`)
  }

  if (
    block.name !== regBlock.name ||
    !Number.isInteger(block.stateId) ||
    block.stateId < regBlock.minStateId ||
    block.stateId > regBlock.maxStateId
  ) {
    throw new Error(
      `Block ${regBlock.name} with properties ${JSON.stringify(normalized)} resolved to invalid state ` +
      `${block.name}#${block.stateId} (expected range ${regBlock.minStateId}..${regBlock.maxStateId})`
    )
  }

  const actual = block.getProperties()
  for (const [prop, expected] of Object.entries(normalized)) {
    if (!propertyValueEquals(expected, actual[prop])) {
      throw new Error(
        `Block ${regBlock.name} state ${block.stateId} property "${prop}" resolved to ` +
        `${JSON.stringify(actual[prop])}, expected ${JSON.stringify(expected)}`
      )
    }
  }

  return block
}
