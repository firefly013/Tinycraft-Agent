// Minimal TS replacement for the subset of Minecraft's LocalPlayer used by Baritone.

import type { Vec3 } from 'vec3'
import type { BlockPos } from './BlockPos'
import type { AABB } from './AABB'

export interface ItemLike {
  readonly type: number
  readonly name: string
  readonly count: number
  readonly nbt?: unknown
  readonly enchantments?: readonly { name: string; level: number }[]
  isEmpty(): boolean
  /** Damage taken (vanilla ItemStack#getDamageValue); 0 when the item has no durability. */
  getDamageValue?(): number
  /** Max durability (vanilla ItemStack#getMaxDamage); 0 when the item has no durability. */
  getMaxDamage?(): number
  /**
   * Vanilla ItemStack#get(DataComponents): component data by name (e.g. 'fireworks').
   * Adapters over 1.21.4 component-based item stacks expose the parsed component data;
   * items that do not have the component return undefined.
   */
  getComponent?(name: string): unknown
}

export interface InventoryLike {
  readonly items: readonly ItemLike[]
  selected: number
  readonly offhand: readonly ItemLike[]
  getItem(slot: number): ItemLike
}

export type EquipmentSlot = 'mainhand' | 'offhand' | 'feet' | 'legs' | 'chest' | 'head'

export interface FoodDataLike {
  getFoodLevel(): number
}

export interface AbilitiesLike {
  flying: boolean
  mayfly?: boolean
  instabuild?: boolean
}

export interface EffectInstanceLike {
  getAmplifier(): number
}

/**
 * Effect identifiers are the mineflayer/minecraft-data effect names
 * (e.g. 'haste', 'mining_fatigue', 'jump_boost', 'slow_falling', 'levitation',
 * 'dolphins_grace', 'conduit_power'), matching the MobEffects constants used
 * upstream.
 */
export interface PlayerLike {
  /** Vanilla Entity#getId; used to match attached firework rockets. */
  getId?(): number
  position(): Vec3
  getX(): number
  getY(): number
  getZ(): number
  getDeltaMovement(): Vec3
  onGround(): boolean
  isInWater(): boolean
  isInLava(): boolean
  isSwimming(): boolean
  isUnderWater(): boolean
  isFallFlying(): boolean
  isCrouching(): boolean
  isSprinting(): boolean
  setSprinting(sprinting: boolean): void
  getYRot(): number
  getXRot(): number
  /** Vanilla LivingEntity#getYHeadRot; adapters without separate head yaw fall back to getYRot. */
  getYHeadRot?(): number
  setYRot(yRot: number): void
  setXRot(xRot: number): void
  yRotO: number
  xRotO: number
  getEyeHeight(pose?: string): number
  getEyePosition(partialTicks?: number): Vec3
  getFoodData(): FoodDataLike
  getAirSupply(): number
  getMaxAirSupply(): number
  getAbilities(): AbilitiesLike
  getInventory(): InventoryLike
  onClimbable(): boolean
  isInWall(): boolean
  getBoundingBox(): AABB
  getFluidHeight(fluid: string): number
  horizontalCollision: boolean
  /** Vanilla LivingEntity#verticalCollision (optional for fakes). */
  verticalCollision?: boolean
  blockPosition(): BlockPos
  getBlockX(): number
  getBlockY(): number
  getBlockZ(): number
  hasEffect(effect: string): boolean
  getEffect(effect: string): EffectInstanceLike | null
  getAttributeValue(attribute: string): number
  /** Vanilla LocalPlayer#getSpeed: MOVEMENT_SPEED attribute value, including the sprinting boost. */
  getSpeed(): number
  getItemInHand(): ItemLike
  /** Upstream LocalPlayer#getItemBySlot(EquipmentSlot); adapters supply armor/offhand equipment. */
  getItemBySlot?(slot: EquipmentSlot): ItemLike | null
  isHandsBusy(): boolean
  swing(): void
  isCreative(): boolean
  inventoryMenu: { containerId: number }
  containerMenu: { containerId: number }
  /** Entity#getId, used to compare the player entity against world entities. */
  getId?(): number
  isAlive?(): boolean
  isSpectator?(): boolean
}
