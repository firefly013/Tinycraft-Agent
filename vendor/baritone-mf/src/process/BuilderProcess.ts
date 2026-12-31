// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/BuilderProcess.java
//
// TS adaptations:
// - Baritone.settings() is per-bot: this.baritone.settings().
// - Minecraft BlockState/BlockPos/Direction/Vec3i are this port's canonical classes; WorldLike,
//   PlayerLike and IPlayerController stand in for the Minecraft client objects.
// - getStateForPlacement / canSurvive / BlockPlaceContext live in src/utils/BlockPlacement.ts,
//   using prismarine-block state shapes and the exact 1.21.4 BlockItem mapping.
// - Placement/BuilderCalculationContext/Goal classes are exported from this module; the Goal
//   classes live in api/pathing/goals so the path worker can round-trip them through JSON.
// - Java HashSet<BetterBlockPos>/LongOpenHashSet are Map<bigint, BetterBlockPos>/Set<bigint>
//   keyed by BetterBlockPos.longHash; List.contains uses stateId/coordinate equality explicitly.
// - Optional<T> is T | null.

import { dirname, join } from 'node:path'
import { BaritoneProcessHelper } from '../utils/BaritoneProcessHelper'
import type { IBaritone } from '../api/IBaritone'
import type { IBuilderProcess } from '../api/process/IBuilderProcess'
import { PathingCommand } from '../api/process/PathingCommand'
import { PathingCommandType } from '../api/process/PathingCommandType'
import { PathingCommandContext } from '../utils/PathingCommandContext'
import { GoalBlock } from '../api/pathing/goals/GoalBlock'
import { GoalComposite } from '../api/pathing/goals/GoalComposite'
import { GoalBreak } from '../api/pathing/goals/GoalBreak'
import { GoalAdjacent } from '../api/pathing/goals/GoalAdjacent'
import { GoalPlace } from '../api/pathing/goals/GoalPlace'
import { GoalBreakFromAbove } from '../api/pathing/goals/GoalBreakFromAbove'
import { JankyGoalComposite } from '../api/pathing/goals/JankyGoalComposite'
import type { Goal } from '../api/pathing/goals/Goal'
import { FillSchematic } from '../api/schematic/FillSchematic'
import type { ISchematic } from '../api/schematic/ISchematic'
import type { IStaticSchematic } from '../api/schematic/IStaticSchematic'
import { MaskSchematic } from '../api/schematic/MaskSchematic'
import { SubstituteSchematic } from '../api/schematic/SubstituteSchematic'
import { RotatedSchematic } from '../api/schematic/RotatedSchematic'
import { MirroredSchematic } from '../api/schematic/MirroredSchematic'
import { MapArtSchematic } from '../api/schematic/MapArtSchematic'
import { SelectionSchematic } from '../api/schematic/SelectionSchematic'
import { SchematicSystem } from '../api/schematic/SchematicSystem'
import { BlockState, type BlockDef } from '../utils/BlockState'
import { Blocks } from '../utils/Blocks'
import { BlockUtils } from '../api/utils/BlockUtils'
import { BetterBlockPos } from '../api/utils/BetterBlockPos'
import { BlockPos } from '../api/utils/BlockPos'
import { Vec3i } from '../api/Settings'
import { Direction } from '../api/utils/Direction'
import { Rotation } from '../api/utils/Rotation'
import { Vec3 } from 'vec3'
import { BlockHitResult, HitResultType, type HitResult } from '../api/utils/HitResult'
import { Input } from '../api/utils/input/Input'
import { RotationUtils } from '../utils/RotationUtils'
import { RayTraceUtils } from '../utils/RayTraceUtils'
import { placementPlausible as checkPlacementPlausible } from '../utils/PlacementPlausible'
import { MovementHelper } from '../pathing/movement/MovementHelper'
import { HORIZONTALS_BUT_ALSO_DOWN_____SO_EVERY_DIRECTION_EXCEPT_UP } from '../pathing/movement/MovementHelper'
import { COST_INF } from '../api/pathing/movement/ActionCosts'
import { CalculationContext } from '../pathing/movement/CalculationContext'
import { BlockPlaceContext, blockForBlockItem, canSurvive as blockCanSurvive, getStateForPlacement } from '../utils/BlockPlacement'
import { containsBlockState, valid } from '../utils/BuilderStateMatch'
import { SchematicaHelper } from '../utils/schematic/schematica/SchematicaHelper'
import { LitematicaHelper } from '../utils/schematic/litematica/LitematicaHelper'
import type { BuilderContextSnapshot } from '../worker/protocol'

// Re-export the builder goal classes from their upstream nesting location (BuilderProcess.*).
export { JankyGoalComposite, GoalAdjacent, GoalPlace, GoalBreak, GoalBreakFromAbove }

const AIR_STATE = BlockState.fromName('air')

function javaIntDiv (a: number, b: number): number {
  if (b === 0) {
    throw new Error('ArithmeticException: / by zero')
  }
  return Math.trunc(a / b)
}

function longHash (x: number, y: number, z: number): bigint
function longHash (pos: BetterBlockPos): bigint
function longHash (posOrX: BetterBlockPos | number, y?: number, z?: number): bigint {
  if (typeof posOrX === 'number') {
    return BetterBlockPos.longHash(posOrX, y!, z!)
  }
  return BetterBlockPos.longHash(posOrX)
}

function shapeBounds (shapes: readonly number[][]): { minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number } {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let minZ = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  let maxZ = Number.NEGATIVE_INFINITY
  for (const box of shapes) {
    if (box.length !== 6) {
      throw new Error(`Invalid VoxelShape box ${JSON.stringify(box)}`)
    }
    minX = Math.min(minX, box[0]!, box[3]!)
    minY = Math.min(minY, box[1]!, box[4]!)
    minZ = Math.min(minZ, box[2]!, box[5]!)
    maxX = Math.max(maxX, box[0]!, box[3]!)
    maxY = Math.max(maxY, box[1]!, box[4]!)
    maxZ = Math.max(maxZ, box[2]!, box[5]!)
  }
  return { minX, minY, minZ, maxX, maxY, maxZ }
}

function aabbSideMultipliers (side: Direction): Vec3[] {
  switch (side) {
    case Direction.UP:
      return [
        new Vec3(0.5, 1, 0.5), new Vec3(0.1, 1, 0.5), new Vec3(0.9, 1, 0.5),
        new Vec3(0.5, 1, 0.1), new Vec3(0.5, 1, 0.9)
      ]
    case Direction.DOWN:
      return [
        new Vec3(0.5, 0, 0.5), new Vec3(0.1, 0, 0.5), new Vec3(0.9, 0, 0.5),
        new Vec3(0.5, 0, 0.1), new Vec3(0.5, 0, 0.9)
      ]
    case Direction.NORTH:
    case Direction.SOUTH:
    case Direction.EAST:
    case Direction.WEST: {
      const x = side.getStepX() === 0 ? 0.5 : (1 + side.getStepX()) / 2
      const z = side.getStepZ() === 0 ? 0.5 : (1 + side.getStepZ()) / 2
      return [new Vec3(x, 0.25, z), new Vec3(x, 0.75, z)]
    }
    default:
      throw new Error(`Unexpected side ${String(side)}`)
  }
}

