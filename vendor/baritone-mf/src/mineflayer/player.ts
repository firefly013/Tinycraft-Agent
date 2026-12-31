// Adapter implementing PlayerLike over a mineflayer bot.

import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import { AABB } from '../api/utils/AABB'
import { BlockPos } from '../api/utils/BlockPos'
import { BlockState } from '../utils/BlockState'
import { Attributes } from '../api/utils/Attributes'
import type {
  AbilitiesLike,
  EffectInstanceLike,
  EquipmentSlot,
  FoodDataLike,
  InventoryLike,
  ItemLike,
  PlayerLike
} from '../api/utils/PlayerLike'

const TO_DEG = 180 / Math.PI
const TO_RAD = Math.PI / 180
const QUICK_BAR_START = 36
const OFFHAND_SLOT = 45
// Vanilla player inventory armor slots in mineflayer's raw slot layout.
const ARMOR_HEAD_SLOT = 5
const ARMOR_CHEST_SLOT = 6
const ARMOR_LEGS_SLOT = 7
const ARMOR_FEET_SLOT = 8
const MAX_AIR_SUPPLY = 300
// mineflayer stores bot.oxygenLevel = round(air_supply / 15), so air supply in ticks is * 15.
const AIR_SUPPLY_SCALE = 15

const EMPTY_ITEM: ItemLike = {
  type: 0,
  name: 'air',
  count: 0,
  enchantments: [],
  isEmpty: () => true,
  getDamageValue: () => 0,
  getMaxDamage: () => 0
}

export interface RawItem {
  type: number
  name: string
  count: number
  nbt?: unknown
  components?: { type?: string; data?: unknown }[]
  componentMap?: Map<string, { data?: unknown }>
  enchants?: { name?: string | null; lvl?: number }[]
  durabilityUsed?: number | null
  maxDurability?: number | null
}

export function toItemLike (raw: RawItem | null | undefined): ItemLike {
  if (raw == null) {
    return EMPTY_ITEM
  }
  let enchantments: { name: string; level: number }[] = []
  try {
    enchantments = (raw.enchants ?? [])
      .filter(e => typeof e.name === 'string')
      .map(e => ({ name: e.name as string, level: e.lvl ?? 0 }))
  } catch (ignored) {
    // prismarine-item throws for item types without readable enchantment data; treat as unenchanted.
  }
  return {
    type: raw.type,
    name: raw.name,
    count: raw.count,
    nbt: raw.nbt,
    enchantments,
    isEmpty: () => raw.count <= 0,
    getDamageValue: () => raw.durabilityUsed ?? 0,
    getMaxDamage: () => raw.maxDurability ?? 0,
    getComponent: (name: string) => {
      if (raw.componentMap !== undefined && raw.componentMap !== null && typeof raw.componentMap.get === 'function') {
        const component = raw.componentMap.get(name)
        if (component !== undefined) {
          return component?.data
        }
      }
      if (Array.isArray(raw.components)) {
        const component = raw.components.find(candidate => candidate?.type === name)
        if (component !== undefined) {
          return component.data
        }
      }
      return undefined
    }
  }
}

class MineflayerInventory implements InventoryLike {
  private readonly bot: Bot

  constructor (bot: Bot) {
    this.bot = bot
  }

  private rawSlots (): (RawItem | null)[] {
    const inv = (this.bot as unknown as { inventory?: { slots?: (RawItem | null)[] } }).inventory
    return inv?.slots ?? []
  }

  get items (): readonly ItemLike[] {
    const slots = this.rawSlots()
    const items: ItemLike[] = new Array(36)
    // Baritone's inventory indexing: 0-8 hotbar, 9-35 main inventory (vanilla player inventory layout)
    for (let i = 0; i < 9; i++) {
      items[i] = toItemLike(slots[QUICK_BAR_START + i])
    }
    for (let i = 0; i < 27; i++) {
      items[9 + i] = toItemLike(slots[9 + i])
    }
    return items
  }

  get selected (): number {
    return (this.bot as unknown as { quickBarSlot?: number | null }).quickBarSlot ?? 0
  }

  set selected (slot: number) {
    const setter = (this.bot as unknown as { setQuickBarSlot?: (slot: number) => void }).setQuickBarSlot
    if (typeof setter === 'function') {
      setter.call(this.bot, slot)
    } else {
      ;(this.bot as unknown as { quickBarSlot: number }).quickBarSlot = slot
    }
  }

