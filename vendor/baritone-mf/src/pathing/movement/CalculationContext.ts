// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/movement/CalculationContext.java
//
// TS adaptations:
// - Static Baritone.settings() becomes the bot's Settings (exposed as public `settings`).
// - WorldData/WorldProvider is IWorldData (BlockStateInterface falls back to cached regions).
// - Thread.currentThread() ownership checks are replaced by a single owner token (JS has one
//   thread per realm; worker threads have separate heaps), preserving claim/release semantics.
// - The tool set is constructed with the bot's settings: new ToolSet(player, settings).

import type { IBaritone } from '../../api/IBaritone'
import type { Settings } from '../../api/Settings'
import type { IPlayerContext } from '../../api/utils/IPlayerContext'
import type { IWorldData } from '../../api/cache/IWorldData'
import type { WorldLike } from '../../api/utils/WorldLike'
import type { PlayerLike, EquipmentSlot, ItemLike } from '../../api/utils/PlayerLike'
import type { BlockState } from '../../utils/BlockState'
import type { BlockDef } from '../../utils/BlockState'
import { BlockPos } from '../../api/utils/BlockPos'
import { BlockStateInterface } from '../../utils/BlockStateInterface'
import { ToolSet } from '../../utils/ToolSet'
import { BetterWorldBorder } from '../../utils/BetterWorldBorder'
import { PrecomputedData } from '../precompute/PrecomputedData'
import { MovementHelper } from './MovementHelper'
import { findSlotMatchingItem, isHotbarSlot } from './InventoryHelper'
import { InventoryBehavior } from '../../behavior/InventoryBehavior'
import { COST_INF, WALK_ONE_BLOCK_COST, WALK_ONE_IN_WATER_COST, SWIM_ONE_BLOCK_COST } from '../../api/pathing/movement/ActionCosts'
import { isUltraWarm as dimensionIsUltraWarm, type DimensionInfo } from '../../cache/DimensionInfo'
import { getRegisteredBreakGuard, type BreakGuard, type BreakGuardWorld } from '../BreakGuard'

const MINING_CACHE_BITS = 16
const MINING_CACHE_SIZE = 1 << MINING_CACHE_BITS

const EQUIPMENT_SLOTS: readonly EquipmentSlot[] = ['mainhand', 'offhand', 'feet', 'legs', 'chest', 'head']

function normalize (name: string): string {
  return name.startsWith('minecraft:') ? name.slice(10) : name
}

function equipmentItem (player: PlayerLike, slot: EquipmentSlot): ItemLike | null {
  if (typeof player.getItemBySlot === 'function') {
    return player.getItemBySlot(slot)
  }
  if (slot === 'mainhand') return player.getItemInHand()
  if (slot === 'offhand') return player.getInventory().offhand[0] ?? null
  return null
}

/**
 * Upstream `world.dimensionType().ultraWarm()`. Resolved from WorldData.dimension when present
 * (our WorldData carries DimensionInfo), else from WorldLike#dimensionType(). Throws when the
 * adapter exposes neither rather than guessing (nether water-bucket behavior depends on it).
 */
export function worldIsUltraWarm (ctx: IPlayerContext): boolean {
  const data = ctx.worldData() as (IWorldData & { dimension?: DimensionInfo }) | null
  if (data !== null && data !== undefined && data.dimension !== undefined) {
    return dimensionIsUltraWarm(data.dimension)
  }
  const dimensionType = ctx.world().dimensionType?.()
  if (dimensionType !== undefined) {
    return dimensionType.ultraWarm()
  }
  throw new Error(
    'Cannot determine ultraWarm: provide WorldData.dimension or WorldLike.dimensionType() (upstream Level#dimensionType())'
  )
}

/**
 * @author Brady
 * @since 8/7/2018
 */
export class CalculationContext {
  static readonly MINING_CACHE_BITS = MINING_CACHE_BITS

