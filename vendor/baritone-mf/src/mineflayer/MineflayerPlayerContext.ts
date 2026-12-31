// Adapter: IPlayerContext implementation over a mineflayer bot.

import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import { BetterBlockPos } from '../api/utils/BetterBlockPos'
import { BlockPos } from '../api/utils/BlockPos'
import { BlockState } from '../utils/BlockState'
import { Rotation } from '../api/utils/Rotation'
import { AABB } from '../api/utils/AABB'
import { RayTraceUtils } from '../utils/RayTraceUtils'
import { IPlayerContext } from '../api/utils/IPlayerContext'
import { MineflayerPlayer, toItemLike } from './player'
import { MineflayerPlayerController } from './MineflayerPlayerController'
import { MineflayerWorldView } from './MineflayerWorldView'
import type { IBaritone } from '../api/IBaritone'
import type { IPlayerController } from '../api/utils/IPlayerController'
import type { ItemLike, PlayerLike } from '../api/utils/PlayerLike'
import type { WorldLike } from '../api/utils/WorldLike'
import type { EntityLike } from '../api/utils/EntityLike'
import type { HitResult } from '../api/utils/HitResult'
import type { IWorldData } from '../api/cache/IWorldData'
import type { Settings } from '../api/Settings'
import type { WorldBorderLike } from '../api/utils/WorldBorderLike'
import type { IAimProcessor } from '../api/behavior/look/IAimProcessor'

const ENTITY_DEFAULT_WIDTH = 0.6
const ENTITY_DEFAULT_HEIGHT = 1.8
const ENTITY_DEFAULT_EYE_HEIGHT = 1.62
// Vertical tolerance for matching an entity's feet to a collision-shape top. Vanilla sends
// tracked entity positions as doubles (ClientboundEntityPositionSyncPacket), so this only
// absorbs floating-point drift.
const GROUND_SUPPORT_EPSILON = 1e-3
const VELOCITY_EPSILON = 1e-7
// Collision shapes can extend up to 1.5 blocks above their cell (fences/walls), so a supporting
// top may belong to the cell below the one directly under the entity's feet.
const MAX_COLLISION_HEIGHT_CELLS = 1

interface BlockStateSource {
  getBlockState(pos: { x: number, y: number, z: number }): BlockState
}

// minecraft-data 1.21.4 entity.type values found in the Mob categories (Hostile/Passive mobs).
const MOB_ENTITY_TYPES = new Set(['mob', 'hostile', 'animal', 'passive', 'ambient', 'water_creature'])
// minecraft-data 1.21.4 enderman metadataKeys: index 17 is 'creepy'.
const ENDERMAN_CREEPY_METADATA_INDEX = 17
// minecraft-data entity categories that are LivingEntity instances in vanilla.
const LIVING_ENTITY_TYPES = new Set([
  'player',
  'mob',
  'hostile',
  'passive',
  'animal',
  'ambient',
  'water_creature',
  'living'
])

class MineflayerEntity implements EntityLike {
  private readonly entity: Record<string, any>
  private readonly metadataKeys: readonly string[] | undefined
  private readonly world: BlockStateSource | null
  private readonly localPlayer: boolean

  constructor (
    entity: Record<string, any>,
    metadataKeys?: readonly string[],
    world: BlockStateSource | null = null,
    localPlayer: boolean = false
  ) {
    this.entity = entity
    this.metadataKeys = metadataKeys
    this.world = world
    this.localPlayer = localPlayer
  }

  getId (): number {
    return typeof this.entity.id === 'number' ? this.entity.id : -1
  }

  getTickCount (): number | null {
    return typeof this.entity.tickCount === 'number' ? this.entity.tickCount : null
  }