  get offhand (): readonly ItemLike[] {
    return [toItemLike(this.rawSlots()[OFFHAND_SLOT])]
  }

  getItem (slot: number): ItemLike {
    const items = this.items
    return items[slot] ?? EMPTY_ITEM
  }

  /** Raw mineflayer inventory slot index (armor 5..8, offhand 45, hotbar 36..44). */
  getSlot (slot: number): ItemLike {
    return toItemLike(this.rawSlots()[slot])
  }
}

interface AttributeModifier {
  uuid?: string
  operation: number
  amount: number
}

interface AttributeInstance {
  value: number
  modifiers?: AttributeModifier[]
}

// Vanilla LivingEntity.SPEED_MODIFIER_SPRINTING (legacy UUID still used by prismarine-physics;
// 1.21.4 servers send the ResourceLocation id minecraft:sprinting) / Player default MOVEMENT_SPEED.
const SPRINTING_UUID = '662a6b8d-da3e-4c1c-8813-96ea6097278d'
const SPRINTING_MODIFIER_PATH = 'sprinting'
const SPRINT_SPEED_MODIFIER = 0.3
const DEFAULT_PLAYER_SPEED = 0.1

// Vanilla 1.21.4 attribute defaults queried by the port (Player.createAttributes overrides
// movement_speed to 0.1f; the rest are bwp/LivingEntity defaults, bwq.java).
const ATTRIBUTE_DEFAULTS: Readonly<Record<string, number>> = {
  armor: 0,
  armor_toughness: 0,
  attack_damage: 1.0,
  attack_knockback: 0,
  attack_speed: 4.0,
  block_break_speed: 1.0,
  block_interaction_range: 4.5,
  burning_time: 1.0,
  explosion_knockback_resistance: 0,
  entity_interaction_range: 3.0,
  fall_damage_multiplier: 1.0,
  flying_speed: 0.4,
  follow_range: 32.0,
  gravity: 0.08,
  jump_strength: 0.42,
  knockback_resistance: 0,
  luck: 0,
  max_absorption: 0,
  max_health: 20.0,
  mining_efficiency: 0,
  movement_efficiency: 0,
  movement_speed: DEFAULT_PLAYER_SPEED,
  oxygen_bonus: 0,
  safe_fall_distance: 3.0,
  scale: 1.0,
  sneaking_speed: 0.3,
  spawn_reinforcements: 0,
  step_height: 0.6,
  submerged_mining_speed: 0.2,
  sweeping_damage_ratio: 0,
  tempt_range: 10.0,
  water_movement_efficiency: 0
}

// Vanilla MobEffect attribute templates (btt.java, applied locally on the client when the effect
// is active; server-synced copies of the same modifier are filtered to avoid double counting).
interface EffectAttributeModifier {
  effect: string
  attribute: string
  modifierPath: string
  operation: number
  amountPerLevel: number
}

const EFFECT_ATTRIBUTE_MODIFIERS: readonly EffectAttributeModifier[] = [
  { effect: 'Speed', attribute: 'movement_speed', modifierPath: 'effect.speed', operation: 2, amountPerLevel: 0.2 },
  { effect: 'Slowness', attribute: 'movement_speed', modifierPath: 'effect.slowness', operation: 2, amountPerLevel: -0.15 },
  { effect: 'Haste', attribute: 'attack_speed', modifierPath: 'effect.haste', operation: 2, amountPerLevel: 0.1 },
  { effect: 'MiningFatigue', attribute: 'attack_speed', modifierPath: 'effect.mining_fatigue', operation: 2, amountPerLevel: -0.1 },
  { effect: 'Strength', attribute: 'attack_damage', modifierPath: 'effect.strength', operation: 0, amountPerLevel: 3.0 },
  { effect: 'JumpBoost', attribute: 'safe_fall_distance', modifierPath: 'effect.jump_boost', operation: 0, amountPerLevel: 1.0 },
  { effect: 'Weakness', attribute: 'attack_damage', modifierPath: 'effect.weakness', operation: 0, amountPerLevel: -4.0 },
  { effect: 'HealthBoost', attribute: 'max_health', modifierPath: 'effect.health_boost', operation: 0, amountPerLevel: 4.0 },
  { effect: 'Absorption', attribute: 'max_absorption', modifierPath: 'effect.absorption', operation: 0, amountPerLevel: 4.0 },
  { effect: 'Luck', attribute: 'luck', modifierPath: 'effect.luck', operation: 0, amountPerLevel: 1.0 },
  { effect: 'Unluck', attribute: 'luck', modifierPath: 'effect.unluck', operation: 0, amountPerLevel: -1.0 }
]

