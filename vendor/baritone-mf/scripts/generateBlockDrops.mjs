#!/usr/bin/env node
// Generates src/api/utils/blockDrops.generated.ts from the vanilla 1.21.4 server jar.
//
// Usage:
//   node scripts/generateBlockDrops.mjs /path/to/server-1.21.4.jar
//
// The script extracts data/minecraft/loot_table/blocks/*.json (plus item/block tags) from
// the Mojang dedicated server jar and evaluates every block loot table with the same
// synthetic LootContext Baritone's BlockOptionalMeta builds:
//   - tool = netherite_pickaxe, and netherite_pickaxe with silk_touch level 1
//   - block_state = the block's default state (prismarine-registry 1.21.4)
//   - origin = (0, 0, 0), luck = 0, no explosion radius, no block entity, no this_entity
//   - random = LegacyRandomSource seeded 1 (fresh instance per evaluation)
// Upstream runs the normal roll always and unions the silk-touch roll when
// considerSilkTouch is true, so the generated `silk` array is the union of the normal
// evaluation and the silk-touch evaluation.
//
// The evaluator mirrors Minecraft 1.21.4's LootTable/LootPool/LootPoolEntryContainer/
// LootItemCondition/LootItemFunction/NumberProvider semantics (verified against the
// server jar bytecode). Any unsupported condition, function, entry, number provider,
// predicate field, formula or unknown JSON key causes the generator to fail loudly with
// the block/table path instead of silently skipping it.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const registryFactory = require('prismarine-registry')
const blockLoader = require('prismarine-block')

const JAR_PATH = process.argv[2]
if (!JAR_PATH) {
  console.error('Usage: node scripts/generateBlockDrops.mjs /path/to/server-1.21.4.jar')
  process.exit(2)
}
if (!existsSync(JAR_PATH)) {
  console.error(`Server jar not found: ${JAR_PATH}`)
  process.exit(2)
}

const OUT_PATH = fileURLToPath(new URL('../src/api/utils/blockDrops.generated.ts', import.meta.url))

function normalizeName (name) {
  return name.startsWith('minecraft:') ? name.slice('minecraft:'.length) : name
}

function fail (where, message) {
  throw new Error(`${where}: ${message}`)
}

function expectObject (value, where) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail(where, `expected object, got ${JSON.stringify(value)}`)
  }
  return value
}

function expectArray (value, where) {
  if (!Array.isArray(value)) {
    fail(where, `expected array, got ${JSON.stringify(value)}`)
  }
  return value
}

function expectKeys (obj, allowed, where) {
  expectObject(obj, where)
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      fail(where, `unsupported key ${JSON.stringify(key)} (allowed: ${allowed.join(', ')})`)
    }
  }
  return obj
}

function expectString (value, where) {
  if (typeof value !== 'string') {
    fail(where, `expected string, got ${JSON.stringify(value)}`)
  }
  return value
}

function expectNumber (value, where) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(where, `expected finite number, got ${JSON.stringify(value)}`)
  }
  return value
}

function expectInt (value, where) {
  const n = expectNumber(value, where)
  if (!Number.isInteger(n)) {
    fail(where, `expected integer, got ${value}`)
  }
  return n
}

function expectBoolean (value, where) {
  if (typeof value !== 'boolean') {
    fail(where, `expected boolean, got ${JSON.stringify(value)}`)
  }
  return value
}

// ---------------------------------------------------------------------------
// Vanilla LegacyRandomSource (net.minecraft.world.level.levelgen.LegacyRandomSource)
// ---------------------------------------------------------------------------
const LCG_MULTIPLIER = 25214903917n
const LCG_INCREMENT = 11n
const LCG_MASK = (1n << 48n) - 1n
const FLOAT_2_POW_MINUS_24 = 5.9604645e-8

class LegacyRandomSource {
  constructor (seed) {
    this.state = (BigInt(seed) ^ 0x5deece66dn) & LCG_MASK
  }

  next (bits) {
    this.state = (this.state * LCG_MULTIPLIER + LCG_INCREMENT) & LCG_MASK
    return Number(this.state >> BigInt(48 - bits))
  }

  nextInt (bound) {
    if (bound === undefined) {
      return this.next(32) | 0
    }
    if (!Number.isInteger(bound) || bound <= 0) {
      throw new Error(`Bound must be positive: ${bound}`)
    }
    if ((bound & (bound - 1)) === 0) {
      return Number((BigInt(bound) * BigInt(this.next(31))) >> 31n)
    }
    for (;;) {
      const bits = this.next(31)
      const val = bits % bound
      // Java int overflow semantics: (bits - val + (bound - 1)) < 0 retries.
      if (((bits - val + (bound - 1)) | 0) >= 0) {
        return val
      }
    }
  }

  nextFloat () {
    return Math.fround(this.next(24) * FLOAT_2_POW_MINUS_24)
  }
}

function javaFloorFloat (value) {
  return Math.floor(value)
}

function javaRoundFloat (value) {
  return Math.round(value)
}

// ---------------------------------------------------------------------------
// Registry / tags
// ---------------------------------------------------------------------------
const registry = registryFactory('1.21.4')
const Block = blockLoader(registry)
const itemIdByName = new Map()
for (const [name, item] of Object.entries(registry.itemsByName)) {
  itemIdByName.set(normalizeName(name), item.id)
}