  getAttachedToTargetId (): number | null {
    const keys = this.metadataKeys
    if (keys === undefined) {
      return null
    }
    const index = keys.indexOf('attached_to_target')
    if (index < 0) {
      return null
    }
    const metadata = this.entity.metadata
    if (metadata === null || metadata === undefined) {
      return null
    }
    const raw = Array.isArray(metadata) ? metadata[index] : metadata[index]
    if (typeof raw !== 'number' || raw === 0) {
      return null
    }
    return raw - 1
  }

  isMarker (): boolean {
    const keys = this.metadataKeys
    if (keys === undefined) {
      return false
    }
    const index = keys.indexOf('client_flags')
    if (index < 0) {
      return false
    }
    const metadata = this.entity.metadata
    if (metadata === null || metadata === undefined) {
      return false
    }
    const raw: unknown = Array.isArray(metadata) ? metadata[index] : metadata[index]
    // ArmorStand DATA_CLIENT_FLAGS bit 0x10 is the marker flag.
    return typeof raw === 'number' && (raw & 0x10) !== 0
  }

  get position (): Vec3 {
    return this.entity.position ?? new Vec3(0, 0, 0)
  }

  getX (): number { return this.position.x }

  getY (): number { return this.position.y }

  getZ (): number { return this.position.z }

  blockPosition (): BlockPos {
    return BlockPos.fromVec3(this.position)
  }

  getEyePosition (_partialTicks?: number): Vec3 {
    return this.position.offset(0, this.getEyeHeight(), 0)
  }

  getEyeHeight (pose?: string): number {
    if (pose === 'crouching') return 1.27
    if (pose === 'swimming') return 0.4
    return this.entity.eyeHeight ?? ENTITY_DEFAULT_EYE_HEIGHT
  }

  getBoundingBox (): AABB {
    const width = this.entity.width ?? ENTITY_DEFAULT_WIDTH
    const height = this.entity.height ?? ENTITY_DEFAULT_HEIGHT
    const p = this.position
    return new AABB(p.x - width / 2, p.y, p.z - width / 2, p.x + width / 2, p.y + height, p.z + width / 2)
  }

  getName (): string {
    return this.entity.username ?? this.entity.name ?? ''
  }

  isMob (): boolean | undefined {
    // mineflayer sets entity.kind from minecraft-data's entity category; Hostile/Passive mobs
    // are the categories whose Java classes extend Mob (players/items/projectiles/vehicles/immobile
    // entities do not). Without kind, use minecraft-data's entity.type values: mob categories use
    // mob/hostile/animal/passive/ambient/water_creature; player/projectile/living/orb/global and
    // other are not Mob. Without either field, return undefined so Avoidance's name-registry
    // fallback can classify the entity.
    const kind = this.entity.kind
    if (typeof kind === 'string') {
      return kind === 'Hostile mobs' || kind === 'Passive mobs'
    }
    const type = this.entity.type
    if (typeof type === 'string') {
      return MOB_ENTITY_TYPES.has(type)
    }
    return undefined
  }

  isCreepy (): boolean | undefined {
    if (this.entity.name !== 'enderman') {
      return undefined
    }
    const metadata = this.entity.metadata
    if (metadata === undefined || metadata === null) {
      return undefined
    }
    return metadata[ENDERMAN_CREEPY_METADATA_INDEX] === true
  }

  getType (): string {
    const name: string = this.entity.name ?? 'unknown'
    return name.includes(':') ? name : `minecraft:${name}`
  }

  getCategory (): string | undefined {
    return typeof this.entity.kind === 'string' ? this.entity.kind : undefined
  }

  isLiving (): boolean {
    return LIVING_ENTITY_TYPES.has(this.entity.type)
  }

  isSneaking (): boolean {
    return this.entity.crouching === true || this.entity.isSneaking === true
  }

  isAlive (): boolean {
    if (this.entity.isValid === false) return false
    return typeof this.entity.health !== 'number' || this.entity.health > 0
  }

