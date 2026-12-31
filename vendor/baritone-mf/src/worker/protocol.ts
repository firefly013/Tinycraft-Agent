// Message protocol between the main thread and the path/packer workers.

import type { GoalJSON } from '../api/pathing/goals/Goal'
import type { PathFailureReason } from '../api/utils/PathCalculationResult'
import type { EquipmentSlot } from '../api/utils/PlayerLike'
import type { DimensionInfo } from '../cache/DimensionInfo'
import type { ChunkSnapshot } from '../utils/WorldView'

export type BlockCoord = [number, number, number]

export type SettingsSnapshot = Record<string, unknown>

export interface ItemLikeSnapshot {
  type: number
  name: string
  count: number
  enchantments?: { name: string; level: number }[]
  /** Damage taken (vanilla ItemStack#getDamageValue) when the item exposes durability. */
  damage?: number
  /** Max durability (vanilla ItemStack#getMaxDamage) when the item exposes durability. */
  maxDamage?: number
}

export interface WorkerPlayerSnapshot {
  effects: { name: string; amplifier: number }[]
  /** Player entity position at snapshot time (x, y, z); used by worker-side world scans. */
  position?: BlockCoord
  attributes: Record<string, number>
  inventory: {
    items: ItemLikeSnapshot[]
    selected: number
    offhand: ItemLikeSnapshot[]
  }
  creative: boolean
  foodLevel: number
  equipment?: Partial<Record<EquipmentSlot, ItemLikeSnapshot>>
}