const blockInfo = new Map()
for (const name of Object.keys(registry.blocksByName)) {
  const block = registry.blocksByName[name]
  const state = Block.fromStateId(block.defaultState, 0)
  if (state.name !== name) {
    fail(`registry block ${name}`, `default state ${block.defaultState} resolved to ${state.name}`)
  }
  const props = {}
  for (const [key, value] of Object.entries(state.getProperties())) {
    props[key] = typeof value === 'boolean' ? (value ? 'true' : 'false') : String(value)
  }
  blockInfo.set(name, { name, stateId: block.defaultState, props })
}

function loadTags (dir, kind) {
  const tags = new Map()
  if (!existsSync(dir)) {
    return tags
  }
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue
    const name = file.slice(0, -'.json'.length)
    const json = JSON.parse(readFileSync(join(dir, file), 'utf8'))
    expectKeys(json, ['values', 'replace'], `${kind} tag ${name}`)
    const values = expectArray(json.values, `${kind} tag ${name}.values`)
    tags.set(name, values)
  }
  const resolved = new Map()
  const resolving = new Set()
  const resolve = (rawTagName, where) => {
    const tagName = normalizeName(rawTagName)
    if (resolved.has(tagName)) {
      return resolved.get(tagName)
    }
    if (resolving.has(tagName)) {
      fail(where, `cyclic ${kind} tag #${tagName}`)
    }
    const raw = tags.get(tagName)
    if (raw === undefined) {
      fail(where, `unknown ${kind} tag #${tagName}`)
    }
    resolving.add(tagName)
    const entries = new Set()
    for (const rawEntry of raw) {
      let entryName = rawEntry
      let required = true
      if (rawEntry !== null && typeof rawEntry === 'object') {
        expectKeys(rawEntry, ['id', 'required'], `${kind} tag #${tagName} entry`)
        entryName = expectString(rawEntry.id, `${kind} tag #${tagName} entry.id`)
        required = rawEntry.required === undefined ? true : expectBoolean(rawEntry.required, `${kind} tag #${tagName} entry.required`)
      } else {
        entryName = expectString(rawEntry, `${kind} tag #${tagName} entry`)
      }
      if (entryName.startsWith('#')) {
        const nested = normalizeName(entryName.slice(1))
        if (tags.has(nested)) {
          for (const e of resolve(nested, where)) entries.add(e)
        } else if (required) {
          fail(where, `unknown nested ${kind} tag #${nested}`)
        }
      } else {
        entries.add(normalizeName(entryName))
      }
    }
    resolving.delete(tagName)
    resolved.set(tagName, entries)
    return entries
  }
  for (const tagName of tags.keys()) {
    resolve(tagName, `${kind} tags`)
  }
  return {
    resolve (tagName, where) {
      const normalized = normalizeName(tagName)
      if (!tags.has(normalized)) fail(where, `unknown ${kind} tag #${normalized}`)
      return resolve(normalized, where)
    }
  }
}

// ---------------------------------------------------------------------------
// Loot context / conditions / number providers / functions / entries
// ---------------------------------------------------------------------------
function makeContext (blockName, silkTouch) {
  const info = blockInfo.get(blockName)
  if (!info) fail(blockName, 'not in registry')
  const enchantments = new Map()
  if (silkTouch) {
    enchantments.set('silk_touch', 1)
  }
  return {
    random: new LegacyRandomSource(1),
    blockName,
    blockProps: info.props,
    tool: {
      item: 'netherite_pickaxe',
      enchantments
    },
    origin: { x: 0, y: 0, z: 0 },
    luck: 0.0,
    explosionRadius: null,
    thisEntity: null,
    blockEntity: null,
    dynamicDrops: new Map(),
    enchantmentLevel (enchantment) {
      if (enchantment === null || enchantment === undefined) return 0
      return this.tool.enchantments.get(normalizeName(enchantment)) ?? 0
    },
    getBlockAt (x, y, z) {
      const bx = Math.floor(x)
      const by = Math.floor(y)
      const bz = Math.floor(z)
      if (bx === 0 && by === 0 && bz === 0) {
        return { name: this.blockName, props: this.blockProps }
      }
      return { name: 'air', props: {} }
    }
  }
}