  readonly safeForThreadedUse: boolean
  readonly baritone: IBaritone
  readonly settings: Settings
  readonly world: WorldLike
  readonly worldData: IWorldData
  readonly bsi: BlockStateInterface
  readonly toolSet: ToolSet
  readonly hasWaterBucket: boolean
  readonly hasThrowaway: boolean
  readonly canSprint: boolean
  readonly placeBlockCost: number
  readonly allowBreak: boolean
  readonly allowBreakAnyway: readonly string[]
  readonly allowParkour: boolean
  readonly allowParkourPlace: boolean
  readonly allowJumpAtBuildLimit: boolean
  readonly allowParkourAscend: boolean
  readonly assumeWalkOnWater: boolean
  allowFallIntoLava: boolean
  readonly frostWalker: number
  readonly allowDiagonalDescend: boolean
  readonly allowDiagonalAscend: boolean
  readonly allowDownward: boolean
  minFallHeight: number
  maxFallHeightNoWater: number
  readonly maxFallHeightBucket: number
  readonly waterWalkSpeed: number
  readonly waterPathCost: number
  readonly breakGuard: BreakGuard | null
  readonly breakGuardWorld: BreakGuardWorld
  readonly breakBlockAdditionalCost: number
  backtrackCostFavoringCoefficient: number
  jumpPenalty: number
  readonly walkOnWaterOnePenalty: number
  readonly allowWalkOnMagmaBlocks: boolean
  readonly worldBorder: BetterWorldBorder
  readonly minY: number
  readonly maxY: number
  readonly precomputedData: PrecomputedData

  // memo for getMiningDurationTicks by position; only exists while a search has claimed it
  miningKeys: BigInt64Array | null = null
  miningKeysFalling: BigInt64Array | null = null
  miningVals: Float64Array | null = null
  miningValsFalling: Float64Array | null = null
  miningOwner: object | null = null