export class Placement {
  readonly hotbarSelection: number
  readonly placeAgainst: BlockPos
  readonly side: Direction
  readonly rot: Rotation

  constructor (hotbarSelection: number, placeAgainst: BlockPos, side: Direction, rot: Rotation) {
    this.hotbarSelection = hotbarSelection
    this.placeAgainst = placeAgainst
    this.side = side
    this.rot = rot
  }
}

/**
 * Layer wrapper created by BuilderProcess#onTickInternal for buildInLayers. It masks
 * inSchematic to the active layer while preserving the underlying schematic dimensions; the
 * worker snapshot uses its y bounds to emit a compact layer-sized slice.
 */
class LayerSchematic implements ISchematic {
  constructor (
    readonly realSchematic: ISchematic,
    readonly minYInclusive: number,
    readonly maxYInclusive: number,
    private readonly approxPlaceableProvider: () => BlockState[]
  ) {}

  desiredState (
    x: number,
    y: number,
    z: number,
    current: BlockState | null,
    _approxPlaceable: BlockState[]
  ): BlockState {
    return this.realSchematic.desiredState(x, y, z, current, this.approxPlaceableProvider())
  }

  inSchematic (x: number, y: number, z: number, currentState: BlockState | null): boolean {
    return x >= 0 && x < this.realSchematic.widthX() &&
      y >= 0 && y < this.realSchematic.heightY() &&
      z >= 0 && z < this.realSchematic.lengthZ() &&
      y >= this.minYInclusive && y <= this.maxYInclusive &&
      this.realSchematic.inSchematic(x, y, z, currentState)
  }

  reset (): void {
    this.realSchematic.reset()
  }

  widthX (): number {
    return this.realSchematic.widthX()
  }

  heightY (): number {
    return this.realSchematic.heightY()
  }

  lengthZ (): number {
    return this.realSchematic.lengthZ()
  }

  size (axis: Parameters<ISchematic['size']>[0]): number {
    if (axis === Direction.Axis.X) return this.realSchematic.widthX()
    if (axis === Direction.Axis.Y) return this.realSchematic.heightY()
    if (axis === Direction.Axis.Z) return this.realSchematic.lengthZ()
    throw new Error(`UnsupportedOperationException: ${String(axis)}`)
  }
}

interface BuilderSnapshotRegion {
  schematic: ISchematic
  originX: number
  originY: number
  originZ: number
  yStart: number
  yCount: number
  widthX: number
  lengthZ: number
  approxPlaceable: BlockState[]
  approxSignature: string
  skipSignature: string
  /** Canonical desired-state grid (compact y slice); only replaced, never mutated after return. */
  states: Int32Array
  /** Last immutable snapshot array returned to callers; equals `states` after each change. */
  materialized: Int32Array
  /**
   * Cell indices (within the compact grid) dirtied by block-change events since the last
   * snapshot. Bounded by the compact region size; large batches fold into `pendingAll`.
   */
  pendingCells: Set<number>
  /** When true, the next snapshot rescans the whole compact region instead of patching cells. */
  pendingAll: boolean
}

interface BlockChangePairLike {
  first(): BlockPos
}

interface BlockChangeEventLike {
  getBlocks(): readonly BlockChangePairLike[]
}

/**
 * Caches the worker BuilderContextSnapshot desired-state grid for the active schematic/origin/
 * layer/approx-placeable configuration. World block changes inside the compact region are marked
 * as pending cells (out-of-region changes are ignored; large batches fold into a full-region
 * rescan so pending state stays bounded while idle), then patched on the next snapshot from the
 * request-time BSI. Chunk/world events clear the cache. Snapshot arrays are immutable to callers:
 * a changed cell produces a fresh Int32Array so earlier snapshots remain frozen; unchanged
 * requests reuse the same array.
 */
class BuilderSnapshotCache {
  private enabled = false
  private region: BuilderSnapshotRegion | null = null

  enableEventTracking (): void {
    this.enabled = true
  }

  isEnabled (): boolean {
    return this.enabled
  }

  clear (): void {
    this.region = null
  }

  recordBlockChanges (blocks: readonly BlockChangePairLike[]): void {
    if (!this.enabled || this.region === null) return
    const region = this.region
    if (region.pendingAll) return
    const cellCount = region.widthX * region.yCount * region.lengthZ
    if (cellCount === 0) return
    for (const pair of blocks) {
      const pos = pair.first()
      const localX = pos.x - region.originX
      const localZ = pos.z - region.originZ
      const localY = pos.y - region.originY - region.yStart
      if (localX < 0 || localX >= region.widthX ||
        localZ < 0 || localZ >= region.lengthZ ||
        localY < 0 || localY >= region.yCount) {
        continue
      }
      region.pendingCells.add((localY * region.lengthZ + localZ) * region.widthX + localX)
      if (region.pendingCells.size * 2 > cellCount) {
        region.pendingCells.clear()
        region.pendingAll = true
        return
      }
    }
  }

  resolve (
    schematic: ISchematic,
    origin: Vec3i,
    bsi: { get0(x: number, y: number, z: number): BlockState },
    approxPlaceable: BlockState[],
    skipSignature: string
  ): BuilderSnapshotRegion {
    const originX = origin.getX()
    const originY = origin.getY()
    const originZ = origin.getZ()
    const widthX = schematic.widthX()
    const lengthZ = schematic.lengthZ()
    let yStart = 0
    let yCount = schematic.heightY()
    if (schematic instanceof LayerSchematic) {
      const fullHeight = schematic.heightY()
      const lo = Math.max(0, schematic.minYInclusive)
      const hi = Math.min(fullHeight - 1, schematic.maxYInclusive)
      if (lo <= hi) {
        yStart = lo
        yCount = hi - lo + 1
      } else {
        yStart = 0
        yCount = 0
      }
    }
    const approxSignature = approxPlaceable.map(state => state.stateId).join(',')
    const existing = this.region
    if (existing !== null &&
      existing.schematic === schematic &&
      existing.originX === originX &&
      existing.originY === originY &&
      existing.originZ === originZ &&
      existing.yStart === yStart &&
      existing.yCount === yCount &&
      existing.widthX === widthX &&
      existing.lengthZ === lengthZ &&
      existing.approxSignature === approxSignature &&
      existing.skipSignature === skipSignature) {
      if (existing.pendingAll || existing.pendingCells.size > 0) {
        this.applyPending(existing, bsi)
      }
      return existing
    }

    const approx = [...approxPlaceable]
    const states = this.scanRegion(
      schematic, originX, originY, originZ, yStart, yCount, widthX, lengthZ, approx, bsi
    )
    const region: BuilderSnapshotRegion = {
      schematic,
      originX,
      originY,
      originZ,
      yStart,
      yCount,
      widthX,
      lengthZ,
      approxPlaceable: approx,
      approxSignature,
      skipSignature,
      states,
      materialized: states,
      pendingCells: new Set(),
      pendingAll: false
    }
    this.region = region
    return region
  }