function parseNumberProvider (raw, where) {
  if (typeof raw === 'number') {
    expectNumber(raw, where)
    const floatValue = Math.fround(raw)
    return {
      getInt: () => javaRoundFloat(floatValue),
      getFloat: () => floatValue
    }
  }
  const obj = expectObject(raw, where)
  const type = expectString(obj.type, `${where}.type`)
  switch (type) {
    case 'minecraft:constant': {
      expectKeys(obj, ['type', 'value'], where)
      const floatValue = Math.fround(expectNumber(obj.value, `${where}.value`))
      return {
        getInt: () => javaRoundFloat(floatValue),
        getFloat: () => floatValue
      }
    }
    case 'minecraft:uniform': {
      expectKeys(obj, ['type', 'min', 'max'], where)
      const min = parseNumberProvider(obj.min, `${where}.min`)
      const max = parseNumberProvider(obj.max, `${where}.max`)
      return {
        getInt (ctx) {
          const minInt = min.getInt(ctx)
          const maxInt = max.getInt(ctx)
          if (minInt >= maxInt) return minInt
          return minInt + ctx.random.nextInt(maxInt - minInt + 1)
        },
        getFloat (ctx) {
          const minFloat = min.getFloat(ctx)
          const maxFloat = max.getFloat(ctx)
          if (minFloat >= maxFloat) return minFloat
          return Math.fround(Math.fround(ctx.random.nextFloat() * Math.fround(maxFloat - minFloat)) + minFloat)
        }
      }
    }
    case 'minecraft:binomial': {
      expectKeys(obj, ['type', 'n', 'p'], where)
      const nProvider = parseNumberProvider(obj.n, `${where}.n`)
      const pProvider = parseNumberProvider(obj.p, `${where}.p`)
      const getInt = (ctx) => {
        const n = nProvider.getInt(ctx)
        const p = pProvider.getFloat(ctx)
        let result = 0
        for (let i = 0; i < n; i++) {
          if (ctx.random.nextFloat() < p) result++
        }
        return result
      }
      return {
        getInt,
        getFloat: (ctx) => getInt(ctx)
      }
    }
    default:
      return fail(where, `unsupported number provider type ${JSON.stringify(type)}`)
  }
}

function rangeContains (levels, level, where) {
  const obj = expectKeys(levels, ['min', 'max'], where)
  if (obj.min !== undefined && level < expectInt(obj.min, `${where}.min`)) return false
  if (obj.max !== undefined && level > expectInt(obj.max, `${where}.max`)) return false
  return true
}

function holderSetContains (rawSet, value, tags, kind, where) {
  const normalized = normalizeName(value)
  if (typeof rawSet === 'string') {
    if (rawSet.startsWith('#')) {
      return tags.resolve(rawSet.slice(1), where).has(normalized)
    }
    return normalizeName(rawSet) === normalized
  }
  if (Array.isArray(rawSet)) {
    return rawSet.some(entry => holderSetContains(entry, value, tags, kind, where))
  }
  if (rawSet !== null && typeof rawSet === 'object') {
    expectKeys(rawSet, ['id', 'required'], where)
    const id = expectString(rawSet.id, `${where}.id`)
    if (id.startsWith('#')) {
      return tags.resolve(id.slice(1), where).has(normalized)
    }
    return normalizeName(id) === normalized
  }
  return fail(where, `unsupported ${kind} holder set ${JSON.stringify(rawSet)}`)
}

function testItemPredicate (predicate, ctx, itemTags, where) {
  const obj = expectKeys(predicate, ['items', 'predicates'], where)
  if (obj.items !== undefined) {
    if (!holderSetContains(obj.items, ctx.tool.item, itemTags, 'item', `${where}.items`)) {
      return false
    }
  }
  if (obj.predicates !== undefined) {
    const predicates = expectObject(obj.predicates, `${where}.predicates`)
    for (const [key, value] of Object.entries(predicates)) {
      if (key !== 'minecraft:enchantments') {
        fail(`${where}.predicates`, `unsupported item predicate ${JSON.stringify(key)}`)
      }
      const requirements = expectArray(value, `${where}.predicates.minecraft:enchantments`)
      // ItemEnchantments component predicate: a list of EnchantmentPredicate entries; the
      // component matches when any entry matches (upstream cq/bs). Each entry requires any
      // listed enchantment to be present with a level matching its IntRange (any level when
      // levels is omitted).
      let matched = false
      for (let i = 0; i < requirements.length; i++) {
        const reqWhere = `${where}.predicates.minecraft:enchantments[${i}]`
        const req = expectKeys(requirements[i], ['enchantments', 'levels'], reqWhere)
        const levels = req.levels === undefined ? null : req.levels
        const rawEnchants = req.enchantments
        const enchantList = Array.isArray(rawEnchants)
          ? rawEnchants
          : [rawEnchants]
        for (const rawEnchant of enchantList) {
          const enchant = expectString(rawEnchant, `${reqWhere}.enchantments`)
          if (enchant.startsWith('#')) {
            fail(reqWhere, `enchantment tags are not supported: ${enchant}`)
          }
          const level = ctx.enchantmentLevel(enchant)
          if (level === 0) continue
          if (levels === null || rangeContains(levels, level, `${reqWhere}.levels`)) {
            matched = true
            break
          }
        }
        if (matched) break
      }
      if (!matched) return false
    }
  }
  return true
}