  constructor (baritone: IBaritone, forUseOnAnotherThread = false) {
    const settings = baritone.settings()
    const ctx = baritone.getPlayerContext()
    const world = ctx.world()
    const worldData = ctx.worldData()
    const bsi = new BlockStateInterface(world, worldData, {
      useTheRealWorld: !settings.pathThroughCachedOnly.value,
      worldBorder: world.getWorldBorder?.()
    })
    const player = ctx.player()
    const toolSet = new ToolSet(player, settings)

    // Upstream: ((Baritone) baritone).getInventoryBehavior().hasGenericThrowaway(). The path
    // worker builds a bare IBaritone without the behavior accessor, so construct the same
    // InventoryBehavior around its snapshot player context instead of duplicating the rule.
    const inventoryBehavior = baritone.getInventoryBehavior?.() ?? new InventoryBehavior(baritone)
    const hasThrowaway = settings.allowPlace.value && inventoryBehavior.hasGenericThrowaway()
    const waterBucketSlot = findSlotMatchingItem(player, 'water_bucket')
    const hasWaterBucket = settings.allowWaterBucketFall.value &&
      isHotbarSlot(waterBucketSlot) &&
      !worldIsUltraWarm(ctx)
    const canSprint = settings.allowSprint.value && player.getFoodData().getFoodLevel() > 6
    const frostWalker = CalculationContext.frostWalkerLevel(player)
    const waterSpeedMultiplier = CalculationContext.waterSpeedMultiplier(player)

    this.settings = settings
    this.precomputedData = PrecomputedData.forCurrentSettings(settings)
    this.safeForThreadedUse = forUseOnAnotherThread
    this.baritone = baritone
    this.world = world
    this.worldData = worldData
    this.bsi = bsi
    this.toolSet = toolSet
    this.hasThrowaway = hasThrowaway
    this.hasWaterBucket = hasWaterBucket
    this.canSprint = canSprint
    this.minY = bsi.minY
    this.maxY = bsi.maxY
    this.placeBlockCost = settings.blockPlacementPenalty.value
    this.allowBreak = settings.allowBreak.value
    this.allowBreakAnyway = settings.allowBreakAnyway.value.map(normalize)
    this.allowParkour = settings.allowParkour.value
    this.allowParkourPlace = settings.allowParkourPlace.value
    this.allowJumpAtBuildLimit = settings.allowJumpAtBuildLimit.value
    this.allowParkourAscend = settings.allowParkourAscend.value
    this.assumeWalkOnWater = settings.assumeWalkOnWater.value
    this.allowFallIntoLava = false // Super secret internal setting for ElytraBehavior
    this.frostWalker = frostWalker
    this.allowDiagonalDescend = settings.allowDiagonalDescend.value
    this.allowDiagonalAscend = settings.allowDiagonalAscend.value
    this.allowDownward = settings.allowDownward.value
    this.minFallHeight = 3 // Minimum fall height used by MovementFall
    this.maxFallHeightNoWater = settings.maxFallHeightNoWater.value
    this.maxFallHeightBucket = settings.maxFallHeightBucket.value
    let waterSpeed = WALK_ONE_IN_WATER_COST * (1 - waterSpeedMultiplier) + WALK_ONE_BLOCK_COST * waterSpeedMultiplier
    if (settings.allowSwimming.value && this.canSprint) {
      // sprint swimming beats wading on the bottom, unless depth strider is good enough to flip that
      waterSpeed = Math.min(waterSpeed, SWIM_ONE_BLOCK_COST)
    }
    this.waterWalkSpeed = waterSpeed
    this.waterPathCost = settings.waterPathCost.value
    this.breakGuard = baritone.getBreakGuard?.() ?? getRegisteredBreakGuard()
    const worldRevision = (): number => {
      const revision = world.revision
      return typeof revision === 'number' ? revision : 0
    }
    this.breakGuardWorld = {
      get revision (): number {
        return worldRevision()
      },
      getBlockState: (x, y, z) => world.getState(x, y, z),
      isLoaded: (x, z) => world.isLoaded(x, z)
    }
    this.breakBlockAdditionalCost = settings.blockBreakAdditionalPenalty.value
    this.backtrackCostFavoringCoefficient = settings.backtrackCostFavoringCoefficient.value
    this.jumpPenalty = settings.jumpPenalty.value
    this.walkOnWaterOnePenalty = settings.walkOnWaterOnePenalty.value
    this.allowWalkOnMagmaBlocks = settings.allowWalkOnMagmaBlocks.value
    this.worldBorder = bsi.worldBorder
  }

  private static frostWalkerLevel (player: PlayerLike): number {
    let frostWalkerLevel = 0
    for (const slot of EQUIPMENT_SLOTS) {
      const stack = equipmentItem(player, slot)
      if (stack === null) continue
      for (const enchant of stack.enchantments ?? []) {
        if (normalize(enchant.name) === 'frost_walker' && slot === 'feet') {
          frostWalkerLevel = enchant.level
        }
      }
    }
    return frostWalkerLevel
  }

  private static waterSpeedMultiplier (player: PlayerLike): number {
    for (const slot of EQUIPMENT_SLOTS) {
      const stack = equipmentItem(player, slot)
      if (stack === null) continue
      for (const enchant of stack.enchantments ?? []) {
        // Vanilla 1.21.4 depth_strider: water_movement_efficiency linear base 1/3, +1/3 per level
        if (normalize(enchant.name) === 'depth_strider' && slot === 'feet') {
          return enchant.level / 3
        }
      }
    }
    return 0.0
  }

  claimSearchCaches (): void {
    if (this.miningOwner !== null) {
      return
    }
    this.miningKeys = new BigInt64Array(MINING_CACHE_SIZE).fill(-1n)
    this.miningKeysFalling = new BigInt64Array(MINING_CACHE_SIZE).fill(-1n)
    this.miningVals = new Float64Array(MINING_CACHE_SIZE)
    this.miningValsFalling = new Float64Array(MINING_CACHE_SIZE)
    this.miningOwner = {}
    this.bsi.claimCache()
  }

