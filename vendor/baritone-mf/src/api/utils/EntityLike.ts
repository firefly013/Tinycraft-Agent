// Minimal TS replacement for the subset of Minecraft's Entity used by Baritone.

import type { Vec3 } from 'vec3'
import type { BlockPos } from './BlockPos'
import type { AABB } from './AABB'
import type { ItemLike, PlayerLike } from './PlayerLike'

export interface EntityLike {
  readonly position: Vec3
  getX(): number
  getY(): number
  getZ(): number
  blockPosition(): BlockPos
  getEyePosition(partialTicks?: number): Vec3
  getEyeHeight(pose?: string): number
  getBoundingBox(): AABB
  getName(): string
  /**
   * Optional adapter classification adapting `entity instanceof net.minecraft.world.entity.Mob`
   * (hostile and passive mobs; excludes players, items, projectiles, vehicles and immobile
   * entities). Mineflayer adapters map the minecraft-data entity category/type here; return
   * undefined when the adapter cannot classify the entity so callers can fall back to names.
   */
  isMob?(): boolean | undefined
  /**
   * Optional adapter hook adapting EnderMan#isCreepy() (mineflayer stores the 1.21.4 `creepy`
   * metadata entry at index 17). undefined when the adapter has no metadata for the entity.
   */
  isCreepy?(): boolean | undefined
  /** Registry id of this entity's type (vanilla EntityType key), e.g. "minecraft:zombie". */
  getType?(): string
  /** Adapter category (mineflayer entity.kind, e.g. "Hostile mobs"); optional. */
  getCategory?(): string | undefined
  /** Mirrors `entity instanceof LivingEntity` (players and mobs). */
  isLiving?(): boolean
  isSneaking?(): boolean
  getWidth?(): number
  getHeight?(): number
  /** Entity#isAlive; adapters supply it, minimal test doubles default to alive. */
  isAlive?(): boolean
  onGround?(): boolean
  distanceToSqr?(other: EntityLike | PlayerLike): number
  equals?(other: unknown): boolean
  getId?(): number
  /** ItemEntity#getItem; present on dropped item entities only (null otherwise). */
  getItem?(): ItemLike | null
  isSpectator?(): boolean
  /** Vanilla ArmorStand#isMarker() (DATA_CLIENT_FLAGS bit 0x10): marker armor stands do not block building. */
  isMarker?(): boolean
  /** Vanilla Entity#tickCount when the adapter tracks it. */
  getTickCount?(): number | null
  /**
   * For firework rocket entities: the entity id this rocket is attached to (vanilla
   * FireworkRocketEntity#getBoostedEntity), or null when not attached.
   */
  getAttachedToTargetId?(): number | null
}