function testCondition (cond, ctx, tags, where) {
  if (cond === null || typeof cond !== 'object' || Array.isArray(cond)) {
    fail(where, `expected condition object, got ${JSON.stringify(cond)}`)
  }
  const type = expectString(cond.condition, `${where}.condition`)
  switch (type) {
    case 'minecraft:survives_explosion': {
      expectKeys(cond, ['condition'], where)
      if (ctx.explosionRadius === null) return true
      const chance = Math.fround(1.0 / Math.fround(ctx.explosionRadius))
      return ctx.random.nextFloat() <= chance
    }
    case 'minecraft:inverted': {
      expectKeys(cond, ['condition', 'term'], where)
      return !testCondition(cond.term, ctx, tags, `${where}.term`)
    }
    case 'minecraft:any_of': {
      expectKeys(cond, ['condition', 'terms'], where)
      const terms = expectArray(cond.terms, `${where}.terms`)
      for (let i = 0; i < terms.length; i++) {
        if (testCondition(terms[i], ctx, tags, `${where}.terms[${i}]`)) return true
      }
      return false
    }
    case 'minecraft:block_state_property': {
      expectKeys(cond, ['condition', 'block', 'properties'], where)
      const blockName = normalizeName(expectString(cond.block, `${where}.block`))
      if (blockName !== ctx.blockName) return false
      if (cond.properties === undefined) return true
      const props = expectObject(cond.properties, `${where}.properties`)
      for (const [key, rawExpected] of Object.entries(props)) {
        if (typeof rawExpected !== 'string') {
          fail(`${where}.properties.${key}`, `unsupported non-string property matcher ${JSON.stringify(rawExpected)}`)
        }
        const actual = ctx.blockProps[key]
        if (actual === undefined) return false
        if (String(actual) !== rawExpected) return false
      }
      return true
    }
    case 'minecraft:match_tool': {
      expectKeys(cond, ['condition', 'predicate'], where)
      if (ctx.tool === null) return false
      if (cond.predicate === undefined) return true
      return testItemPredicate(cond.predicate, ctx, tags.item, `${where}.predicate`)
    }
    case 'minecraft:table_bonus': {
      expectKeys(cond, ['condition', 'enchantment', 'chances'], where)
      const enchantment = expectString(cond.enchantment, `${where}.enchantment`)
      const chances = expectArray(cond.chances, `${where}.chances`).map((c, i) => Math.fround(expectNumber(c, `${where}.chances[${i}]`)))
      if (chances.length === 0) fail(where, 'table_bonus chances must not be empty')
      const level = ctx.tool === null ? 0 : ctx.enchantmentLevel(enchantment)
      const chance = chances[Math.min(level, chances.length - 1)]
      return ctx.random.nextFloat() < chance
    }
    case 'minecraft:random_chance': {
      expectKeys(cond, ['condition', 'chance'], where)
      const provider = parseNumberProvider(cond.chance, `${where}.chance`)
      const chance = provider.getFloat(ctx)
      return ctx.random.nextFloat() < chance
    }
    case 'minecraft:entity_properties': {
      expectKeys(cond, ['condition', 'entity', 'predicate'], where)
      const entityTarget = expectString(cond.entity, `${where}.entity`)
      if (entityTarget !== 'this') {
        fail(where, `unsupported entity_properties target ${JSON.stringify(entityTarget)}`)
      }
      // LootContext.Builder in Baritone supplies no THIS_ENTITY. eze: an absent predicate
      // matches; a present predicate runs EntityPredicate.matches(level, origin, null) which
      // immediately returns false when the entity is null.
      if (cond.predicate === undefined) return true
      const predicate = expectObject(cond.predicate, `${where}.predicate`)
      if (Object.keys(predicate).length !== 0) {
        fail(where, 'non-empty entity_properties predicate is not supported')
      }
      return false
    }
    case 'minecraft:location_check': {
      expectKeys(cond, ['condition', 'offsetX', 'offsetY', 'offsetZ', 'predicate'], where)
      const offsetX = cond.offsetX === undefined ? 0 : expectInt(cond.offsetX, `${where}.offsetX`)
      const offsetY = cond.offsetY === undefined ? 0 : expectInt(cond.offsetY, `${where}.offsetY`)
      const offsetZ = cond.offsetZ === undefined ? 0 : expectInt(cond.offsetZ, `${where}.offsetZ`)
      if (cond.predicate === undefined) return true
      const predicate = expectKeys(cond.predicate, ['block'], `${where}.predicate`)
      if (predicate.block === undefined) {
        // LocationPredicate with no constrained fields matches.
        return true
      }
      const blockPred = expectKeys(predicate.block, ['blocks', 'state'], `${where}.predicate.block`)
      const posBlock = ctx.getBlockAt(ctx.origin.x + offsetX, ctx.origin.y + offsetY, ctx.origin.z + offsetZ)
      if (blockPred.blocks !== undefined) {
        if (!holderSetContains(blockPred.blocks, posBlock.name, tags.block, 'block', `${where}.predicate.block.blocks`)) {
          return false
        }
      }
      if (blockPred.state !== undefined) {
        const props = expectObject(blockPred.state, `${where}.predicate.block.state`)
        for (const [key, expected] of Object.entries(props)) {
          if (typeof expected !== 'string') {
            fail(`${where}.predicate.block.state.${key}`, `unsupported non-string property matcher ${JSON.stringify(expected)}`)
          }
          const actual = posBlock.props[key]
          if (actual === undefined || String(actual) !== expected) return false
        }
      }
      return true
    }
    default:
      return fail(where, `unsupported loot condition ${JSON.stringify(type)}`)
  }
}

function testConditions (conditions, ctx, tags, where) {
  if (conditions === undefined) return true
  const list = expectArray(conditions, where)
  for (let i = 0; i < list.length; i++) {
    if (!testCondition(list[i], ctx, tags, `${where}[${i}]`)) return false
  }
  return true
}