  private scanRegion (
    schematic: ISchematic,
    originX: number,
    originY: number,
    originZ: number,
    yStart: number,
    yCount: number,
    widthX: number,
    lengthZ: number,
    approx: BlockState[],
    bsi: { get0(x: number, y: number, z: number): BlockState }
  ): Int32Array {
    const states = new Int32Array(widthX * yCount * lengthZ).fill(-1)
    for (let y = 0; y < yCount; y++) {
      const localY = yStart + y
      for (let z = 0; z < lengthZ; z++) {
        for (let x = 0; x < widthX; x++) {
          const current = bsi.get0(originX + x, originY + localY, originZ + z)
          if (!schematic.inSchematic(x, localY, z, current)) continue
          const desired = schematic.desiredState(x, localY, z, current, approx)
          states[(y * lengthZ + z) * widthX + x] = desired.stateId
        }
      }
    }
    return states
  }

  private applyPending (
    region: BuilderSnapshotRegion,
    bsi: { get0(x: number, y: number, z: number): BlockState }
  ): void {
    if (region.pendingAll) {
      region.pendingAll = false
      region.pendingCells.clear()
      const scanned = this.scanRegion(
        region.schematic,
        region.originX,
        region.originY,
        region.originZ,
        region.yStart,
        region.yCount,
        region.widthX,
        region.lengthZ,
        region.approxPlaceable,
        bsi
      )
      let changed = scanned.length !== region.states.length
      if (!changed) {
        for (let i = 0; i < scanned.length; i++) {
          if (scanned[i] !== region.states[i]) {
            changed = true
            break
          }
        }
      }
      if (changed) {
        region.states = scanned
        region.materialized = scanned
      }
      return
    }
    const updates: Array<[number, number]> = []
    const plane = region.widthX * region.lengthZ
    for (const index of region.pendingCells) {
      const localY = Math.floor(index / plane)
      const remainder = index - localY * plane
      const localZ = Math.floor(remainder / region.widthX)
      const localX = remainder - localZ * region.widthX
      const worldX = region.originX + localX
      const worldY = region.originY + region.yStart + localY
      const worldZ = region.originZ + localZ
      // Re-read the changed cell through the request-time BSI, matching a full rescan.
      const current = bsi.get0(worldX, worldY, worldZ)
      const fullLocalY = region.yStart + localY
      const desiredId = region.schematic.inSchematic(localX, fullLocalY, localZ, current)
        ? region.schematic.desiredState(
          localX,
          fullLocalY,
          localZ,
          current,
          region.approxPlaceable
        ).stateId
        : -1
      if (region.states[index] !== desiredId) {
        updates.push([index, desiredId])
      }
    }
    region.pendingCells.clear()
    if (updates.length === 0) return
    const next = region.states.slice()
    for (const [index, value] of updates) {
      next[index] = value
    }
    region.states = next
    region.materialized = next
  }
}

/**
 * BuilderCalculationContext (BuilderProcess.BuilderCalculationContext upstream) extends the
 * pathing CalculationContext with builder-specific block placement/breaking costs.
 */
export class BuilderCalculationContext extends CalculationContext {
  private readonly placeable: BlockState[]
  private readonly schematic: ISchematic
  private readonly originX: number
  private readonly originY: number
  private readonly originZ: number
  private readonly approxPlaceableProvider: () => BlockState[]
  private readonly snapshotCache: BuilderSnapshotCache | null
  private readonly skipSignatureProvider: () => string

  constructor (
    baritone: IBaritone,
    schematic: ISchematic,
    origin: Vec3i,
    placeable: BlockState[],
    approxPlaceableProvider: () => BlockState[],
    snapshotCache: BuilderSnapshotCache | null = null,
    skipSignatureProvider: () => string = () => ''
  ) {
    super(baritone, true) // wew lad
    this.placeable = placeable
    this.schematic = schematic
    this.originX = origin.getX()
    this.originY = origin.getY()
    this.originZ = origin.getZ()
    this.approxPlaceableProvider = approxPlaceableProvider
    this.snapshotCache = snapshotCache !== null && snapshotCache.isEnabled() ? snapshotCache : null
    this.skipSignatureProvider = skipSignatureProvider

    this.jumpPenalty += 10
    this.backtrackCostFavoringCoefficient = 1
  }

  getSchematic (x: number, y: number, z: number, current: BlockState): BlockState | null {
    if (this.schematic.inSchematic(x - this.originX, y - this.originY, z - this.originZ, current)) {
      return this.schematic.desiredState(
        x - this.originX, y - this.originY, z - this.originZ, current,
        this.approxPlaceableProvider()
      )
    }
    return null
  }

  override costOfPlacingAt (x: number, y: number, z: number, current: BlockState): number {
    if (this.isPossiblyProtected(x, y, z) || !this.worldBorder.canPlaceAt(x, z)) {
      return COST_INF
    }
    const sch = this.getSchematic(x, y, z, current)
    if (sch !== null) {
      if (sch.isAir()) {
        return this.placeBlockCost * this.settings.placeIncorrectBlockPenaltyMultiplier.value
      }
      if (this.placeable.some(state => state.stateId === sch.stateId)) {
        return 0
      }
      if (!this.hasThrowaway) {
        return COST_INF
      }
      return this.placeBlockCost * 1.5 * this.settings.placeIncorrectBlockPenaltyMultiplier.value
    }
    return this.hasThrowaway ? this.placeBlockCost : COST_INF
  }

  override breakCostMultiplierAt (x: number, y: number, z: number, current: BlockState): number {
    if ((!this.allowBreak && !this.allowBreakAnyway.includes(current.getBlock().name)) ||
      this.isPossiblyProtected(x, y, z)) {
      return COST_INF
    }
    const sch = this.getSchematic(x, y, z, current)
    if (sch !== null) {
      if (sch.isAir()) {
        return 1
      }
      if (valid(this.settings, this.bsi.get0(x, y, z), sch, false)) {
        return this.settings.breakCorrectBlockPenaltyMultiplier.value
      }
      return 1
    }
    return 1
  }