  releaseSearchCaches (): void {
    if (this.miningOwner === null) {
      return
    }
    this.miningOwner = null
    this.miningKeys = null
    this.miningKeysFalling = null
    this.miningVals = null
    this.miningValsFalling = null
    this.bsi.releaseCache()
  }

  getBaritone (): IBaritone {
    return this.baritone
  }

  get (x: number, y: number, z: number): BlockState
  get (pos: BlockPos): BlockState
  get (xOrPos: number | BlockPos, y?: number, z?: number): BlockState {
    if (typeof xOrPos === 'number') {
      return this.bsi.get0(xOrPos, y!, z!)
    }
    return this.bsi.get0(xOrPos.x, xOrPos.y, xOrPos.z)
  }

  isLoaded (x: number, z: number): boolean {
    return this.bsi.isLoaded(x, z)
  }

  getBlock (x: number, y: number, z: number): BlockDef {
    return this.get(x, y, z).getBlock()
  }

  costOfPlacingAt (x: number, y: number, z: number, current: BlockState): number {
    if (!this.hasThrowaway) { // only true if allowPlace is true, see constructor
      return COST_INF
    }
    if (this.isPossiblyProtected(x, y, z)) {
      return COST_INF
    }
    if (!this.worldBorder.canPlaceAt(x, z)) {
      return COST_INF
    }
    const settings = this.baritone.settings()
    if (!settings.allowPlaceInFluidsSource.value && MovementHelper.isFluidSource(current)) {
      return COST_INF
    }
    if (!settings.allowPlaceInFluidsFlow.value && !current.getFluidState().isEmpty() && !MovementHelper.isFluidSource(current)) {
      return COST_INF
    }
    return this.placeBlockCost
  }

  breakCostMultiplierAt (x: number, y: number, z: number, current: BlockState): number {
    if (!this.allowBreak && !this.allowBreakAnyway.includes(current.getBlock().name)) {
      return COST_INF
    }
    if (this.isPossiblyProtected(x, y, z)) {
      return COST_INF
    }
    return 1
  }

  placeBucketCost (): number {
    return this.placeBlockCost // shrug
  }

  /** Extra cost for a movement entering, staying in, or leaving a water block. */
  waterPathPenalty (
    x: number, y: number, z: number,
    destX: number, destY: number, destZ: number
  ): number {
    if (!(this.waterPathCost > 0)) {
      return 0
    }
    if (!MovementHelper.isWater(this.get(x, y, z)) && !MovementHelper.isWater(this.get(destX, destY, destZ))) {
      return 0
    }
    // COST_INF (1,000,000) is also the "impossible movement" sentinel checked with >= COST_INF by
    // A* and PathExecutor. Keep a single penalized movement strictly below it so extremely high
    // values (e.g. 1,000,000) still yield a valid-but-expensive route instead of an impossible one;
    // long water routes remain allowed because PathNode unreached cost is +Infinity.
    return Math.min(this.waterPathCost, COST_INF / 2)
  }

  /** Whether the configured break guard allows breaking the given block in this context's world. */
  canBreakAt (x: number, y: number, z: number, state: BlockState): boolean {
    const guard = this.breakGuard
    if (guard === null) {
      return true
    }
    const pos = new BlockPos(x, y, z)
    try {
      return guard(pos, {
        name: state.getBlock().name,
        stateId: state.stateId,
        state
      }, this.breakGuardWorld) !== false
    } catch (error) {
      // A broken safety guard must never fail open: treat the block as protected.
      console.error('Break guard threw; treating block at ' + pos.toString() + ' as protected: ' + String(error))
      return false
    }
  }

  isPossiblyProtected (_x: number, _y: number, _z: number): boolean {
    // TODO more protection logic here; see #220
    return false
  }
}