function attributeLeafName (key: string): string {
  const normalized = key.toLowerCase()
  const separator = Math.max(normalized.lastIndexOf(':'), normalized.lastIndexOf('.'))
  return separator === -1 ? normalized : normalized.slice(separator + 1)
}

/**
 * Modifier identity path: 1.21.4 attribute modifier ids are ResourceLocations
 * (minecraft:sprinting, minecraft:effect.speed), while older code/tests may use unnamespaced
 * names or the legacy sprinting UUID. Return the path with namespace stripped for matching.
 */
function attributeModifierPath (id: string | undefined): string {
  if (typeof id !== 'string') return ''
  const normalized = id.trim().toLowerCase()
  if (normalized === SPRINTING_UUID) return SPRINTING_MODIFIER_PATH
  const separator = normalized.indexOf(':')
  return separator === -1 ? normalized : normalized.slice(separator + 1)
}

function attributeDefault (attribute: string): number {
  return ATTRIBUTE_DEFAULTS[attributeLeafName(attribute)] ?? 0
}

/**
 * Baritone uses resource names (minecraft:movement_speed), while mineflayer's
 * entity_update_attributes handler stores the protocol mapper names (generic.movement_speed).
 * Match the exact key first, then the attribute leaf name so both sources resolve.
 */
function lookupAttribute (
  attrs: Record<string, AttributeInstance>,
  attribute: string
): AttributeInstance | undefined {
  if (Object.prototype.hasOwnProperty.call(attrs, attribute)) return attrs[attribute]
  const leaf = attributeLeafName(attribute)
  for (const [key, value] of Object.entries(attrs)) {
    if (attributeLeafName(key) === leaf) return value
  }
  return undefined
}

function locallyAppliedEffect (leaf: string, modifier: AttributeModifier): EffectAttributeModifier | undefined {
  const path = attributeModifierPath(modifier.uuid)
  return EFFECT_ATTRIBUTE_MODIFIERS.find(entry =>
    entry.attribute === leaf && entry.modifierPath === path
  )
}

function attributeValue (attr: AttributeInstance): number {
  let x = attr.value
  const modifiers = attr.modifiers ?? []
  for (const mod of modifiers) {
    if (mod.operation === 0) x += mod.amount
  }
  let y = x
  for (const mod of modifiers) {
    if (mod.operation === 1) y += x * mod.amount
  }
  for (const mod of modifiers) {
    if (mod.operation === 2) y += y * mod.amount
  }
  return y
}

export class MineflayerPlayer implements PlayerLike {
  private readonly bot: Bot
  private readonly inventory: MineflayerInventory

  constructor (bot: Bot) {
    this.bot = bot
    this.inventory = new MineflayerInventory(bot)
  }

  getId (): number {
    const id = (this.bot.entity as unknown as { id?: unknown }).id
    return typeof id === 'number' ? id : -1
  }

  private entity (): Record<string, any> {
    return this.bot.entity as unknown as Record<string, any>
  }

  position (): Vec3 {
    return this.bot.entity.position
  }

  getX (): number { return this.bot.entity.position.x }

  getY (): number { return this.bot.entity.position.y }

  getZ (): number { return this.bot.entity.position.z }

  getDeltaMovement (): Vec3 {
    return this.bot.entity.velocity
  }

  onGround (): boolean {
    return this.bot.entity.onGround
  }

  isInWater (): boolean {
    return Boolean(this.entity().isInWater)
  }

  isInLava (): boolean {
    return Boolean(this.entity().isInLava)
  }

  isSwimming (): boolean {
    // Maintained by the physics extension layer (prismarine-physics has no swim state).
    return this.entity().isSwimming === true
  }

  isUnderWater (): boolean {
    return Boolean(this.entity().isUnderWater)
  }