  /**
   * Freezes the schematic answers of getSchematic for the path worker's CalculationContext.
   * The path worker has no ISchematic instance or main-thread block-state cache; the snapshot
   * stores the desired state id for every schematic cell (or -1 when inSchematic is false).
   */
  snapshotBuilder (): BuilderContextSnapshot {
    const approxPlaceable = this.approxPlaceableProvider()
    if (this.snapshotCache !== null) {
      const region = this.snapshotCache.resolve(
        this.schematic,
        new Vec3i(this.originX, this.originY, this.originZ),
        this.bsi,
        approxPlaceable,
        this.skipSignatureProvider()
      )
      return {
        origin: [region.originX, region.originY + region.yStart, region.originZ],
        widthX: region.widthX,
        heightY: region.yCount,
        lengthZ: region.lengthZ,
        schematicStates: region.materialized,
        placeableStateIds: this.placeable.map(state => state.stateId),
        placeBlockCost: this.placeBlockCost,
        hasThrowaway: this.hasThrowaway,
        breakCorrectBlockPenaltyMultiplier: this.settings.breakCorrectBlockPenaltyMultiplier.value,
        placeIncorrectBlockPenaltyMultiplier: this.settings.placeIncorrectBlockPenaltyMultiplier.value
      }
    }
    const widthX = this.schematic.widthX()
    const heightY = this.schematic.heightY()
    const lengthZ = this.schematic.lengthZ()
    const schematicStates = new Int32Array(widthX * heightY * lengthZ).fill(-1)
    for (let y = 0; y < heightY; y++) {
      for (let z = 0; z < lengthZ; z++) {
        for (let x = 0; x < widthX; x++) {
          const current = this.bsi.get0(this.originX + x, this.originY + y, this.originZ + z)
          if (!this.schematic.inSchematic(x, y, z, current)) {
            continue
          }
          const desired = this.schematic.desiredState(x, y, z, current, approxPlaceable)
          schematicStates[(y * lengthZ + z) * widthX + x] = desired.stateId
        }
      }
    }
    return {
      origin: [this.originX, this.originY, this.originZ],
      widthX,
      heightY,
      lengthZ,
      schematicStates,
      placeableStateIds: this.placeable.map(state => state.stateId),
      placeBlockCost: this.placeBlockCost,
      hasThrowaway: this.hasThrowaway,
      breakCorrectBlockPenaltyMultiplier: this.settings.breakCorrectBlockPenaltyMultiplier.value,
      placeIncorrectBlockPenaltyMultiplier: this.settings.placeIncorrectBlockPenaltyMultiplier.value
    }
  }
}

export class BuilderProcess extends BaritoneProcessHelper implements IBuilderProcess {
  private incorrectPositions: Map<bigint, BetterBlockPos> | null = null
  private observedCompleted: Set<bigint> | null = null
  private name: string | null = null
  private realSchematic: ISchematic | null = null
  private schematic: ISchematic | null = null
  private layerSchematic: LayerSchematic | null = null
  private origin: Vec3i | null = null
  private ticks = 0
  private paused = false
  private layer = 0
  private numRepeats = 0
  private approxPlaceable: BlockState[] = []
  private readonly snapshotCache = new BuilderSnapshotCache()
  public stopAtHeight = 0

  constructor (baritone: IBaritone) {
    super(baritone)
    // Track world updates so the cached worker snapshot is patched incrementally (or cleared on
    // chunk/world replacement). Without an event bus (minimal test harnesses) caching stays off
    // and snapshotBuilder always scans the current world.
    const host = baritone as unknown as {
      getGameEventHandler?: () => {
        registerEventListener?: (listener: {
          onBlockChange?: (event: BlockChangeEventLike) => void
          onChunkEvent?: () => void
          onWorldEvent?: () => void
        }) => void
      } | null
    }
    const bus = typeof host.getGameEventHandler === 'function' ? host.getGameEventHandler() : null
    if (bus !== null && bus !== undefined && typeof bus.registerEventListener === 'function') {
      bus.registerEventListener({
        onBlockChange: (event) => {
          this.snapshotCache.recordBlockChanges(event.getBlocks())
        },
        onChunkEvent: () => {
          this.snapshotCache.clear()
        },
        onWorldEvent: () => {
          this.snapshotCache.clear()
        }
      })
      this.snapshotCache.enableEventTracking()
    }
  }

  build (name: string, schematic: ISchematic, origin: Vec3i): void
  build (name: string, schematic: string, origin: Vec3i): boolean
  build (schematicFile: string, origin: BlockPos): boolean
  build (
    nameOrFile: string,
    schematicOrOrigin: ISchematic | string | BlockPos,
    originArg?: Vec3i
  ): void | boolean {
    if (originArg === undefined) {
      // Deprecated upstream build(String schematicFile, BlockPos origin) overload.
      const origin = schematicOrOrigin as BlockPos
      const host = this.baritone as unknown as {
        getGameDirectory?(): string | undefined
        settingsFile?(name?: string): string
      }
      const gameDirectory = host.getGameDirectory?.() ??
        (typeof host.settingsFile === 'function' ? dirname(host.settingsFile()) : '.')
      const file = join(gameDirectory, 'schematics', nameOrFile)
      return this.build(nameOrFile, file, origin)
    }
    if (typeof schematicOrOrigin === 'string') {
      const file = schematicOrOrigin
      const format = SchematicSystem.INSTANCE.getByFile(file)
      if (format === null) {
        return false
      }
      let parsed: IStaticSchematic
      try {
        parsed = format.parseFile(file)
      } catch (error) {
        console.error(error)
        return false
      }
      const schem = this.applyMapArtAndSelection(originArg, parsed)
      this.build(nameOrFile, schem, originArg)
      return true
    }
    const schematic = schematicOrOrigin as ISchematic
    const origin = originArg
    const settings = this.baritone.settings()
    this.name = nameOrFile
    this.realSchematic = null
    const buildingSelectionSchematic = schematic instanceof SelectionSchematic
    let wrapped: ISchematic = schematic
    if (settings.buildSubstitutes.value.size > 0) {
      const substitutions = new Map<BlockDef, readonly BlockDef[]>()
      for (const [fromName, toNames] of settings.buildSubstitutes.value) {
        substitutions.set(
          BlockUtils.stringToBlockRequired(fromName),
          toNames.map(toName => BlockUtils.stringToBlockRequired(toName))
        )
      }
      wrapped = new SubstituteSchematic(wrapped, substitutions)
    }
    if (settings.buildSchematicMirror.value !== 'NONE') {
      wrapped = new MirroredSchematic(wrapped, settings.buildSchematicMirror.value)
    }
    if (settings.buildSchematicRotation.value !== 'NONE') {
      wrapped = new RotatedSchematic(wrapped, settings.buildSchematicRotation.value)
    }
    const builder = this
    const inner = wrapped
    wrapped = new (class extends MaskSchematic {
      protected override partOfMask (x: number, y: number, z: number, current: BlockState | null): boolean {
        const skip = builder.baritone.settings().buildSkipBlocks.value
        return !skip.includes(inner.desiredState(x, y, z, current, []).getBlock().name)
      }
    })(inner)
    this.schematic = wrapped
    let x = origin.x
    let y = origin.y
    let z = origin.z
    if (settings.schematicOrientationX.value) {
      x += schematic.widthX()
    }
    if (settings.schematicOrientationY.value) {
      y += schematic.heightY()
    }
    if (settings.schematicOrientationZ.value) {
      z += schematic.lengthZ()
    }
    this.origin = new Vec3i(x, y, z)
    this.paused = false
    this.layer = settings.startAtLayer.value
    this.stopAtHeight = schematic.heightY()
    if (settings.buildOnlySelection.value && buildingSelectionSchematic) {
      const selections = this.baritone.getSelectionManager().getSelections()
      if (selections.length === 0) {
        this.logDirect('Poor little kitten forgot to set a selection while BuildOnlySelection is true')
        this.stopAtHeight = 0
      } else if (settings.buildInLayers.value) {
        let minim = Number.POSITIVE_INFINITY
        let maxim = Number.NEGATIVE_INFINITY
        for (const selection of selections) {
          const minY = selection.min().y
          const maxY = selection.max().y
          if (minY < minim) minim = minY
          if (maxY > maxim) maxim = maxY
        }
        const startAtHeight = settings.layerOrder.value
          ? y + schematic.heightY() - maxim
          : minim - y
        this.stopAtHeight = (settings.layerOrder.value
          ? y + schematic.heightY() - minim
          : maxim - y) + 1
        this.layer = Math.max(
          this.layer,
          javaIntDiv(startAtHeight, settings.layerHeight.value)
        )
        this.logDebug(`Schematic starts at y=${y} with height ${schematic.heightY()}`)
        this.logDebug(`Selection starts at y=${minim} and ends at y=${maxim}`)
        this.logDebug(`Considering relevant height ${startAtHeight} - ${this.stopAtHeight}`)
      }
    }

    this.numRepeats = 0
    this.observedCompleted = new Set()
    this.incorrectPositions = null
    this.layerSchematic = null
    this.snapshotCache.clear()
  }