export interface WorldBorderSnapshot {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

/**
 * Worker-side snapshot of BuilderCalculationContext's schematic and placement/breaking costs.
 * Reconstructed into a builder-flavoured CalculationContext by pathWorker.createCalculationContext.
 */
export interface BuilderContextSnapshot {
  origin: BlockCoord
  widthX: number
  heightY: number
  lengthZ: number
  /**
   * Desired block state id for each local schematic cell, indexed
   * `(y * lengthZ + z) * widthX + x`; -1 when the schematic does not include the cell.
   */
  schematicStates: Int32Array
  /** State ids in BuilderCalculationContext.placeable (approxPlaceable(9)). */
  placeableStateIds: number[]
  placeBlockCost: number
  hasThrowaway: boolean
  breakCorrectBlockPenaltyMultiplier: number
  placeIncorrectBlockPenaltyMultiplier: number
}

export interface CalculationContextSnapshot {
  settings: SettingsSnapshot
  player: WorkerPlayerSnapshot
  worldBorder: WorldBorderSnapshot
  minY: number
  maxY: number
  dimensionName: string
  /** Optional custom CalculationContext overrides (ElytraProcess#WalkOffCalculationContext). */
  allowFallIntoLava?: boolean
  minFallHeight?: number
  maxFallHeightNoWater?: number
  /** True when costOfPlacingAt / breakCostMultiplierAt / placeBucketCost must return COST_INF. */
  forbidBlockChanges?: boolean
  /** Custom CalculationContext jumpPenalty override (BuilderCalculationContext: +10). */
  jumpPenalty?: number
  /** Custom CalculationContext backtrackCostFavoringCoefficient override (Builder: 1). */
  backtrackCostFavoringCoefficient?: number
  /** Present when the search uses BuilderCalculationContext. */
  builder?: BuilderContextSnapshot
}

/** Entity snapshot used by worker-side Avoidance.create (mirrors the main-thread entity filters). */
export interface AvoidanceEntitySnapshot {
  name: string
  /** Namespaced entity type (EntityLike.getType), when the adapter exposes it. */
  type: string | null
  /** Adapter category/kind (mineflayer entity.kind), when available. */
  category: string | null
  /** Adapter Mob classification (EntityLike.isMob); null means unknown (fall back to registry name). */
  mob: boolean | null
  /** EntityLike.isLiving result, when exposed. */
  living: boolean | null
  alive: boolean
  /** EnderMan#isCreepy result; null means metadata unknown. */
  creepy: boolean | null
  x: number
  y: number
  z: number
}

/**
 * Main-thread avoidance inputs captured at path request time (upstream PathingBehavior creates
 * Favoring + Avoidance.create on the main thread before submitting the search).
 */
export interface AvoidanceSnapshot {
  /** Spawner block positions from the main cached world around the player feet. */
  spawners: BlockCoord[]
  /** Entity snapshots passed to worker-side Avoidance.create. */
  entities: AvoidanceEntitySnapshot[]
}

export interface SearchRequestMessage {
  type: 'search'
  id: number
  start: BlockCoord
  /**
   * Upstream PathingBehavior#createPathfinder uses player feet as realStart when feet and start
   * share Y and are within 1 block horizontally (Path's PR #4519 zero-length start node).
   * Optional; defaults to start.
   */
  realStart?: BlockCoord
  goal: GoalJSON
  context: CalculationContextSnapshot
  previousPath: BlockCoord[] | null
  primaryTimeoutMS: number
  failureTimeoutMS: number
  dimension: DimensionInfo
  /** Avoidance inputs (spawners + entities) captured on the main thread for Favoring. */
  avoidance?: AvoidanceSnapshot
  /**
   * Shared 4-byte cancellation flag (Int32Array[1]) created per search. The main thread
   * stores 1 to cancel; the worker polls it with Atomics.load inside the A* loop, since
   * message-based cancel cannot interrupt a synchronous search.
   */
  cancelBuffer?: SharedArrayBuffer
}

/** Worker-serializable block filter entry (BlockOptionalMeta state set + tracked block name). */
export interface ScanFilterEntry {
  /** Block name as registered (e.g. "diamond_ore"). */
  block: string
  /** Matching block state ids (BlockOptionalMeta#stateHashes). */
  stateIds: number[]
}

/**
 * World scan request handled by the path worker runtime's scan role (separate thread from A*).
 * Mirrors MineProcess.searchWorld inputs; positions of `dropped` are mutated by prune on the
 * worker and returned in ScanResultMessage.
 */
export interface ScanRequestMessage {
  type: 'scan'
  id: number
  filter: ScanFilterEntry[]
  max: number
  alreadyKnown: BlockCoord[]
  blacklist: BlockCoord[]
  dropped: BlockCoord[]
  context: CalculationContextSnapshot
  dimension: DimensionInfo
  /** Cache directory used by the scan worker to load uncached regions off the main thread. */
  cacheDirectory?: string
  /** Constant breakCostMultiplierAt override (GetToBlockCalculationContext = 1). */
  breakCostMultiplier?: number
}

export interface ScanResultMessage {
  type: 'scanResult'
  id: number
  locations: BlockCoord[]
  /** Dropped positions not matched by prune (mutated copy from upstream searchWorld). */
  dropped: BlockCoord[]
  /**
   * Tracked-block regions the scan worker loaded from disk on its own thread. The path worker
   * loads the same regions from disk into its cache mirror so pathing over disk-only cached
   * chunks keeps the coverage the old main-thread preload used to provide.
   */
  preloadedRegions?: Array<[number, number]>
}

/** Ask the path worker to load a cached region from disk into its cache mirror. */
export interface CacheRegionLoadMessage {
  type: 'cacheRegionLoad'
  regionX: number
  regionZ: number
  cacheDirectory: string
}

export interface ScanErrorMessage {
  type: 'scanError'
  id: number
  error: string
}

export interface CancelMessage {
  type: 'cancel'
  id: number
}

export interface ChunkLoadMessage {
  type: 'chunkLoad'
  chunkX: number
  chunkZ: number
  minY: number
  height: number
  /** Transferable buffer; index = ((y - minY) * 256) + (z * 16) + x. */
  states: Uint16Array
}

export interface ChunkUnloadMessage {
  type: 'chunkUnload'
  chunkX: number
  chunkZ: number
}

export interface BlockUpdateMessage {
  type: 'blockUpdate'
  x: number
  y: number
  z: number
  stateId: number
}

/** Evicts one cached chunk from the worker's MirrorCachedWorld and main replay map. */
export interface CacheChunkEvictMessage {
  type: 'cacheChunkEvict'
  chunkX: number
  chunkZ: number
}

/** Evicts a whole cached region (upstream CachedWorld RAM prune) from worker mirrors/replay. */
export interface CacheRegionEvictMessage {
  type: 'cacheRegionEvict'
  regionX: number
  regionZ: number
}

/**
 * A packed 2-bit cached chunk sent to the path worker so its BlockStateInterface
 * can fall back to the cached world for unloaded chunks.
 */
export interface CacheChunkMessage {
  type: 'cacheChunk'
  x: number
  z: number
  height: number
  /** BitSet.toByteArray() of the PathingBlockType data. */
  bytes: Uint8Array
  /** Surface overview block state ids (256 entries, index (z << 4) | x). */
  overviewStateIds: Uint16Array
  /** Tracked block locations: [name, [[x, y, z], ...]]. */
  special: [string, BlockCoord[]][]
  cacheTimestamp: number
}

/** Concrete movement class of a worker path step, so the main thread can reconstruct it without world access. */
export type PathStepKind =
  | 'DOWNWARD'
  | 'PILLAR'
  | 'TRAVERSE'
  | 'ASCEND'
  | 'DESCEND'
  | 'FALL'
  | 'DIAGONAL'
  | 'PARKOUR'

/**
 * One path step as reported by the worker. `move` is the Moves enum entry name that produced
 * the edge on the worker's snapshot context, `kind` is the concrete movement class actually in
 * the post-processed path, and `src`/`dest`/`cost`/`calculatedWhileLoaded` are worker-authoritative.
 * The main thread reconstructs the Movement from this descriptor without consulting the world.
 */
export interface PathStepDescriptor {
  move: string
  kind: PathStepKind
  src: BlockCoord
  dest: BlockCoord
  /** Cost of the movement as overridden by Path.postProcess (min of calculated and node cost diff). */
  cost: number
  /** Whether the destination chunk was loaded in the worker snapshot context (Path#postProcess). */
  calculatedWhileLoaded: boolean
}

export interface SearchProgressMessage {
  type: 'progress'
  id: number
  /** Best path so far (positions + steps), used for backtrack pause detection. */
  positions: BlockCoord[]
  steps: PathStepDescriptor[]
}

export interface SearchResultMessage {
  type: 'result'
  id: number
  status: 'success' | 'failure' | 'cancelled' | 'exception'
  positions: BlockCoord[] | null
  steps: PathStepDescriptor[] | null
  numNodesConsidered: number
  /** Present on failure: 'exhausted' (proven no path) vs 'timeout' (search deadline). */
  failureReason?: PathFailureReason
  /** Present on success: whether the final path position satisfies the goal (world-aware). */
  reachedGoal?: boolean
  error?: string
}

export type MainToWorkerMessage =
  | SearchRequestMessage
  | CancelMessage
  | ChunkLoadMessage
  | ChunkUnloadMessage
  | BlockUpdateMessage
  | CacheChunkMessage
  | CacheRegionLoadMessage
  | CacheChunkEvictMessage
  | CacheRegionEvictMessage
  | ScanRequestMessage

/** Sent once after worker setup (including workerSetupModule import) completed successfully. */
export interface WorkerReadyMessage {
  type: 'ready'
}

export type WorkerToMainMessage =
  | WorkerReadyMessage
  | SearchProgressMessage
  | SearchResultMessage
  | ScanResultMessage
  | ScanErrorMessage

/** Worker startup config passed via workerData. */
export interface PathWorkerInitData {
  minY: number
  height: number
  dimension: DimensionInfo
  workerSetupModule?: string
}

// ---- packer worker messages ----

export interface PackRequestMessage {
  type: 'pack'
  id: number
  snapshot: ChunkSnapshot
  /** Settings snapshot at request time (ChunkPacker consults allowWalkOnMagmaBlocks). */
  settings?: SettingsSnapshot
}

export interface PackResultMessage {
  type: 'packed'
  id: number
  message: CacheChunkMessage
}

export interface PackErrorMessage {
  type: 'packError'
  id: number
  error: string
}

export type PackerWorkerResponse = PackResultMessage | PackErrorMessage
