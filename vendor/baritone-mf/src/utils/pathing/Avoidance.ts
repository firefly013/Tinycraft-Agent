// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/pathing/Avoidance.java
//
// Adaptations:
// - Settings resolve as explicit settings argument, then ctx.settings?.(), then
//   context.baritone.settings() (upstream reads the static Baritone.settings()).
// - `entity instanceof Mob` has no JS equivalent. isMobLike(entity) uses the adapter-provided
//   EntityLike.isMob() when it returns a boolean (MineflayerEntity maps minecraft-data's entity
//   category: Hostile/Passive mobs, and falls back to minecraft-data entity types when kind is
//   absent), otherwise falls back to the 1.21.4 entity registry category by entity name. A
//   MineflayerEntity without kind/type returns undefined so the registry fallback still runs; the
//   name fallback cannot distinguish a player whose username collides with a mob name, so adapters
//   should classify complete entities (the mineflayer adapter does through kind/type).
// - EnderMan#isCreepy(): EntityLike.isCreepy() exposes mineflayer's `creepy` metadata entry
//   (metadataKeys[17] for 1.21.4); endermen are filtered out only when the adapter reports false.
//   If the adapter cannot provide metadata (undefined/absent), the enderman stays avoided
//   conservatively (upstream keeps it only when isCreepy() is true).
// - Spider light level (`ctx.player().getLightLevelDependentMagicValue() < 0.5`) and
//   ZombifiedPiglin#getLastHurtByMob() are genuinely unsupported: PlayerLike/WorldLike carry no
//   light API and mineflayer entity metadata does not expose lastHurtByMob. Those mobs stay avoided
//   as if the upstream exclusion condition were false (conservative: over-avoiding a neutral mob
//   only perturbs path costs, while skipping it would fail to avoid a hostile spider in the dark or
//   an angry piglin).
// - `Long2DoubleOpenHashMap#defaultReturnValue(1.0D)` is represented by Map<bigint, number> with
//   explicit `?? 1.0` reads in applySpherical; Favoring.calculate does the same for misses.
// - Mob spawner lookup key: upstream's literal "mob_spawner" is stale for 1.21.4. The 1.21.4 block
//   id is `spawner` (no `mob_spawner` block exists in 1.21.4 minecraft-data), and this port's
//   CachedChunk/ChunkPacker store special blocks by exact Block#name, so the lookup uses `spawner`
//   via cachedWorld.getLocationsOf('spawner', 1, feet.x, feet.z, 2).

import registryLoader from 'prismarine-registry'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import type { BlockPos } from '../../api/utils/BlockPos'
import type { IPlayerContext } from '../../api/utils/IPlayerContext'
import type { EntityLike } from '../../api/utils/EntityLike'
import type { Settings } from '../../api/Settings'

// minecraft-data entity categories whose Java classes extend Mob (cf. Entity/Mob hierarchies in
// 1.21.4: hostile, animal, ambient, passive and water creatures are all Mob; players, items,
// projectiles, vehicles, display/immobile entities are not).
const MOB_CATEGORIES = new Set(['Hostile mobs', 'Passive mobs'])

interface EntityRegistryEntry {
  name: string
  category?: string
}

interface EntityRegistry {
  entitiesByName: Record<string, EntityRegistryEntry>
}

let mobEntityNames: ReadonlySet<string> | null = null

function getMobEntityNames (): ReadonlySet<string> {
  if (mobEntityNames === null) {
    const registry = registryLoader('1.21.4') as unknown as EntityRegistry
    mobEntityNames = new Set(
      Object.values(registry.entitiesByName)
        .filter(entry => entry.category !== undefined && MOB_CATEGORIES.has(entry.category))
        .map(entry => entry.name)
    )
  }
  return mobEntityNames
}

function normalizeEntityName (name: string): string {
  return name.startsWith('minecraft:') ? name.slice('minecraft:'.length) : name
}

/**
 * Adapts `entity instanceof Mob`: Minecraft's Mob hierarchy covers hostile and passive mobs;
 * players, items, projectiles, vehicles and immobile entities are not Mob.
 */
export function isMobLike (entity: EntityLike): boolean {
  const adapterClassification = entity.isMob?.()
  if (adapterClassification !== undefined) {
    return adapterClassification
  }
  return getMobEntityNames().has(normalizeEntityName(entity.getName()))
}