  resume (): void {
    this.paused = false
  }

  pause (): void {
    this.paused = true
  }

  isPaused (): boolean {
    return this.paused
  }

  private applyMapArtAndSelection (origin: Vec3i, parsed: IStaticSchematic): ISchematic {
    let schematic: ISchematic = parsed
    const settings = this.baritone.settings()
    if (settings.mapArtMode.value) {
      schematic = new MapArtSchematic(parsed)
    }
    if (settings.buildOnlySelection.value) {
      schematic = new SelectionSchematic(
        schematic,
        origin,
        this.baritone.getSelectionManager().getSelections()
      )
    }
    return schematic
  }

  buildOpenSchematic (): void {
    if (SchematicaHelper.isSchematicaPresent()) {
      const open = SchematicaHelper.getOpenSchematic()
      if (open !== null) {
        const raw = open.schematic
        const origin = open.origin
        const schem = this.applyMapArtAndSelection(origin, raw)
        this.build(String(raw), schem, origin)
      } else {
        this.logDirect('No schematic currently open')
      }
    } else {
      this.logDirect('Schematica is not present')
    }
  }

  buildOpenLitematic (i: number): void {
    if (LitematicaHelper.isLitematicaPresent()) {
      if (LitematicaHelper.hasLoadedSchematic(i)) {
        const placement = LitematicaHelper.getSchematic(i)
        if (placement !== null) {
          const correctedOrigin = placement.origin
          const schematic2 = this.applyMapArtAndSelection(correctedOrigin, placement.schematic)
          this.build(String(placement.schematic), schematic2, correctedOrigin)
          return
        }
      }
      this.logDirect(`List of placements has no entry ${i + 1}`)
    } else {
      this.logDirect('Litematica is not present')
    }
  }

  clearArea (corner1: BlockPos, corner2: BlockPos): void {
    const origin = new BlockPos(
      Math.min(corner1.getX(), corner2.getX()),
      Math.min(corner1.getY(), corner2.getY()),
      Math.min(corner1.getZ(), corner2.getZ())
    )
    const widthX = Math.abs(corner1.getX() - corner2.getX()) + 1
    const heightY = Math.abs(corner1.getY() - corner2.getY()) + 1
    const lengthZ = Math.abs(corner1.getZ() - corner2.getZ()) + 1
    this.build('clear area', new FillSchematic(widthX, heightY, lengthZ, AIR_STATE), origin)
  }

  getApproxPlaceable (): BlockState[] {
    return [...this.approxPlaceable]
  }

  isActive (): boolean {
    return this.schematic !== null
  }

  placeAt (x: number, y: number, z: number, current: BlockState): BlockState | null {
    if (!this.isActive()) {
      return null
    }
    const schematic = this.schematic!
    const origin = this.origin!
    if (!schematic.inSchematic(x - origin.getX(), y - origin.getY(), z - origin.getZ(), current)) {
      return null
    }
    const state = schematic.desiredState(
      x - origin.getX(), y - origin.getY(), z - origin.getZ(), current, this.approxPlaceable
    )
    if (state.isAir()) {
      return null
    }
    return state
  }

  private toBreakNearPlayer (bcc: BuilderCalculationContext): [BetterBlockPos, Rotation] | null {
    const center = this.ctx.playerFeet()
    const pathStart = this.baritone.getPathingBehavior().pathStart()
    const settings = this.baritone.settings()
    for (let dx = -5; dx <= 5; dx++) {
      for (let dy = settings.breakFromAbove.value ? -1 : 0; dy <= 5; dy++) {
        for (let dz = -5; dz <= 5; dz++) {
          const x = center.x + dx
          const y = center.y + dy
          const z = center.z + dz
          if (dy === -1 && x === pathStart.x && z === pathStart.z) {
            continue
          }
          const desired = bcc.getSchematic(x, y, z, bcc.bsi.get0(x, y, z))
          if (desired === null) {
            continue
          }
          const curr = bcc.bsi.get0(x, y, z)
          if (!curr.isAir() && !(curr.is(Blocks.WATER) || curr.is(Blocks.LAVA)) && !valid(settings, curr, desired, false)) {
            const pos = new BetterBlockPos(x, y, z)
            const rot = RotationUtils.reachable(this.ctx, pos, this.ctx.playerController().getBlockReachDistance())
            if (rot !== null) {
              return [pos, rot]
            }
          }
        }
      }
    }
    return null
  }

  private searchForPlacables (bcc: BuilderCalculationContext, desirableOnHotbar: BlockState[]): Placement | null {
    const center = this.ctx.playerFeet()
    const settings = this.baritone.settings()
    for (let dx = -5; dx <= 5; dx++) {
      for (let dy = -5; dy <= 1; dy++) {
        for (let dz = -5; dz <= 5; dz++) {
          const x = center.x + dx
          const y = center.y + dy
          const z = center.z + dz
          const desired = bcc.getSchematic(x, y, z, bcc.bsi.get0(x, y, z))
          if (desired === null) {
            continue
          }
          const curr = bcc.bsi.get0(x, y, z)
          if (MovementHelper.isReplaceable(x, y, z, curr, bcc.bsi) && !valid(settings, curr, desired, false)) {
            if (dy === 1 && bcc.bsi.get0(x, y + 1, z).isAir()) {
              continue
            }
            desirableOnHotbar.push(desired)
            const placement = this.possibleToPlace(desired, x, y, z, bcc.bsi)
            if (placement !== null) {
              return placement
            }
          }
        }
      }
    }
    return null
  }

  placementPlausible (pos: BlockPos, state: BlockState): boolean {
    return checkPlacementPlausible(this.ctx, pos, state)
  }