function applyBonusFormula (formula, parameters, level, count, random, where) {
  switch (formula) {
    case 'minecraft:ore_drops': {
      if (parameters !== undefined) {
        expectKeys(parameters, [], where)
      }
      if (level > 0) {
        let extra = random.nextInt(level + 2) - 1
        if (extra < 0) extra = 0
        return count * (extra + 1)
      }
      return count
    }
    case 'minecraft:uniform_bonus_count': {
      const params = expectKeys(parameters, ['bonusMultiplier'], where)
      const multiplier = expectInt(params.bonusMultiplier, `${where}.bonusMultiplier`)
      return count + random.nextInt(multiplier * level + 1)
    }
    case 'minecraft:binomial_with_bonus_count': {
      const params = expectKeys(parameters, ['extra', 'probability'], where)
      const extra = expectInt(params.extra, `${where}.extra`)
      const probability = Math.fround(expectNumber(params.probability, `${where}.probability`))
      let result = count
      for (let i = 0; i < level + extra; i++) {
        if (random.nextFloat() < probability) result++
      }
      return result
    }
    default:
      return fail(where, `unsupported apply_bonus formula ${JSON.stringify(formula)}`)
  }
}

function parseLimit (rawLimit, where) {
  if (typeof rawLimit === 'number') {
    const value = Math.round(Math.fround(expectNumber(rawLimit, where)))
    return { min: value, max: value }
  }
  const obj = expectKeys(rawLimit, ['min', 'max'], where)
  const min = obj.min === undefined ? null : parseNumberProvider(obj.min, `${where}.min`)
  const max = obj.max === undefined ? null : parseNumberProvider(obj.max, `${where}.max`)
  return { min, max }
}

function applyFunction (fn, stack, ctx, tags, where) {
  if (fn === null || typeof fn !== 'object' || Array.isArray(fn)) {
    fail(where, `expected function object, got ${JSON.stringify(fn)}`)
  }
  const type = expectString(fn.function, `${where}.function`)
  const conditions = fn.conditions
  if (!testConditions(conditions, ctx, tags, `${where}.conditions`)) {
    return stack
  }
  switch (type) {
    case 'minecraft:set_count': {
      expectKeys(fn, ['function', 'conditions', 'count', 'add'], where)
      const provider = parseNumberProvider(fn.count, `${where}.count`)
      const add = fn.add === undefined ? false : expectBoolean(fn.add, `${where}.add`)
      const current = add ? stack.count : 0
      stack.count = current + provider.getInt(ctx)
      return stack
    }
    case 'minecraft:apply_bonus': {
      expectKeys(fn, ['function', 'conditions', 'enchantment', 'formula', 'parameters'], where)
      const enchantment = expectString(fn.enchantment, `${where}.enchantment`)
      const formula = expectString(fn.formula, `${where}.formula`)
      if (ctx.tool !== null) {
        const level = ctx.enchantmentLevel(enchantment)
        stack.count = applyBonusFormula(formula, fn.parameters, level, stack.count, ctx.random, `${where}.parameters`)
      } else if (fn.parameters !== undefined) {
        // Still validate the parameters shape even when no tool is supplied.
        applyBonusFormula(formula, fn.parameters, 0, 0, ctx.random, `${where}.parameters`)
      }
      return stack
    }
    case 'minecraft:explosion_decay': {
      expectKeys(fn, ['function', 'conditions'], where)
      if (ctx.explosionRadius !== null) {
        const chance = Math.fround(1.0 / Math.fround(ctx.explosionRadius))
        const count = stack.count
        let kept = 0
        for (let i = 0; i < count; i++) {
          if (ctx.random.nextFloat() <= chance) kept++
        }
        stack.count = kept
      }
      return stack
    }
    case 'minecraft:copy_components': {
      expectKeys(fn, ['function', 'conditions', 'source', 'include', 'exclude'], where)
      const source = expectString(fn.source, `${where}.source`)
      if (source !== 'block_entity') {
        fail(where, `unsupported copy_components source ${JSON.stringify(source)}`)
      }
      if (ctx.blockEntity === null) {
        // No block entity in the synthetic LootParams: copies nothing; item identity unchanged.
      }
      for (const key of ['include', 'exclude']) {
        if (fn[key] !== undefined) {
          expectArray(fn[key], `${where}.${key}`).forEach((entry, i) => expectString(entry, `${where}.${key}[${i}]`))
        }
      }
      return stack
    }
    case 'minecraft:copy_state': {
      expectKeys(fn, ['function', 'conditions', 'block', 'properties'], where)
      const blockName = normalizeName(expectString(fn.block, `${where}.block`))
      if (!blockInfo.has(blockName)) fail(where, `copy_state block ${blockName} not in registry`)
      expectArray(fn.properties, `${where}.properties`).forEach((entry, i) => expectString(entry, `${where}.properties[${i}]`))
      // Copies block state properties onto components; item identity is unchanged.
      return stack
    }
    case 'minecraft:limit_count': {
      expectKeys(fn, ['function', 'conditions', 'limit'], where)
      const { min, max } = parseLimit(fn.limit, `${where}.limit`)
      const current = stack.count
      if (min !== null && max !== null) {
        const minValue = min.getInt(ctx)
        const maxValue = max.getInt(ctx)
        stack.count = current < minValue ? minValue : Math.min(current, maxValue)
      } else if (min !== null) {
        stack.count = Math.max(min.getInt(ctx), current)
      } else if (max !== null) {
        stack.count = Math.min(max.getInt(ctx), current)
      }
      return stack
    }
    default:
      return fail(where, `unsupported loot function ${JSON.stringify(type)}`)
  }
}