  /**
   * prismarine-entity initializes onGround to true and mineflayer only updates it from local
   * physics for the bot's own entity, so tracked entities (dropped items, mobs, other players)
   * must derive ground contact. Positive vertical velocity is airborne; otherwise a collision
   * shape top at the entity's bounding-box bottom (with horizontal overlap) means grounded;
   * negative velocity is falling; a loaded world with no support is airborne. Only when the
   * world and velocity cannot decide does this fall back to the prismarine onGround flag.
   */
  onGround (): boolean {
    if (this.localPlayer) {
      return this.entity.onGround === true
    }
    const velocityY = this.velocityY()
    if (velocityY !== null && velocityY > VELOCITY_EPSILON) {
      return false
    }
    if (this.world !== null && this.isSupportedByWorld(this.world)) {
      return true
    }
    if (velocityY !== null && velocityY < -VELOCITY_EPSILON) {
      return false
    }
    if (this.world !== null) {
      return false
    }
    return this.entity.onGround === true
  }

  private velocityY (): number | null {
    const velocity = this.entity.velocity as { y?: unknown } | null | undefined
    if (velocity === null || velocity === undefined || typeof velocity !== 'object') {
      return null
    }
    return typeof velocity.y === 'number' && Number.isFinite(velocity.y) ? velocity.y : null
  }

  private isSupportedByWorld (world: BlockStateSource): boolean {
    const box = this.getBoundingBox()
    if (![box.minX, box.minY, box.minZ, box.maxX, box.maxY, box.maxZ].every(Number.isFinite)) {
      return false
    }
    const minX = Math.floor(box.minX)
    const maxX = Math.floor(box.maxX - 1e-7)
    const minZ = Math.floor(box.minZ)
    const maxZ = Math.floor(box.maxZ - 1e-7)
    const floorY = Math.floor(box.minY - GROUND_SUPPORT_EPSILON)
    for (let dy = 0; dy <= MAX_COLLISION_HEIGHT_CELLS; dy++) {
      const y = floorY - dy
      for (let x = minX; x <= maxX; x++) {
        for (let z = minZ; z <= maxZ; z++) {
          const state = world.getBlockState({ x, y, z })
          for (const shape of state.getShapes()) {
            const shapeTop = y + shape[4]!
            if (Math.abs(shapeTop - box.minY) > GROUND_SUPPORT_EPSILON) {
              continue
            }
            const overlapX = Math.min(box.maxX, x + shape[3]!) - Math.max(box.minX, x + shape[0]!)
            const overlapZ = Math.min(box.maxZ, z + shape[5]!) - Math.max(box.minZ, z + shape[2]!)
            if (overlapX > GROUND_SUPPORT_EPSILON && overlapZ > GROUND_SUPPORT_EPSILON) {
              return true
            }
          }
        }
      }
    }
    return false
  }

  distanceToSqr (other: EntityLike | PlayerLike): number {
    const dx = this.getX() - other.getX()
    const dy = this.getY() - other.getY()
    const dz = this.getZ() - other.getZ()
    return dx * dx + dy * dy + dz * dz
  }

  equals (other: unknown): boolean {
    if (this === other) return true
    if (other === null || other === undefined) return false
    if (other instanceof MineflayerEntity) {
      return this.entity === other.entity ||
        (this.entity.id !== undefined && this.entity.id === other.entity.id)
    }
    const getId = (other as { getId?: () => number }).getId
    if (typeof getId === 'function' && this.entity.id !== undefined) {
      return this.entity.id === getId.call(other)
    }
    return false
  }

  isSpectator (): boolean {
    return this.entity.gamemode === 'spectator' || this.entity.gameMode === 'spectator'
  }

