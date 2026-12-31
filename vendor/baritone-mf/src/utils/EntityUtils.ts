// Shared helpers for calling the EntityLike/PlayerLike entity surface, with fallbacks for
// minimal test doubles that omit optional entity methods.

import type { EntityLike } from '../api/utils/EntityLike'
import type { ItemLike, PlayerLike } from '../api/utils/PlayerLike'

export function entityIsAlive (entity: EntityLike | PlayerLike): boolean {
  return typeof entity.isAlive === 'function' ? entity.isAlive() : true
}

export function entityIsSpectator (entity: EntityLike | PlayerLike): boolean {
  return typeof entity.isSpectator === 'function' ? entity.isSpectator() : false
}

export function entityDistanceToSqr (entity: EntityLike, other: EntityLike | PlayerLike): number {
  if (typeof entity.distanceToSqr === 'function') {
    return entity.distanceToSqr(other)
  }
  const dx = entity.getX() - other.getX()
  const dy = entity.getY() - other.getY()
  const dz = entity.getZ() - other.getZ()
  return dx * dx + dy * dy + dz * dz
}

export function entityEquals (entity: EntityLike, other: unknown): boolean {
  if (entity === other) {
    return true
  }
  if (typeof entity.equals === 'function') {
    return entity.equals(other)
  }
  const id = typeof entity.getId === 'function' ? entity.getId() : undefined
  const otherId = typeof (other as { getId?: () => number } | null | undefined)?.getId === 'function'
    ? (other as { getId(): number }).getId()
    : undefined
  return id !== undefined && otherId !== undefined && id === otherId
}

export function entityOnGround (entity: EntityLike): boolean {
  if (typeof entity.onGround === 'function') {
    return entity.onGround()
  }
  return (entity as unknown as { onGround?: unknown }).onGround === true
}

/**
 * Vanilla Entity#blocksBuilding: true for living entities; ArmorStand sets blocksBuilding =
 * !isMarker(). Adapters that cannot classify an entity fall back to true (conservative).
 */
export function entityBlocksBuilding (entity: EntityLike | PlayerLike): boolean {
  const isLiving = (entity as { isLiving?: () => boolean }).isLiving
  if (typeof isLiving === 'function' && isLiving.call(entity) === false) {
    return false
  }
  const getType = (entity as { getType?: () => string }).getType
  if (typeof getType === 'function' && getType.call(entity) === 'minecraft:armor_stand') {
    // Vanilla ArmorStand sets blocksBuilding = !isMarker(): marker stands do not obstruct,
    // regular armor stands do. Unknown marker state defaults to non-marker.
    const isMarker = (entity as { isMarker?: () => boolean }).isMarker
    return !(typeof isMarker === 'function' && isMarker.call(entity) === true)
  }
  return true
}

export function entityItem (entity: EntityLike): ItemLike | null {
  return typeof entity.getItem === 'function' ? entity.getItem() : null
}