function applyFunctions (functions, stack, ctx, tags, where) {
  if (functions === undefined) return stack
  const list = expectArray(functions, where)
  let current = stack
  for (let i = 0; i < list.length; i++) {
    current = applyFunction(list[i], current, ctx, tags, `${where}[${i}]`)
  }
  return current
}

function parseEntryBase (entry, where, extra) {
  expectKeys(entry, ['type', 'conditions', 'functions', 'weight', 'quality', ...extra], where)
  const weight = entry.weight === undefined ? 1 : expectInt(entry.weight, `${where}.weight`)
  const quality = entry.quality === undefined ? 0 : expectInt(entry.quality, `${where}.quality`)
  return { weight, quality, conditions: entry.conditions, functions: entry.functions }
}

function expandEntry (entry, ctx, tags, choiceConsumer, where) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    fail(where, `expected entry object, got ${JSON.stringify(entry)}`)
  }
  const type = expectString(entry.type, `${where}.type`)
  switch (type) {
    case 'minecraft:item': {
      const base = parseEntryBase(entry, where, ['name'])
      const itemName = normalizeName(expectString(entry.name, `${where}.name`))
      if (!itemIdByName.has(itemName)) fail(where, `item ${itemName} not in registry`)
      if (!testConditions(base.conditions, ctx, tags, `${where}.conditions`)) return false
      choiceConsumer({
        weight: base.weight,
        quality: base.quality,
        apply (consumer) {
          const stack = { item: itemName, count: 1 }
          const wrapped = (s) => consumer(applyFunctions(base.functions, s, ctx, tags, `${where}.functions`))
          wrapped(stack)
        }
      })
      return true
    }
    case 'minecraft:dynamic': {
      const base = parseEntryBase(entry, where, ['name'])
      const dynamicName = normalizeName(expectString(entry.name, `${where}.name`))
      if (!testConditions(base.conditions, ctx, tags, `${where}.conditions`)) return false
      choiceConsumer({
        weight: base.weight,
        quality: base.quality,
        apply (consumer) {
          // LootParams in BlockOptionalMeta supplies no dynamic drops; context.a(name, ...)
          // is a no-op when the key is absent.
          if (ctx.dynamicDrops.has(dynamicName)) {
            fail(where, `unexpected dynamic drop provider ${dynamicName}`)
          }
          void consumer
        }
      })
      return true
    }
    case 'minecraft:alternatives': {
      expectKeys(entry, ['type', 'children', 'conditions'], where)
      if (!testConditions(entry.conditions, ctx, tags, `${where}.conditions`)) return false
      const children = expectArray(entry.children, `${where}.children`)
      for (let i = 0; i < children.length; i++) {
        if (expandEntry(children[i], ctx, tags, choiceConsumer, `${where}.children[${i}]`)) {
          return true
        }
      }
      return false
    }
    default:
      return fail(where, `unsupported loot entry type ${JSON.stringify(type)}`)
  }
}

function addRandomItem (entries, ctx, tags, consumer, where) {
  const choices = []
  let totalWeight = 0
  for (let i = 0; i < entries.length; i++) {
    const entryWhere = `${where}.entries[${i}]`
    expandEntry(entries[i], ctx, tags, choice => {
      // ewk expanded entry weight: max(floor(weight + quality * luck), 0)
      const weight = Math.max(
        javaFloorFloat(Math.fround(Math.fround(choice.weight) + Math.fround(Math.fround(choice.quality) * ctx.luck))),
        0
      )
      if (weight > 0) {
        choices.push({ choice, weight })
        totalWeight += weight
      }
    }, entryWhere)
  }
  if (totalWeight === 0 || choices.length === 0) return
  if (choices.length === 1) {
    choices[0].choice.apply(consumer)
    return
  }
  let pick = ctx.random.nextInt(totalWeight)
  for (const { choice, weight } of choices) {
    pick -= weight
    if (pick < 0) {
      choice.apply(consumer)
      return
    }
  }
}

function evaluatePool (pool, ctx, tags, consumer, where) {
  expectKeys(pool, ['rolls', 'bonus_rolls', 'entries', 'conditions', 'functions'], where)
  if (!testConditions(pool.conditions, ctx, tags, `${where}.conditions`)) {
    return
  }
  const poolFunctions = pool.functions === undefined ? [] : expectArray(pool.functions, `${where}.functions`)
  const decorated = (stack) => {
    let current = stack
    for (let i = 0; i < poolFunctions.length; i++) {
      current = applyFunction(poolFunctions[i], current, ctx, tags, `${where}.functions[${i}]`)
    }
    consumer(current)
  }
  const rollsProvider = parseNumberProvider(pool.rolls, `${where}.rolls`)
  const bonusProvider = pool.bonus_rolls === undefined
    ? parseNumberProvider(0.0, `${where}.bonus_rolls`)
    : parseNumberProvider(pool.bonus_rolls, `${where}.bonus_rolls`)
  const rolls = rollsProvider.getInt(ctx) + javaFloorFloat(Math.fround(bonusProvider.getFloat(ctx) * ctx.luck))
  const entries = expectArray(pool.entries, `${where}.entries`)
  for (let i = 0; i < rolls; i++) {
    addRandomItem(entries, ctx, tags, decorated, where)
  }
}