  private possibleToPlace (
    toPlace: BlockState,
    x: number,
    y: number,
    z: number,
    bsi: BuilderCalculationContext['bsi']
  ): Placement | null {
    let checkedPlaceable = false
    for (const against of Direction.values()) {
      const placeAgainstPos = new BetterBlockPos(x, y, z).relative(against)
      const placeAgainstState = bsi.get0(placeAgainstPos.x, placeAgainstPos.y, placeAgainstPos.z)
      if (MovementHelper.isReplaceable(placeAgainstPos.x, placeAgainstPos.y, placeAgainstPos.z, placeAgainstState, bsi)) {
        continue
      }
      if (!checkedPlaceable) {
        const pos = new BetterBlockPos(x, y, z)
        if (!blockCanSurvive(toPlace, this.ctx.world(), pos) || !this.placementPlausible(pos, toPlace)) {
          return null
        }
        checkedPlaceable = true
      }
      const shapes = placeAgainstState.getShapes()
      if (shapes.length === 0) {
        continue
      }
      const aabb = shapeBounds(shapes)
      for (const placementMultiplier of aabbSideMultipliers(against)) {
        const placeX = placeAgainstPos.x + aabb.minX * placementMultiplier.x + aabb.maxX * (1 - placementMultiplier.x)
        const placeY = placeAgainstPos.y + aabb.minY * placementMultiplier.y + aabb.maxY * (1 - placementMultiplier.y)
        const placeZ = placeAgainstPos.z + aabb.minZ * placementMultiplier.z + aabb.maxZ * (1 - placementMultiplier.z)
        const rot = RotationUtils.calcRotationFromVec3d(
          RayTraceUtils.inferSneakingEyePosition(this.ctx.player()),
          new Vec3(placeX, placeY, placeZ),
          this.ctx.playerRotations()
        )
        const actualRot = this.baritone.getLookBehavior().getAimProcessor().peekRotation(rot)
        const result = RayTraceUtils.rayTraceTowards(
          this.ctx,
          actualRot,
          this.ctx.playerController().getBlockReachDistance(),
          true
        )
        if (result !== null && result.getType() === HitResultType.BLOCK) {
          const hit = result as BlockHitResult
          if (hit.getBlockPos().equals(placeAgainstPos) && hit.getDirection() === against.getOpposite()) {
            const hotbar = this.hasAnyItemThatWouldPlace(toPlace, hit, actualRot)
            if (hotbar !== null) {
              return new Placement(hotbar, placeAgainstPos, against.getOpposite(), rot)
            }
          }
        }
      }
    }
    return null
  }

  private hasAnyItemThatWouldPlace (desired: BlockState, result: BlockHitResult, rot: Rotation): number | null {
    const items = this.ctx.player().getInventory().items
    const settings = this.baritone.settings()
    const player = this.ctx.player()
    for (let i = 0; i < 9; i++) {
      const stack = items[i]
      if (stack === undefined || stack.isEmpty()) {
        continue
      }
      const block = blockForBlockItem(stack)
      if (block === null) {
        continue
      }
      const originalYaw = player.getYRot()
      const originalPitch = player.getXRot()
      let wouldBePlaced: BlockState | null
      player.setYRot(rot.getYaw())
      player.setXRot(rot.getPitch())
      let meme: BlockPlaceContext
      try {
        meme = new BlockPlaceContext(this.ctx.world(), player, 'main_hand', stack, result)
        // the state depends on the facing of the player sometimes
        wouldBePlaced = getStateForPlacement(block, meme)
      } finally {
        player.setYRot(originalYaw)
        player.setXRot(originalPitch)
      }
      if (wouldBePlaced === null) {
        continue
      }
      if (!meme.canPlace()) {
        continue
      }
      if (valid(settings, wouldBePlaced, desired, true)) {
        return i
      }
    }
    return null
  }

  override onTick (calcFailed: boolean, isSafeToCancel: boolean): PathingCommand | null {
    return this.onTickInternal(calcFailed, isSafeToCancel, 0)
  }