/** Minimal settings-provider shape accepted by Avoidance.create (CalculationContext satisfies it). */
export interface AvoidanceContext {
  baritone?: { settings?(): Settings }
}

const ENDERMAN_NAMES: ReadonlySet<string> = new Set(['enderman'])

export class Avoidance {
  private readonly centerX: number
  private readonly centerY: number
  private readonly centerZ: number
  private readonly coefficientValue: number
  private readonly radius: number
  private readonly radiusSq: number

  constructor(center: BlockPos, coefficient: number, radius: number)
  constructor(centerX: number, centerY: number, centerZ: number, coefficient: number, radius: number)
  constructor(
    centerXOrCenter: number | BlockPos,
    centerYOrCoefficient: number,
    centerZOrRadius: number,
    coefficient?: number,
    radius?: number
  ) {
    if (typeof centerXOrCenter === 'number') {
      this.centerX = centerXOrCenter
      this.centerY = centerYOrCoefficient
      this.centerZ = centerZOrRadius
      this.coefficientValue = coefficient!
      this.radius = radius!
    } else {
      this.centerX = centerXOrCenter.getX()
      this.centerY = centerXOrCenter.getY()
      this.centerZ = centerXOrCenter.getZ()
      this.coefficientValue = centerYOrCoefficient
      this.radius = centerZOrRadius
    }
    this.radiusSq = this.radius * this.radius
  }

  coefficient (x: number, y: number, z: number): number {
    const xDiff = x - this.centerX
    const yDiff = y - this.centerY
    const zDiff = z - this.centerZ
    return xDiff * xDiff + yDiff * yDiff + zDiff * zDiff <= this.radiusSq ? this.coefficientValue : 1.0
  }

  static create (ctx: IPlayerContext, settingsOverride?: Settings, context?: AvoidanceContext): Avoidance[] {
    const settings = settingsOverride ?? ctx.settings?.() ?? context?.baritone?.settings?.()
    if (settings === undefined) {
      throw new Error('Avoidance.create requires settings: implement IPlayerContext.settings(), provide context.baritone.settings(), or pass settings explicitly')
    }
    if (!settings.avoidance.value) {
      return []
    }
    const res: Avoidance[] = []
    const mobSpawnerCoeff = settings.mobSpawnerAvoidanceCoefficient.value
    const mobCoeff = settings.mobAvoidanceCoefficient.value
    if (mobSpawnerCoeff !== 1.0) {
      const feet = ctx.playerFeet()
      ctx.worldData().getCachedWorld()
        .getLocationsOf('spawner', 1, feet.x, feet.z, 2)
        .forEach(mobspawner => res.push(new Avoidance(mobspawner, mobSpawnerCoeff, settings.mobSpawnerAvoidanceRadius.value)))
    }
    if (mobCoeff !== 1.0) {
      for (const entity of ctx.entitiesStream()) {
        if (!isMobLike(entity)) {
          continue
        }
        if (ENDERMAN_NAMES.has(normalizeEntityName(entity.getName()))) {
          // Upstream: !(entity instanceof EnderMan) || ((EnderMan) entity).isCreepy().
          // Only skip when the adapter positively reports isCreepy() == false; unknown state stays
          // conservatively avoided.
          if (entity.isCreepy?.() === false) {
            continue
          }
        }
        // Upstream additionally excludes spiders when the player's light level >= 0.5 and zombified
        // piglins unless lastHurtByMob != null; neither state is available in this port, so those
        // mobs stay avoided (see header).
        res.push(new Avoidance(entity.blockPosition(), mobCoeff, settings.mobAvoidanceRadius.value))
      }
    }
    return res
  }

  applySpherical (map: Map<bigint, number>): void {
    for (let x = -this.radius; x <= this.radius; x++) {
      for (let y = -this.radius; y <= this.radius; y++) {
        for (let z = -this.radius; z <= this.radius; z++) {
          if (x * x + y * y + z * z <= this.radiusSq) {
            const hash = BetterBlockPos.longHash(this.centerX + x, this.centerY + y, this.centerZ + z)
            map.set(hash, (map.get(hash) ?? 1.0) * this.coefficientValue)
          }
        }
      }
    }
  }
}