function evaluateTable (table, ctx, tags, where) {
  expectKeys(table, ['type', 'pools', 'functions', 'random_sequence'], where)
  const type = expectString(table.type, `${where}.type`)
  if (type !== 'minecraft:block') {
    fail(where, `unexpected loot table type ${JSON.stringify(type)}`)
  }
  const stacks = []
  const tableFunctions = table.functions === undefined ? [] : expectArray(table.functions, `${where}.functions`)
  const output = (stack) => {
    let current = stack
    for (let i = 0; i < tableFunctions.length; i++) {
      current = applyFunction(tableFunctions[i], current, ctx, tags, `${where}.functions[${i}]`)
    }
    stacks.push(current)
  }
  const pools = table.pools === undefined ? [] : expectArray(table.pools, `${where}.pools`)
  for (let i = 0; i < pools.length; i++) {
    evaluatePool(pools[i], ctx, tags, output, `${where}.pools[${i}]`)
  }
  return stacks
}

// ---------------------------------------------------------------------------
// Extract jar + evaluate all block tables
// ---------------------------------------------------------------------------
const tempDir = mkdtempSync(join(tmpdir(), 'baritone-block-drops-'))
let lootTables
let itemTags
let blockTags
try {
  const patterns = [
    'data/minecraft/loot_table/blocks/*.json',
    'data/minecraft/tags/item/*.json',
    'data/minecraft/tags/block/*.json'
  ]
  try {
    execFileSync('unzip', ['-q', '-o', JAR_PATH, ...patterns, '-d', tempDir], { stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    throw new Error(`Failed to extract loot tables/tags from ${JAR_PATH} with unzip: ${error instanceof Error ? error.message : String(error)}`)
  }
  const lootDir = join(tempDir, 'data', 'minecraft', 'loot_table', 'blocks')
  lootTables = new Map()
  for (const file of readdirSync(lootDir)) {
    if (!file.endsWith('.json')) continue
    const blockName = file.slice(0, -'.json'.length)
    lootTables.set(blockName, JSON.parse(readFileSync(join(lootDir, file), 'utf8')))
  }
  itemTags = loadTags(join(tempDir, 'data', 'minecraft', 'tags', 'item'), 'item')
  blockTags = loadTags(join(tempDir, 'data', 'minecraft', 'tags', 'block'), 'block')
} finally {
  rmSync(tempDir, { recursive: true, force: true })
}

const tags = { item: itemTags, block: blockTags }

// Vanilla Blocks copies a standing block's loot table onto its wall-attached variants
// (wall torches, wall signs/hanging signs, wall skulls/heads, wall banners, coral wall fans)
// via Block#getLootTable(), so blocks without their own loot_table/blocks/<name>.json inherit
// the table of their standing counterpart. The standing counterpart is found by removing the
// underscore-delimited "wall" token (wall_torch -> torch, redstone_wall_torch -> redstone_torch,
// oak_wall_sign -> oak_sign, tube_coral_wall_fan -> tube_coral_fan, ...). Direct files always
// win; the remaining missing blocks must be exactly the vanilla no-loot-table blocks.
const EXPECTED_NO_LOOT_TABLE_BLOCKS = new Set([
  'air',
  'bedrock',
  'water',
  'lava',
  'piston_head',
  'moving_piston',
  'end_portal',
  'end_portal_frame',
  'command_block',
  'repeating_command_block',
  'chain_command_block',
  'barrier',
  'light',
  'end_gateway',
  'structure_void',
  'bubble_column',
  'void_air',
  'cave_air',
  'structure_block',
  'jigsaw'
])
const EXPECTED_WALL_TABLE_COUNT = 60
const EXPECTED_MISSING_TABLE_COUNT = 20

function wallStandingCounterpart (blockName) {
  const segments = blockName.split('_')
  if (!segments.includes('wall')) {
    return null
  }
  const counterpart = segments.filter(segment => segment !== 'wall').join('_')
  return counterpart === '' ? null : counterpart
}

const lootTableForBlock = new Map()
const wallResolvedTables = new Map()
const blocksWithoutLootTable = new Set()
for (const blockName of blockInfo.keys()) {
  const direct = lootTables.get(blockName)
  if (direct !== undefined) {
    lootTableForBlock.set(blockName, direct)
    continue
  }
  const counterpart = wallStandingCounterpart(blockName)
  const inherited = counterpart === null ? undefined : lootTables.get(counterpart)
  if (counterpart !== null && inherited !== undefined) {
    lootTableForBlock.set(blockName, inherited)
    wallResolvedTables.set(blockName, counterpart)
  } else {
    blocksWithoutLootTable.add(blockName)
  }
}

if (wallResolvedTables.size !== EXPECTED_WALL_TABLE_COUNT) {
  fail('block loot table lookup',
    `expected ${EXPECTED_WALL_TABLE_COUNT} wall-attached blocks to inherit a standing loot table, got ${wallResolvedTables.size}: ${[...wallResolvedTables.keys()].sort().join(', ')}`)
}
for (const [blockName, counterpart] of wallResolvedTables) {
  if (!lootTables.has(counterpart)) {
    fail(blockName, `resolved wall counterpart ${counterpart} has no loot table`)
  }
}
if (blocksWithoutLootTable.size !== EXPECTED_MISSING_TABLE_COUNT) {
  fail('block loot table lookup',
    `expected ${EXPECTED_MISSING_TABLE_COUNT} blocks without a loot table, got ${blocksWithoutLootTable.size}: ${[...blocksWithoutLootTable].sort().join(', ')}`)
}
for (const blockName of blocksWithoutLootTable) {
  if (!EXPECTED_NO_LOOT_TABLE_BLOCKS.has(blockName)) {
    fail(blockName, 'missing loot table block is not in the expected vanilla no-loot-table list')
  }
}
for (const blockName of EXPECTED_NO_LOOT_TABLE_BLOCKS) {
  if (!blocksWithoutLootTable.has(blockName)) {
    fail(blockName, 'expected block without a loot table unexpectedly resolved or has a loot table')
  }
}

function evaluateBlock (blockName, lootTable, silkTouch, tableName) {
  const ctx = makeContext(blockName, silkTouch)
  const stacks = evaluateTable(lootTable, ctx, tags, `${blockName} <- ${tableName}`)
  const ids = new Set()
  for (const stack of stacks) {
    const id = itemIdByName.get(stack.item)
    if (id === undefined) {
      fail(`${blockName}.json`, `dropped item ${stack.item} not in registry`)
    }
    ids.add(id)
  }
  return [...ids]
}

function unionSorted (a, b) {
  return [...new Set([...a, ...b])].sort((x, y) => x - y)
}

const dropEntries = new Map()
for (const blockName of [...blockInfo.keys()].sort()) {
  const table = lootTableForBlock.get(blockName)
  let normal = []
  let silk = []
  if (table !== undefined) {
    const tableName = wallResolvedTables.get(blockName) ?? blockName
    try {
      const normalItems = evaluateBlock(blockName, table, false, tableName)
      const silkItems = evaluateBlock(blockName, table, true, tableName)
      normal = unionSorted(normalItems, [])
      // Upstream runs the normal roll and then, for considerSilkTouch, also runs the
      // silk-touch roll and unions both item lists.
      silk = unionSorted(normalItems, silkItems)
    } catch (error) {
      throw new Error(`Failed evaluating loot table for ${blockName} (table ${tableName}): ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
    }
  }
  dropEntries.set(blockName, { normal, silk })
}

const jarBytes = readFileSync(JAR_PATH)
const jarHash = createHash('sha256').update(jarBytes).digest('hex')

function formatArray (ids) {
  return `[${ids.join(', ')}]`
}

let generated = ''
generated += '// Generated by scripts/generateBlockDrops.mjs from the Mojang 1.21.4 dedicated server jar.\n'
generated += '// Do not edit manually; regenerate with:\n'
generated += '//   node scripts/generateBlockDrops.mjs /path/to/server-1.21.4.jar\n'
generated += `// server jar sha256: ${jarHash}\n`
generated += '//\n'
generated += '// Each block maps to the item ids dropped by evaluating its vanilla block loot table\n'
generated += '// (wall-attached blocks inherit their standing counterpart\'s table via Block#getLootTable)\n'
generated += '// with Baritone\'s synthetic LootParams: tool = netherite_pickaxe, default block state, origin 0,\n'
generated += '// LegacyRandomSource seed 1. `normal` is the non-silk roll; `silk` is the upstream\n'
generated += '// considerSilkTouch union of the normal roll and a silk_touch level 1 netherite pickaxe roll.\n'
generated += '\n'
generated += 'export interface BlockDropEntry {\n'
generated += '  readonly normal: readonly number[]\n'
generated += '  readonly silk: readonly number[]\n'
generated += '}\n'
generated += '\n'
generated += 'export const BLOCK_DROPS: Readonly<Record<string, BlockDropEntry>> = {\n'
for (const [blockName, entry] of dropEntries) {
  generated += `  '${blockName}': { normal: ${formatArray(entry.normal)}, silk: ${formatArray(entry.silk)} },\n`
}
generated += '}\n'

writeFileSync(OUT_PATH, generated, 'utf8')

const nonEmpty = [...dropEntries.values()].filter(entry => entry.normal.length > 0 || entry.silk.length > 0).length
console.log(`Wrote ${OUT_PATH}`)
console.log(`Evaluated ${lootTables.size} block loot tables across ${dropEntries.size} registry blocks (${nonEmpty} with drops; ${wallResolvedTables.size} wall-attached blocks inherited standing tables; ${blocksWithoutLootTable.size} blocks have no loot table).`)
console.log(`server jar sha256: ${jarHash}`)