  isFallFlying (): boolean {
    return this.entity().elytraFlying === true
  }

  isCrouching (): boolean {
    if (this.entity().crouching === true) return true
    const getState = (this.bot as unknown as { getControlState?: (c: string) => boolean }).getControlState
    return typeof getState === 'function' ? getState.call(this.bot, 'sneak') : false
  }

  isSprinting (): boolean {
    return this.entity().isSprinting === true
  }

  setSprinting (sprinting: boolean): void {
    this.entity().isSprinting = sprinting
  }

  getYRot (): number {
    // mineflayer stores yaw in its own radians convention; toNotchianYaw(yaw) = 180 - deg(yaw)
    return 180 - this.bot.entity.yaw * TO_DEG
  }

  getYHeadRot (): number {
    // Mineflayer tracks a single yaw for the local player; the server uses it as head yaw.
    return this.getYRot()
  }

  getXRot (): number {
    // mineflayer pitch is positive up; Minecraft XRot is positive down
    return -this.bot.entity.pitch * TO_DEG
  }

  setYRot (yRot: number): void {
    this.bot.entity.yaw = Math.PI - yRot * TO_RAD
  }

  setXRot (xRot: number): void {
    this.bot.entity.pitch = -xRot * TO_RAD
  }

  get yRotO (): number {
    return this.getYRot()
  }

  get xRotO (): number {
    return this.getXRot()
  }

  getEyeHeight (pose?: string): number {
    if (pose === 'crouching') return 1.27
    if (pose === 'swimming') return 0.4
    // The physics extension maintains bot.entity.eyeHeight from the current pose; use it when
    // present, otherwise fall back to the vanilla pose values.
    const entityEyeHeight = this.entity().eyeHeight
    if (typeof entityEyeHeight === 'number') return entityEyeHeight
    if (this.isSwimming()) return 0.4
    if (this.isCrouching()) return 1.27
    return 1.62
  }

  getEyePosition (_partialTicks?: number): Vec3 {
    const p = this.bot.entity.position
    return new Vec3(p.x, p.y + this.getEyeHeight(), p.z)
  }

  getFoodData (): FoodDataLike {
    const food = (this.bot as unknown as { food?: number }).food ?? 20
    return { getFoodLevel: () => food }
  }

  getAirSupply (): number {
    const oxygen = (this.bot as unknown as { oxygenLevel?: number }).oxygenLevel
    return oxygen === undefined ? MAX_AIR_SUPPLY : Math.round(oxygen * AIR_SUPPLY_SCALE)
  }

  getMaxAirSupply (): number {
    return MAX_AIR_SUPPLY
  }

  getAbilities (): AbilitiesLike {
    return { flying: this.entity().flying === true }
  }

  getInventory (): InventoryLike {
    return this.inventory
  }

  private blockStateAt (x: number, y: number, z: number): BlockState | null {
    const blockAt = (this.bot as unknown as { blockAt?: (pos: Vec3, extraInfos?: boolean) => { stateId: number } | null }).blockAt
    if (typeof blockAt !== 'function') return null
    const block = blockAt.call(this.bot, new Vec3(x, y, z), false)
    return block == null ? null : BlockState.fromStateId(block.stateId)
  }