  private onTickInternal (calcFailed: boolean, isSafeToCancel: boolean, recursions: number): PathingCommand | null {
    if (recursions > 100) { // onTick calls itself, don't crash
      return new PathingCommand(null, PathingCommandType.SET_GOAL_AND_PATH)
    }
    const settings = this.baritone.settings()
    this.approxPlaceable = this.computeApproxPlaceable(36)
    if (this.baritone.getInputOverrideHandler().isInputForcedDown(Input.CLICK_LEFT)) {
      this.ticks = 5
    } else {
      this.ticks--
    }
    this.baritone.getInputOverrideHandler().clearAllKeys()
    if (this.paused) {
      return new PathingCommand(null, PathingCommandType.CANCEL_AND_SET_GOAL)
    }
    if (settings.buildInLayers.value) {
      if (this.realSchematic === null) {
        this.realSchematic = this.schematic
      }
      const realSchematic = this.realSchematic
      if (realSchematic === null) {
        return new PathingCommand(null, PathingCommandType.CANCEL_AND_SET_GOAL)
      }
      let minYInclusive: number
      let maxYInclusive: number
      if (settings.layerOrder.value) {
        maxYInclusive = realSchematic.heightY() - 1
        minYInclusive = realSchematic.heightY() - this.layer * settings.layerHeight.value
      } else {
        maxYInclusive = this.layer * settings.layerHeight.value - 1
        minYInclusive = 0
      }
      if (
        this.layerSchematic === null ||
        this.layerSchematic.realSchematic !== realSchematic ||
        this.layerSchematic.minYInclusive !== minYInclusive ||
        this.layerSchematic.maxYInclusive !== maxYInclusive
      ) {
        this.layerSchematic = new LayerSchematic(
          realSchematic,
          minYInclusive,
          maxYInclusive,
          () => this.approxPlaceable
        )
      }
      this.schematic = this.layerSchematic
    }
    const schematic = this.schematic!
    const origin = this.origin!
    const bcc = new BuilderCalculationContext(
      this.baritone,
      schematic,
      origin,
      this.computeApproxPlaceable(9),
      () => this.approxPlaceable,
      this.snapshotCache,
      () => this.baritone.settings().buildSkipBlocks.value.join('\u0000')
    )
    if (!this.recalc(bcc)) {
      if (settings.buildInLayers.value && this.layer * settings.layerHeight.value < this.stopAtHeight) {
        this.logDirect('Starting layer ' + String(this.layer))
        this.layer++
        return this.onTickInternal(calcFailed, isSafeToCancel, recursions + 1)
      }
      const repeat = settings.buildRepeat.value
      const max = settings.buildRepeatCount.value
      this.numRepeats++
      if ((repeat.x === 0 && repeat.y === 0 && repeat.z === 0) || (max !== -1 && this.numRepeats >= max)) {
        this.logDirect('Done building')
        if (settings.notificationOnBuildFinished.value) {
          this.logNotification('Done building', false)
        }
        this.onLostControl()
        return null
      }
      // build repeat time
      this.layer = 0
      this.origin = new Vec3i(
        origin.getX() + repeat.x,
        origin.getY() + repeat.y,
        origin.getZ() + repeat.z
      )
      if (!settings.buildRepeatSneaky.value) {
        schematic.reset()
      }
      this.logDirect(`Repeating build in vector ${String(repeat)}, new origin is ${String(this.origin)}`)
      return this.onTickInternal(calcFailed, isSafeToCancel, recursions + 1)
    }
    if (settings.distanceTrim.value) {
      this.trim()
    }

    const toBreak = this.toBreakNearPlayer(bcc)
    if (toBreak !== null && isSafeToCancel && this.ctx.player().onGround()) {
      const [pos, rot] = toBreak
      this.baritone.getLookBehavior().updateTarget(rot, true)
      MovementHelper.switchToBestToolFor(this.ctx, bcc.get(pos))
      if (this.ctx.player().isCrouching()) {
        // Upstream also checks isShiftKeyDown(); PlayerLike.isCrouching reflects the local sneak key.
        this.baritone.getInputOverrideHandler().setInputForceState(Input.SNEAK, true)
      }
      if (this.ctx.isLookingAt(pos) || this.ctx.playerRotations().isReallyCloseTo(rot)) {
        this.baritone.getInputOverrideHandler().setInputForceState(Input.CLICK_LEFT, true)
      }
      return new PathingCommand(null, PathingCommandType.CANCEL_AND_SET_GOAL)
    }
    const desirableOnHotbar: BlockState[] = []
    const toPlace = this.searchForPlacables(bcc, desirableOnHotbar)
    if (toPlace !== null && isSafeToCancel && this.ctx.player().onGround() && this.ticks <= 0) {
      const rot = toPlace.rot
      this.baritone.getLookBehavior().updateTarget(rot, true)
      this.ctx.player().getInventory().selected = toPlace.hotbarSelection
      this.baritone.getInputOverrideHandler().setInputForceState(Input.SNEAK, true)
      const mouseOver = this.ctx.objectMouseOver()
      const lookingAtSide = this.ctx.isLookingAt(toPlace.placeAgainst) &&
        mouseOver !== null && mouseOver.getType() === HitResultType.BLOCK &&
        (mouseOver as BlockHitResult).getDirection() === toPlace.side
      if (lookingAtSide || this.ctx.playerRotations().isReallyCloseTo(rot)) {
        this.baritone.getInputOverrideHandler().setInputForceState(Input.CLICK_RIGHT, true)
      }
      return new PathingCommand(null, PathingCommandType.CANCEL_AND_SET_GOAL)
    }

    if (settings.allowInventory.value) {
      const inventoryBehavior = this.baritone.getInventoryBehavior?.()
      if (inventoryBehavior === undefined) {
        throw new Error('BuilderProcess requires InventoryBehavior (IBaritone.getInventoryBehavior is not available)')
      }
      const usefulSlots: number[] = []
      const noValidHotbarOption: BlockState[] = []
      outer:
      for (const desired of desirableOnHotbar) {
        for (let i = 0; i < 9; i++) {
          if (valid(settings, this.approxPlaceable[i] ?? AIR_STATE, desired, true)) {
            usefulSlots.push(i)
            continue outer
          }
        }
        noValidHotbarOption.push(desired)
      }

      outer:
      for (let i = 9; i < 36; i++) {
        for (const desired of noValidHotbarOption) {
          if (valid(settings, this.approxPlaceable[i] ?? AIR_STATE, desired, true)) {
            if (!inventoryBehavior.attemptToPutOnHotbar(i, slot => usefulSlots.includes(slot))) {
              // awaiting inventory move, so pause
              return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
            }
            break outer
          }
        }
      }
    }

    let goal: Goal | null = this.assemble(bcc, this.approxPlaceable.slice(0, 9))
    if (goal === null) {
      // we're far away, so assume that we have our whole inventory to recalculate placeable properly
      goal = this.assemble(bcc, this.approxPlaceable, true)
      if (goal === null) {
        if (settings.skipFailedLayers.value && settings.buildInLayers.value &&
          this.layer * settings.layerHeight.value < (this.realSchematic?.heightY() ?? 0)) {
          this.logDirect('Skipping layer that I cannot construct! Layer #' + String(this.layer))
          this.layer++
          return this.onTickInternal(calcFailed, isSafeToCancel, recursions + 1)
        }
        this.logDirect('Unable to do it. Pausing. resume to resume, cancel to cancel')
        this.paused = true
        return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
      }
    }
    return new PathingCommandContext(goal, PathingCommandType.FORCE_REVALIDATE_GOAL_AND_PATH, bcc)
  }

  private recalc (bcc: BuilderCalculationContext): boolean {
    if (this.incorrectPositions === null) {
      this.incorrectPositions = new Map()
      this.fullRecalc(bcc)
      if (this.incorrectPositions.size === 0) {
        return false
      }
    }
    this.recalcNearby(bcc)
    if (this.incorrectPositions.size === 0) {
      this.fullRecalc(bcc)
    }
    return this.incorrectPositions.size > 0
  }

  private trim (): void {
    if (this.incorrectPositions === null) return
    const copy = new Map(this.incorrectPositions)
    const playerPos = this.ctx.player().blockPosition()
    for (const [key, pos] of copy) {
      if (pos.distSqr(playerPos) > 200) {
        copy.delete(key)
      }
    }
    if (copy.size > 0) {
      this.incorrectPositions = copy
    }
  }

