// Builds the main-thread CalculationContextSnapshot sent to the path worker.
// Captures only structured-clone-safe values: settings, the cost-relevant player state
// (inventory, equipment, food, potion effects, creative flag), world bounds and border.

import { MobEffects } from '../api/utils/MobEffects'
import type { Settings } from '../api/Settings'
import { snapshotSettings } from './settingsSnapshot'
import type { IBaritone } from '../api/IBaritone'
import type { CalculationContext } from '../pathing/movement/CalculationContext'
import type { EquipmentSlot, ItemLike } from '../api/utils/PlayerLike'
import type { IWorldData } from '../api/cache/IWorldData'
import type { DimensionInfo } from '../cache/DimensionInfo'
import type {
  AvoidanceEntitySnapshot,
  AvoidanceSnapshot,
  BlockCoord,
  CalculationContextSnapshot,
  ItemLikeSnapshot,
  WorkerPlayerSnapshot,
  WorldBorderSnapshot
} from './protocol'

const EQUIPMENT_SLOTS: readonly EquipmentSlot[] = ['head', 'chest', 'legs', 'feet', 'mainhand', 'offhand']

// MobEffects values are the mineflayer effect names; capture each distinct one.
const EFFECT_NAMES: readonly string[] = [...new Set(Object.values(MobEffects))]

function toItemSnapshot (item: ItemLike): ItemLikeSnapshot {
  const snapshot: ItemLikeSnapshot = {
    type: item.type,
    name: item.name,
    count: item.count
  }
  if (item.enchantments !== undefined && item.enchantments.length > 0) {
    snapshot.enchantments = item.enchantments.map(e => ({ name: e.name, level: e.level }))
  }
  const damage = item.getDamageValue?.()
  if (damage !== undefined) {
    snapshot.damage = damage
  }
  const maxDamage = item.getMaxDamage?.()
  if (maxDamage !== undefined) {
    snapshot.maxDamage = maxDamage
  }
  return snapshot
}

export function buildCalculationContextSnapshot (
  baritone: IBaritone,
  worldBorder: WorldBorderSnapshot,
  customContext?: CalculationContext
): CalculationContextSnapshot {
  const settings = baritone.settings()
  const ctx = baritone.getPlayerContext()
  const player = ctx.player()
  const world = ctx.world()
  const worldData = ctx.worldData() as IWorldData & { dimension?: DimensionInfo }
  const dimension = worldData.dimension
  if (dimension === undefined) {
    throw new Error('buildCalculationContextSnapshot requires worldData.dimension (the active WorldData dimension)')
  }

  const inventory = player.getInventory()
  const equipment: Partial<Record<EquipmentSlot, ItemLikeSnapshot>> = {}
  const getItemBySlot = player.getItemBySlot
  if (typeof getItemBySlot === 'function') {
    for (const slot of EQUIPMENT_SLOTS) {
      const item = getItemBySlot.call(player, slot)
      if (item !== null && !item.isEmpty()) {
        equipment[slot] = toItemSnapshot(item)
      }
    }
  } else {
    // Adapters without getItemBySlot still expose the hands through the base PlayerLike API.
    const mainhand = player.getItemInHand()
    if (!mainhand.isEmpty()) {
      equipment.mainhand = toItemSnapshot(mainhand)
    }
    const offhand = inventory.offhand[0]
    if (offhand !== undefined && !offhand.isEmpty()) {
      equipment.offhand = toItemSnapshot(offhand)
    }
  }

  const effects: WorkerPlayerSnapshot['effects'] = []
  for (const name of EFFECT_NAMES) {
    if (!player.hasEffect(name)) {
      continue
    }
    const effect = player.getEffect(name)
    effects.push({ name, amplifier: effect?.getAmplifier() ?? 0 })
  }

  const position = player.position()
  const playerSnapshot: WorkerPlayerSnapshot = {
    effects,
    position: [position.x, position.y, position.z],
    attributes: {},
    inventory: {
      items: inventory.items.map(toItemSnapshot),
      selected: inventory.selected,
      offhand: inventory.offhand.map(toItemSnapshot)
    },
    creative: player.isCreative(),
    foodLevel: player.getFoodData().getFoodLevel(),
    equipment
  }

  const snapshot: CalculationContextSnapshot = {
    settings: snapshotSettings(settings),
    player: playerSnapshot,
    worldBorder,
    minY: world.getMinY(),
    maxY: world.getMaxY(),
    dimensionName: dimension.name
  }
  if (customContext !== undefined) {
    snapshot.allowFallIntoLava = customContext.allowFallIntoLava
    snapshot.minFallHeight = customContext.minFallHeight
    snapshot.maxFallHeightNoWater = customContext.maxFallHeightNoWater
    snapshot.jumpPenalty = customContext.jumpPenalty
    snapshot.backtrackCostFavoringCoefficient = customContext.backtrackCostFavoringCoefficient
    const builderSource = customContext as CalculationContext & {
      snapshotBuilder?: () => CalculationContextSnapshot['builder']
    }
    if (typeof builderSource.snapshotBuilder === 'function') {
      snapshot.builder = builderSource.snapshotBuilder()
    }
    if ((customContext as unknown as { forbidBlockChanges?: boolean }).forbidBlockChanges === true) {
      snapshot.forbidBlockChanges = true
    }
  }
  return snapshot
}

/**
 * Main-thread Avoidance inputs (upstream Favoring's Avoidance.create runs before submitting the
 * search). Only queried when the corresponding coefficient is not 1.0, mirroring Avoidance.create.
 */
export function buildAvoidanceSnapshot (baritone: IBaritone, settingsOverride?: Settings): AvoidanceSnapshot {
  const settings = settingsOverride ?? baritone.settings()
  if (!settings.avoidance.value) {
    return { spawners: [], entities: [] }
  }
  const ctx = baritone.getPlayerContext()
  const spawners: BlockCoord[] = []
  if (settings.mobSpawnerAvoidanceCoefficient.value !== 1.0) {
    const feet = ctx.playerFeet()
    const locations = ctx.worldData().getCachedWorld().getLocationsOf('spawner', 1, feet.x, feet.z, 2)
    for (const pos of locations) {
      spawners.push([pos.x, pos.y, pos.z])
    }
  }
  const entities: AvoidanceEntitySnapshot[] = []
  if (settings.mobAvoidanceCoefficient.value !== 1.0) {
    for (const entity of ctx.entitiesStream()) {
      const pos = entity.blockPosition()
      const mob = entity.isMob?.()
      const creepy = entity.isCreepy?.()
      entities.push({
        name: entity.getName(),
        type: entity.getType?.() ?? null,
        category: entity.getCategory?.() ?? null,
        mob: mob === undefined ? null : mob,
        living: entity.isLiving?.() ?? null,
        alive: entity.isAlive?.() ?? true,
        creepy: creepy === undefined ? null : creepy,
        x: pos.x,
        y: pos.y,
        z: pos.z
      })
    }
  }
  return { spawners, entities }
}