  onClimbable (): boolean {
    const p = this.bot.entity.position
    const state = this.blockStateAt(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))
    return state !== null && isClimbableState(state)
  }

  isInWall (): boolean {
    const box = this.getBoundingBox()
    const minX = Math.floor(box.minX)
    const maxX = Math.ceil(box.maxX)
    const minY = Math.floor(box.minY)
    const maxY = Math.ceil(box.maxY)
    const minZ = Math.floor(box.minZ)
    const maxZ = Math.ceil(box.maxZ)
    for (let y = minY; y < maxY; y++) {
      for (let z = minZ; z < maxZ; z++) {
        for (let x = minX; x < maxX; x++) {
          const state = this.blockStateAt(x, y, z)
          if (state === null) continue
          for (const shape of state.getShapes()) {
            const shapeBox = new AABB(x + shape[0]!, y + shape[1]!, z + shape[2]!, x + shape[3]!, y + shape[4]!, z + shape[5]!)
            if (box.intersects(shapeBox)) return true
          }
        }
      }
    }
    return false
  }

  getBoundingBox (): AABB {
    const pos = this.bot.entity.position
    const halfWidth = (this.entity().width ?? 0.6) / 2
    const height = this.entity().height ?? 1.8
    return new AABB(pos.x - halfWidth, pos.y, pos.z - halfWidth, pos.x + halfWidth, pos.y + height, pos.z + halfWidth)
  }

  getFluidHeight (fluid: string): number {
    if (fluid !== 'water' && fluid !== 'lava') return 0
    // The physics extension (installed at plugin load) maintains vanilla-accurate fluid heights.
    const extensionHeights = this.entity().fluidHeight as { water?: number; lava?: number } | undefined
    if (extensionHeights !== undefined) {
      const value = fluid === 'water' ? extensionHeights.water : extensionHeights.lava
      if (typeof value === 'number') return value
    }
    const box = this.getBoundingBox()
    const minX = Math.floor(box.minX)
    const maxX = Math.ceil(box.maxX)
    const minY = Math.floor(box.minY)
    const maxY = Math.ceil(box.maxY)
    const minZ = Math.floor(box.minZ)
    const maxZ = Math.ceil(box.maxZ)
    let result = 0
    for (let y = minY; y < maxY; y++) {
      for (let z = minZ; z < maxZ; z++) {
        for (let x = minX; x < maxX; x++) {
          const state = this.blockStateAt(x, y, z)
          if (state === null) continue
          const fluidState = state.getFluidState()
          const matches = fluid === 'water' ? fluidState.isWater() : fluidState.isLava()
          if (!matches) continue
          const above = this.blockStateAt(x, y + 1, z)
          const sameAbove = above !== null && (fluid === 'water' ? above.getFluidState().isWater() : above.getFluidState().isLava())
          const height = fluidBlockHeight(state, sameAbove)
          const top = y + height
          if (top >= box.minY) {
            result = Math.max(top - box.minY, result)
          }
        }
      }
    }
    return result
  }

  get horizontalCollision (): boolean {
    return this.entity().isCollidedHorizontally === true
  }

  get verticalCollision (): boolean {
    return this.entity().isCollidedVertically === true
  }

  blockPosition (): BlockPos {
    return BlockPos.fromVec3(this.bot.entity.position)
  }

  getBlockX (): number { return Math.floor(this.bot.entity.position.x) }

  getBlockY (): number { return Math.floor(this.bot.entity.position.y) }

  getBlockZ (): number { return Math.floor(this.bot.entity.position.z) }

  private effectEntry (name: string): any {
    const registry = (this.bot as unknown as { registry?: { effectsByName?: Record<string, { id: number }> } }).registry
    const entry = registry?.effectsByName?.[name]
    if (entry === undefined) return undefined
    const effects = (this.bot.entity as unknown as { effects?: Record<number, any> }).effects ?? {}
    return effects[entry.id]
  }

  hasEffect (effect: string): boolean {
    return this.effectEntry(effect) !== undefined
  }

  getEffect (effect: string): EffectInstanceLike | null {
    const info = this.effectEntry(effect)
    if (info === undefined) return null
    return { getAmplifier: () => info.amplifier ?? 0 }
  }

  private effectLevel (name: string): number {
    const info = this.effectEntry(name)
    if (info === undefined) return 0
    const amplifier = typeof info.amplifier === 'number' && Number.isFinite(info.amplifier)
      ? info.amplifier
      : 0
    return amplifier + 1
  }

  private resolvedAttributeValue (attribute: string): number {
    const attrs = (this.bot.entity as unknown as { attributes?: Record<string, AttributeInstance> }).attributes ?? {}
    const leaf = attributeLeafName(attribute)
    const attr = lookupAttribute(attrs, attribute)
    const base = attr === undefined || typeof attr.value !== 'number' || !Number.isFinite(attr.value)
      ? attributeDefault(leaf)
      : attr.value
    const modifiers: AttributeModifier[] = []
    for (const modifier of attr?.modifiers ?? []) {
      const path = attributeModifierPath(modifier.uuid)
      if (leaf === 'movement_speed' && path === SPRINTING_MODIFIER_PATH) continue
      const effectEntry = locallyAppliedEffect(leaf, modifier)
      if (effectEntry !== undefined && this.effectLevel(effectEntry.effect) > 0) continue
      modifiers.push(modifier)
    }
    // Vanilla LocalPlayer#setSprinting adds/removes the sprinting modifier locally (1.21.4 id
    // minecraft:sprinting; legacy UUID accepted for older/prismarine sources).
    if (leaf === 'movement_speed' && this.entity().isSprinting === true) {
      modifiers.push({ uuid: SPRINTING_UUID, operation: 2, amount: SPRINT_SPEED_MODIFIER })
    }
    for (const entry of EFFECT_ATTRIBUTE_MODIFIERS) {
      if (entry.attribute !== leaf) continue
      const level = this.effectLevel(entry.effect)
      if (level > 0) {
        modifiers.push({
          uuid: entry.modifierPath,
          operation: entry.operation,
          amount: entry.amountPerLevel * level
        })
      }
    }
    return attributeValue({ value: base, modifiers })
  }

  getAttributeValue (attribute: string): number {
    return this.resolvedAttributeValue(attribute)
  }

  getSpeed (): number {
    return this.resolvedAttributeValue(Attributes.MOVEMENT_SPEED)
  }

  getItemInHand (): ItemLike {
    return this.inventory.getItem(this.inventory.selected)
  }

  getItemBySlot (slot: EquipmentSlot): ItemLike {
    switch (slot) {
      case 'mainhand':
        return this.getItemInHand()
      case 'offhand':
        return this.inventory.getSlot(OFFHAND_SLOT)
      case 'head':
        return this.inventory.getSlot(ARMOR_HEAD_SLOT)
      case 'chest':
        return this.inventory.getSlot(ARMOR_CHEST_SLOT)
      case 'legs':
        return this.inventory.getSlot(ARMOR_LEGS_SLOT)
      case 'feet':
        return this.inventory.getSlot(ARMOR_FEET_SLOT)
    }
  }

  isHandsBusy (): boolean {
    // mineflayer does not track the vanilla "using item" state; Baritone only uses this to
    // suppress a right click while the previous one is still in use.
    return false
  }

  swing (): void {
    const swing = (this.bot as unknown as { swingArm?: (arm?: string) => void }).swingArm
    if (typeof swing === 'function') {
      swing.call(this.bot, 'right')
    }
  }

  isCreative (): boolean {
    const mode = (this.bot as unknown as { game?: { gameMode?: string } }).game?.gameMode
    return mode === 'creative'
  }

  get inventoryMenu (): { containerId: number } {
    return { containerId: 0 }
  }

  get containerMenu (): { containerId: number } {
    const win = (this.bot as unknown as { currentWindow?: { id?: number } }).currentWindow
    return { containerId: win?.id ?? 0 }
  }

  isAlive (): boolean {
    const bot = this.bot as unknown as { isAlive?: boolean; health?: number }
    if (bot.isAlive === false) return false
    return typeof bot.health !== 'number' || bot.health > 0
  }

  isSpectator (): boolean {
    return (this.bot as unknown as { game?: { gameMode?: string } }).game?.gameMode === 'spectator'
  }
}

const CLIMBABLE_NAMES = new Set([
  'ladder',
  'vine',
  'weeping_vines',
  'weeping_vines_plant',
  'twisting_vines',
  'twisting_vines_plant',
  'cave_vines',
  'cave_vines_plant'
])

export function isClimbableState (state: BlockState): boolean {
  return CLIMBABLE_NAMES.has(state.getName())
}

/**
 * Vanilla FlowingFluid.getHeight for one block cell. Follows 1.21.4:
 * - if the same fluid is directly above, the block is full (1.0)
 * - source or falling -> 8/9; waterlogged / non-flowing water blocks -> 8/9
 * - flowing water level 1..7 -> (8 - level) / 9
 */
function fluidBlockHeight (state: BlockState, sameAbove: boolean): number {
  if (sameAbove) return 1
  const name = state.getName()
  if (name === 'water' || name === 'lava') {
    const level = state.getValue('level')
    if (typeof level === 'number') {
      if (level === 0 || level >= 8) return 8 / 9
      return (8 - level) / 9
    }
    return 8 / 9
  }
  // waterlogged blocks and water-fluid plants (seagrass, kelp, bubble column, ...)
  return 8 / 9
}