  private recalcNearby (bcc: BuilderCalculationContext): void {
    if (this.incorrectPositions === null) return
    const center = this.ctx.playerFeet()
    const radius = this.baritone.settings().builderTickScanRadius.value
    const settings = this.baritone.settings()
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dz = -radius; dz <= radius; dz++) {
          const x = center.x + dx
          const y = center.y + dy
          const z = center.z + dz
          const desired = bcc.getSchematic(x, y, z, bcc.bsi.get0(x, y, z))
          if (desired !== null) {
            const pos = new BetterBlockPos(x, y, z)
            const key = longHash(pos)
            if (valid(settings, bcc.bsi.get0(x, y, z), desired, false)) {
              this.incorrectPositions.delete(key)
              this.observedCompleted!.add(key)
            } else {
              this.incorrectPositions.set(key, pos)
              this.observedCompleted!.delete(key)
            }
          }
        }
      }
    }
  }

  private fullRecalc (bcc: BuilderCalculationContext): void {
    this.incorrectPositions = new Map()
    const schematic = this.schematic!
    const origin = this.origin!
    const settings = this.baritone.settings()
    const observedCompleted = this.observedCompleted!
    for (let y = 0; y < schematic.heightY(); y++) {
      for (let z = 0; z < schematic.lengthZ(); z++) {
        for (let x = 0; x < schematic.widthX(); x++) {
          const blockX = x + origin.getX()
          const blockY = y + origin.getY()
          const blockZ = z + origin.getZ()
          const current = bcc.bsi.get0(blockX, blockY, blockZ)
          if (!schematic.inSchematic(x, y, z, current)) {
            continue
          }
          const key = longHash(blockX, blockY, blockZ)
          if (bcc.bsi.worldContainsLoadedChunk(blockX, blockZ)) {
            if (valid(settings, bcc.bsi.get0(blockX, blockY, blockZ),
              schematic.desiredState(x, y, z, current, this.approxPlaceable), false)) {
              observedCompleted.add(key)
            } else {
              this.incorrectPositions.set(key, new BetterBlockPos(blockX, blockY, blockZ))
              observedCompleted.delete(key)
              if (this.incorrectPositions.size > settings.incorrectSize.value) {
                return
              }
            }
            continue
          }
          if (!observedCompleted.has(key)) {
            this.incorrectPositions.set(key, new BetterBlockPos(blockX, blockY, blockZ))
            if (this.incorrectPositions.size > settings.incorrectSize.value) {
              return
            }
          }
        }
      }
    }
  }

  private assemble (bcc: BuilderCalculationContext, approxPlaceable: BlockState[]): Goal | null
  private assemble (bcc: BuilderCalculationContext, approxPlaceable: BlockState[], logMissing: boolean): Goal | null
  private assemble (bcc: BuilderCalculationContext, approxPlaceable: BlockState[], logMissing = false): Goal | null {
    const settings = this.baritone.settings()
    const placeable: BetterBlockPos[] = []
    const breakable: BetterBlockPos[] = []
    const sourceLiquids: BetterBlockPos[] = []
    const flowingLiquids: BetterBlockPos[] = []
    const missing = new Map<BlockState, number>()
    const outOfBounds: BetterBlockPos[] = []
    const incorrectPositions = this.incorrectPositions!
    for (const pos of incorrectPositions.values()) {
      const state = bcc.bsi.get0(pos.x, pos.y, pos.z)
      if (state.isAir()) {
        const desired = bcc.getSchematic(pos.x, pos.y, pos.z, state)
        if (desired === null) {
          outOfBounds.push(pos)
        } else if (containsBlockState(settings, approxPlaceable, desired)) {
          placeable.push(pos)
        } else {
          missing.set(desired, 1 + (missing.get(desired) ?? 0))
        }
      } else {
        if (MovementHelper.isLiquidBlock(state)) {
          if (MovementHelper.isFluidSource(state)) {
            sourceLiquids.push(pos)
          } else {
            flowingLiquids.push(pos)
          }
        } else {
          breakable.push(pos)
        }
      }
    }
    for (const pos of outOfBounds) {
      incorrectPositions.delete(longHash(pos))
    }
    const toBreak: Goal[] = breakable.map(pos => this.breakGoal(pos, bcc))
    const toPlace: Goal[] = []
    const placeableSet = new Set<bigint>()
    for (const pos of placeable) {
      placeableSet.add(longHash(pos))
    }
    for (const pos of placeable) {
      if (!placeableSet.has(longHash(pos.below())) && !placeableSet.has(longHash(pos.below(2)))) {
        toPlace.push(this.placementGoal(pos, bcc))
      }
    }
    for (const pos of sourceLiquids) {
      toPlace.push(new GoalBlock(pos.above()))
    }

    if (toPlace.length > 0) {
      return new JankyGoalComposite(new GoalComposite(toPlace), new GoalComposite(toBreak))
    }
    if (toBreak.length === 0) {
      if (logMissing && missing.size > 0) {
        this.logDirect('Missing materials for at least:')
        const lines: string[] = []
        for (const [state, count] of missing) {
          lines.push(`${count}x ${String(state)}`)
        }
        this.logDirect(lines.join('\n'))
      }
      if (logMissing && flowingLiquids.length > 0) {
        this.logDirect('Unreplaceable liquids at at least:')
        this.logDirect(flowingLiquids.map(p => `${p.x} ${p.y} ${p.z}`).join('\n'))
      }
      return null
    }
    return new GoalComposite(toBreak)
  }

  private placementGoal (pos: BlockPos, bcc: BuilderCalculationContext): Goal {
    if (!this.ctx.world().getBlockState(pos).isAir()) {
      return new GoalPlace(pos)
    }
    const allowSameLevel = !this.ctx.world().getBlockState(pos.above()).isAir()
    const current = this.ctx.world().getBlockState(pos)
    for (const facing of HORIZONTALS_BUT_ALSO_DOWN_____SO_EVERY_DIRECTION_EXCEPT_UP) {
      if (MovementHelper.canPlaceAgainst(this.ctx, pos.relative(facing))) {
        const desired = bcc.getSchematic(pos.getX(), pos.getY(), pos.getZ(), current)
        if (desired !== null && this.placementPlausible(pos, desired)) {
          return new GoalAdjacent(pos, pos.relative(facing), allowSameLevel)
        }
      }
    }
    return new GoalPlace(pos)
  }

  private breakGoal (pos: BlockPos, bcc: BuilderCalculationContext): Goal {
    const settings = this.baritone.settings()
    const above = pos.above()
    const above2 = pos.above(2)
    if (settings.goalBreakFromAbove.value &&
      bcc.bsi.get0(above.x, above.y, above.z).isAir() &&
      bcc.bsi.get0(above2.x, above2.y, above2.z).isAir()) {
      return new JankyGoalComposite(new GoalBreak(pos), new GoalBreakFromAbove(above))
    }
    return new GoalBreak(pos)
  }

  override onLostControl (): void {
    this.incorrectPositions = null
    this.name = null
    this.schematic = null
    this.realSchematic = null
    this.layerSchematic = null
    this.snapshotCache.clear()
    this.layer = this.baritone.settings().startAtLayer.value
    this.numRepeats = 0
    this.paused = false
    this.observedCompleted = null
  }

  override displayName0 (): string {
    return this.paused ? 'Builder Paused' : 'Building ' + String(this.name)
  }

  getMinLayer (): number | null {
    if (this.baritone.settings().buildInLayers.value) {
      return this.layer
    }
    return null
  }

  getMaxLayer (): number | null {
    if (this.baritone.settings().buildInLayers.value) {
      return this.stopAtHeight
    }
    return null
  }

  private computeApproxPlaceable (size: number): BlockState[] {
    const result: BlockState[] = []
    const player = this.ctx.player()
    const inventoryItems = player.getInventory().items
    for (let i = 0; i < size; i++) {
      const stack = inventoryItems[i]
      if (stack === undefined || stack.isEmpty()) {
        result.push(AIR_STATE)
        continue
      }
      const block = blockForBlockItem(stack)
      if (block === null) {
        result.push(AIR_STATE)
        continue
      }
      const position = player.position()
      const hit = new BlockHitResult(
        new Vec3(position.x, position.y, position.z),
        Direction.UP,
        this.ctx.playerFeet(),
        false
      )
      const context = new BlockPlaceContext(this.ctx.world(), player, 'main_hand', stack, hit)
      const itemState = getStateForPlacement(block, context)
      result.push(itemState ?? AIR_STATE)
    }
    return result
  }
}