  getItem (): ItemLike | null {
    const getDroppedItem = (this.entity as { getDroppedItem?: () => unknown }).getDroppedItem
    if (typeof getDroppedItem !== 'function') {
      return null
    }
    const raw = getDroppedItem.call(this.entity)
    if (raw === null || raw === undefined || typeof raw !== 'object') {
      return null
    }
    const item = raw as { name?: unknown, type?: unknown, count?: unknown }
    if (typeof item.name !== 'string' || typeof item.type !== 'number' || typeof item.count !== 'number') {
      return null
    }
    return toItemLike(raw as Parameters<typeof toItemLike>[0])
  }

  toString (): string {
    const position = this.position
    return `Entity{type=${this.getType()},name=${this.getName()},x=${position.x},y=${position.y},z=${position.z}}`
  }
}

export interface MineflayerPlayerContextOptions {
  getWorldBorder?: () => WorldBorderLike
}

export class MineflayerPlayerContext extends IPlayerContext {
  private readonly baritone: IBaritone
  private readonly bot: Bot
  private readonly playerImpl: MineflayerPlayer
  private readonly worldImpl: MineflayerWorldView
  private readonly controllerImpl: MineflayerPlayerController

  constructor (baritone: IBaritone, bot: Bot, options: MineflayerPlayerContextOptions = {}) {
    super()
    this.baritone = baritone
    this.bot = bot
    this.playerImpl = new MineflayerPlayer(bot)
    this.worldImpl = new MineflayerWorldView(bot, {
      getWorldBorder: options.getWorldBorder,
      onDisconnect: () => {
        const quit = (bot as unknown as { quit?: (reason?: string) => void }).quit
        quit?.call(bot)
      }
    })
    this.controllerImpl = new MineflayerPlayerController(bot, {
      world: () => this.worldImpl,
      player: () => this.playerImpl,
      settings: () => baritone.settings()
    })
  }

  player (): PlayerLike {
    return this.playerImpl
  }

  playerController (): IPlayerController {
    return this.controllerImpl
  }

  world (): WorldLike {
    return this.worldImpl
  }

  worldData (): IWorldData {
    const data = this.baritone.getWorldProvider().getCurrentWorld()
    if (data === null) {
      throw new Error('No world data loaded (WorldProvider.initWorld not called yet)')
    }
    return data
  }

  objectMouseOver (): HitResult | null {
    return RayTraceUtils.rayTraceTowards(this, this.playerRotations(), this.playerController().getBlockReachDistance())
  }

  viewerPos (): BetterBlockPos {
    return this.playerFeet()
  }

  entities (): Iterable<EntityLike> {
    const entities = (this.bot as unknown as { entities?: Record<string, Record<string, any>> }).entities ?? {}
    const registry = (this.bot as unknown as {
      registry?: { entitiesByName?: Record<string, { metadataKeys?: string[] }> }
    }).registry
    const localEntity = (this.bot as unknown as { entity?: unknown }).entity
    const result: EntityLike[] = []
    for (const entity of Object.values(entities)) {
      if (entity.position !== undefined) {
        const metadataKeys = typeof entity.name === 'string'
          ? registry?.entitiesByName?.[entity.name]?.metadataKeys
          : undefined
        result.push(new MineflayerEntity(entity, metadataKeys, this.worldImpl, entity === localEntity))
      }
    }
    return result
  }

  currentServerIp (): string | null {
    const options = (this.bot as unknown as { options?: { host?: unknown; port?: unknown } }).options
    if (options === undefined || typeof options.host !== 'string') {
      return null
    }
    return typeof options.port === 'number' ? `${options.host}:${options.port}` : options.host
  }

  settings (): Settings {
    return this.baritone.settings()
  }

  aimProcessor (): IAimProcessor {
    return this.baritone.getLookBehavior().getAimProcessor()
  }

  override playerRotations (): Rotation {
    const lookBehavior = this.baritone.getLookBehavior() as unknown as { getEffectiveRotation?: () => Rotation | null }
    const effective = typeof lookBehavior.getEffectiveRotation === 'function' ? lookBehavior.getEffectiveRotation() : null
    return effective ?? super.playerRotations()
  }
}
