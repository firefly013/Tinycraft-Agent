// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/movement/MovementHelper.java
// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/ChunkPacker.java

import { BlockState } from './BlockState'
import { PathingBlockType } from '../pathing/PathingBlockType'

/**
 * Minimal single-state block predicates used by ChunkPacker and early
 * movement tests. Position-dependent cases in MovementHelper (flowing
 * neighbours, water above, carpet/snow support) are resolved by the
 * context-aware MovementHelper overloads in Task 11.
 */

const BASE_FIRE_BLOCKS = new Set(['fire', 'soul_fire'])
const TALL_GRASS_BLOCKS = new Set(['short_grass', 'fern'])
// DoublePlantBlock and its subclasses TallFlowerBlock, TallSeagrassBlock,
// SmallDripleafBlock and PitcherCropBlock (verified against 1.21.4 bytecode).
const DOUBLE_PLANT_BLOCKS = new Set([
  'tall_grass', 'large_fern', 'pitcher_plant',
  'sunflower', 'lilac', 'rose_bush', 'peony',
  'tall_seagrass', 'small_dripleaf', 'pitcher_crop'
])
// FlowerBlock and its subclasses WitherRoseBlock and EyeblossomBlock.
const FLOWER_BLOCKS = new Set([
  'dandelion', 'torchflower', 'poppy', 'blue_orchid', 'allium', 'azure_bluet',
  'red_tulip', 'orange_tulip', 'white_tulip', 'pink_tulip', 'oxeye_daisy',
  'cornflower', 'lily_of_the_valley', 'wither_rose', 'open_eyeblossom',
  'closed_eyeblossom'
])
const AMETHYST_CLUSTER_BLOCKS = new Set([
  'amethyst_cluster', 'large_amethyst_bud', 'medium_amethyst_bud', 'small_amethyst_bud'
])
const SKULL_BLOCKS = new Set([
  'skeleton_skull', 'skeleton_wall_skull',
  'wither_skeleton_skull', 'wither_skeleton_wall_skull',
  'player_head', 'player_wall_head',
  'zombie_head', 'zombie_wall_head',
  'creeper_head', 'creeper_wall_head',
  'dragon_head', 'dragon_wall_head',
  'piglin_head', 'piglin_wall_head'
])
const AZALEA_BLOCKS = new Set(['azalea', 'flowering_azalea'])
const STAINED_GLASS_SUFFIX = '_stained_glass'

const EPS = 1e-7
// Matches VoxelShape#calculateFace's POSITIVE slice search literal.
const FACE_SEARCH_POSITION = 0.9999999

const INFESTED_BLOCK_NAMES = new Set([
  'infested_stone', 'infested_cobblestone', 'infested_stone_bricks',
  'infested_mossy_stone_bricks', 'infested_cracked_stone_bricks',
  'infested_chiseled_stone_bricks', 'infested_deepslate'
])

export function isBaseFireBlock (state: BlockState): boolean {
  return BASE_FIRE_BLOCKS.has(state.getName())
}

export function isShulkerBoxBlock (name: string): boolean {
  return name === 'shulker_box' || name.endsWith('_shulker_box')
}

export function isAmethystClusterBlock (name: string): boolean {
  return AMETHYST_CLUSTER_BLOCKS.has(name)
}

export function isAzaleaBlock (name: string): boolean {
  return AZALEA_BLOCKS.has(name)
}

export function isCarpetBlock (name: string): boolean {
  // CarpetBlock + WoolCarpetBlock; MossyCarpetBlock (pale_moss_carpet) is not a CarpetBlock.
  return name.endsWith('_carpet') && name !== 'pale_moss_carpet'
}

export function isCauldronBlockName (name: string): boolean {
  return name === 'cauldron' || name.endsWith('_cauldron')
}

export function isSkullBlockName (name: string): boolean {
  // AbstractSkullBlock: includes both floor SkullBlock and wall skull states.
  return SKULL_BLOCKS.has(name)
}

export function isInfestedBlockName (name: string): boolean {
  return INFESTED_BLOCK_NAMES.has(name)
}

// ---------------------------------------------------------------------------
// Voxel shape helpers (Minecraft collision shape semantics)
// ---------------------------------------------------------------------------

type Box = readonly [number, number, number, number, number, number]

function asBox (raw: number[]): Box | null {
  if (raw.length !== 6) return null
  const x1 = raw[0]!
  const y1 = raw[1]!
  const z1 = raw[2]!
  const x2 = raw[3]!
  const y2 = raw[4]!
  const z2 = raw[5]!
  if (![x1, y1, z1, x2, y2, z2].every(Number.isFinite)) return null
  return [Math.min(x1, x2), Math.min(y1, y2), Math.min(z1, z2), Math.max(x1, x2), Math.max(y1, y2), Math.max(z1, z2)]
}

function getBoxes (shapes: number[][]): Box[] | null {
  if (shapes.length === 0) return null
  const boxes: Box[] = []
  for (const raw of shapes) {
    const box = asBox(raw)
    if (!box) return null
    boxes.push(box)
  }
  return boxes
}

function uniqueSorted (values: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b)
  const result: number[] = []
  for (const value of sorted) {
    const last = result[result.length - 1]
    if (last === undefined || Math.abs(value - last) > EPS) result.push(value)
  }
  return result
}

function coordIndex (coords: number[], value: number): number {
  for (let i = 0; i < coords.length; i++) {
    if (Math.abs(coords[i]! - value) <= EPS) return i
  }
  return -1
}

function spansUnitInterval (coords: number[]): boolean {
  return coords.length >= 2 &&
    Math.abs(coords[0]!) <= EPS &&
    Math.abs(coords[coords.length - 1]! - 1) <= EPS
}

/**
 * Block.isShapeFullBlock: true iff the shape's voxel occupancy equals the full
 * unit cube (Shapes.joinIsNotEmpty(block(), shape, NOT_SAME) is false).
 */
function shapeIsFullBlock (shapes: number[][]): boolean {
  const boxes = getBoxes(shapes)
  if (!boxes) return false
  const xs = uniqueSorted(boxes.flatMap(b => [b[0], b[3]]))
  const ys = uniqueSorted(boxes.flatMap(b => [b[1], b[4]]))
  const zs = uniqueSorted(boxes.flatMap(b => [b[2], b[5]]))
  if (!spansUnitInterval(xs) || !spansUnitInterval(ys) || !spansUnitInterval(zs)) return false

  const nx = xs.length - 1
  const ny = ys.length - 1
  const nz = zs.length - 1
  const grid = new Uint8Array(nx * ny * nz)
  for (const box of boxes) {
    const ix1 = coordIndex(xs, box[0])
    const iy1 = coordIndex(ys, box[1])
    const iz1 = coordIndex(zs, box[2])
    const ix2 = coordIndex(xs, box[3])
    const iy2 = coordIndex(ys, box[4])
    const iz2 = coordIndex(zs, box[5])
    if (ix1 < 0 || iy1 < 0 || iz1 < 0 || ix2 < 0 || iy2 < 0 || iz2 < 0) return false
    for (let iy = iy1; iy < iy2; iy++) {
      for (let iz = iz1; iz < iz2; iz++) {
        const rowBase = (iy * nz + iz) * nx
        for (let ix = ix1; ix < ix2; ix++) grid[rowBase + ix] = 1
      }
    }
  }
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] !== 1) return false
  }
  return true
}

/**
 * Block.isFaceFull(shape, Direction.UP) on the block support shape:
 * VoxelShape#getFaceShape(UP) followed by Block.isShapeFullBlock. The slice is
 * taken at the block's top plane (coordinate <= 0.9999999), and must cover the
 * full 1x1 x/z face.
 */
function shapeFaceFullUp (shapes: number[][]): boolean {
  const boxes = getBoxes(shapes)
  if (!boxes) return false
  const xs = uniqueSorted(boxes.flatMap(b => [b[0], b[3]]))
  const ys = uniqueSorted(boxes.flatMap(b => [b[1], b[4]]))
  const zs = uniqueSorted(boxes.flatMap(b => [b[2], b[5]]))
  if (!spansUnitInterval(xs) || !spansUnitInterval(zs) || ys.length < 2) return false

  let sliceIndex = -1
  for (let i = 0; i < ys.length; i++) {
    if (ys[i]! <= FACE_SEARCH_POSITION) sliceIndex = i
    else break
  }
  if (sliceIndex < 0 || sliceIndex >= ys.length - 1) return false
  const sliceY0 = ys[sliceIndex]!
  const sliceY1 = ys[sliceIndex + 1]!

  const nx = xs.length - 1
  const nz = zs.length - 1
  const covered = new Uint8Array(nx * nz)
  for (const box of boxes) {
    if (!(box[1] <= sliceY0 + EPS && box[4] >= sliceY1 - EPS)) continue
    const ix1 = coordIndex(xs, box[0])
    const iz1 = coordIndex(zs, box[2])
    const ix2 = coordIndex(xs, box[3])
    const iz2 = coordIndex(zs, box[5])
    if (ix1 < 0 || iz1 < 0 || ix2 < 0 || iz2 < 0) return false
    for (let iz = iz1; iz < iz2; iz++) {
      for (let ix = ix1; ix < ix2; ix++) covered[ix * nz + iz] = 1
    }
  }
  for (let i = 0; i < covered.length; i++) {
    if (covered[i] !== 1) return false
  }
  return true
}

const shapeFullCache = new WeakMap<BlockState, boolean>()

function isShapeFullBlockState (state: BlockState): boolean {
  const cached = shapeFullCache.get(state)
  if (cached !== undefined) return cached
  const result = shapeIsFullBlock(state.getShapes())
  shapeFullCache.set(state, result)
  return result
}

/** Block.isShapeFullBlock on the state's collision shape (cached). */
export function isCollisionShapeFullBlock (state: BlockState): boolean {
  return isShapeFullBlockState(state)
}

// ---------------------------------------------------------------------------
// Fluid predicates
// ---------------------------------------------------------------------------

export function isWater (state: BlockState): boolean {
  return state.getFluidState().isWater()
}

export function isLava (state: BlockState): boolean {
  return state.getFluidState().isLava()
}

export function isAir (state: BlockState): boolean {
  return state.isAir()
}

/**
 * FlowingFluid#getAmount(fluidState) != 8: true for water/lava levels 1-7
 * (amounts 7..1). Level 0 is the source (amount 8), and levels 8-15 are the
 * falling fluid state (LiquidBlock maps Math.min(level, 8), amount 8).
 * Waterlogged blocks and water plants are always source blocks.
 */
export function fluidAmount (state: BlockState): number {
  if (state.getFluidState().isEmpty()) return 0
  const name = state.getName()
  if (name === 'water' || name === 'lava') {
    const level = Number(state.getValue('level') ?? 0)
    if (level <= 0 || level >= 8) return 8
    return 8 - level
  }
  // waterlogged blocks and water plants hold amount-8 source fluid
  return 8
}

export function possiblyFlowing (state: BlockState): boolean {
  return !state.getFluidState().isEmpty() && fluidAmount(state) !== 8
}

/** FluidState#isSource(): source water/lava (level 0) or source-held water blocks/plants. */
export function isFluidSource (state: BlockState): boolean {
  if (state.getFluidState().isEmpty()) return false
  const name = state.getName()
  if (name === 'water' || name === 'lava') {
    return Number(state.getValue('level') ?? 0) === 0
  }
  return true
}

// ---------------------------------------------------------------------------
// MovementHelper state predicates
// ---------------------------------------------------------------------------

const waterloggedSolidTopCache = new WeakMap<BlockState, boolean>()

/**
 * MovementHelper.isWaterloggedSolidTop uses
 * state.isFaceSturdy(EmptyBlockGetter.INSTANCE, BlockPos.ZERO, Direction.UP),
 * which tests the block support shape (BlockState#getBlockSupportShape),
 * not the collision shape. BlockBehaviour's default support shape delegates
 * to getCollisionShape(..., CollisionContext.empty()); blocks overriding it
 * or whose empty-context collision shape differs are handled here.
 */
export function isWaterloggedSolidTop (state: BlockState): boolean {
  const cached = waterloggedSolidTopCache.get(state)
  if (cached !== undefined) return cached
  const result = state.hasProperty('waterlogged') &&
    state.getValue('waterlogged') === true &&
    supportShapeFaceFullUp(state)
  waterloggedSolidTopCache.set(state, result)
  return result
}

function supportShapeFaceFullUp (state: BlockState): boolean {
  const name = state.getName()
  // LeavesBlock#getBlockSupportShape returns Shapes.empty().
  if (name.endsWith('_leaves')) return false
  // ScaffoldingBlock#getCollisionShape(..., CollisionContext.empty()) returns
  // Shapes.empty() (its frame shape only applies when a context is above it).
  if (name === 'scaffolding') return false
  // Other getBlockSupportShape overrides either are not waterloggable
  // (mud, soul_sand, fence_gate, shulker_box, snow, chorus_flower) or yield
  // non-full shapes (hanging signs).
  return shapeFaceFullUp(state.getShapes())
}

const normalCubeCache = new WeakMap<BlockState, boolean>()

export function isBlockNormalCube (state: BlockState): boolean {
  const cached = normalCubeCache.get(state)
  if (cached !== undefined) return cached
  let result = false
  const name = state.getName()
  if (
    name !== 'bamboo' &&
    name !== 'moving_piston' &&
    name !== 'scaffolding' &&
    !isShulkerBoxBlock(name) &&
    name !== 'pointed_dripstone' &&
    !isAmethystClusterBlock(name)
  ) {
    result = isShapeFullBlockState(state)
  }
  normalCubeCache.set(state, result)
  return result
}

export function avoidWalkingInto (state: BlockState, allowWalkOnMagmaBlocks = false): boolean {
  const name = state.getName()
  return !state.getFluidState().isEmpty() ||
    (name === 'magma_block' && !allowWalkOnMagmaBlocks) ||
    name === 'cactus' ||
    name === 'sweet_berry_bush' ||
    name === 'wither_rose' ||
    isBaseFireBlock(state) ||
    name === 'end_portal' ||
    name === 'cobweb' ||
    name === 'bubble_column'
}

export function isBottomSlab (state: BlockState): boolean {
  return state.getName().endsWith('_slab') && state.getValue('type') === 'bottom'
}

/**
 * ChunkPacker#getPathingBlockType's AIR classification:
 * block instanceof AirBlock || TallGrassBlock || DoublePlantBlock || FlowerBlock.
 */
export function isAirOrPlant (state: BlockState): boolean {
  const name = state.getName()
  return isAir(state) ||
    TALL_GRASS_BLOCKS.has(name) ||
    DOUBLE_PLANT_BLOCKS.has(name) ||
    FLOWER_BLOCKS.has(name)
}

/**
 * Vanilla 1.21.4 BlockState#isPathfindable(PathComputationType.LAND)
 * for the block-state-only path. Default implementation is
 * !Block.isShapeFullBlock(collisionShape); classes that override it to false
 * (or to a property check) are listed here.
 */
export function isPathfindableLand (state: BlockState): boolean {
  const name = state.getName()

  // PowderSnowBlock overrides isPathfindable to always true.
  if (name === 'powder_snow') return true
  // LiquidBlock: !fluid.is(FluidTags.LAVA).
  if (name === 'water') return true
  if (name === 'lava') return false

  if (name.endsWith('_door')) return state.getValue('open') === true
  if (name.endsWith('_fence_gate')) return state.getValue('open') === true
  if (name.endsWith('_trapdoor')) return state.getValue('open') === true
  if (name === 'snow') return Number(state.getValue('layers')) < 5

  if (
    name.endsWith('_slab') ||
    name.endsWith('_stairs') ||
    name.endsWith('_fence') ||
    name.endsWith('_wall') ||
    name.endsWith('_pane') ||
    name === 'iron_bars' ||
    isCauldronBlockName(name) ||
    name.endsWith('_bed') ||
    name.endsWith('candle_cake') ||
    name.endsWith('_wall_hanging_sign') ||
    name === 'flower_pot' || name.startsWith('potted_') ||
    name === 'anvil' || name === 'chipped_anvil' || name === 'damaged_anvil' ||
    isAzaleaBlock(name) ||
    name === 'bamboo' || name === 'bell' || name === 'brewing_stand' ||
    name === 'cactus' || name === 'cake' ||
    name === 'campfire' || name === 'soul_campfire' ||
    name === 'chain' || name === 'chest' || name === 'trapped_chest' ||
    name === 'chorus_plant' || name === 'cocoa' || name === 'composter' ||
    name === 'conduit' || name === 'decorated_pot' || name === 'dirt_path' ||
    name === 'dragon_egg' || name === 'enchanting_table' ||
    name === 'end_portal_frame' || name === 'ender_chest' ||
    name === 'farmland' || name === 'grindstone' || name === 'heavy_core' ||
    name === 'hopper' || name === 'lantern' || name === 'soul_lantern' ||
    name === 'lectern' || name === 'mud' || name === 'pointed_dripstone' ||
    name === 'respawn_anchor' || name === 'end_rod' || name === 'lightning_rod' ||
    name === 'sculk_sensor' || name === 'calibrated_sculk_sensor' ||
    name === 'sea_pickle' || name === 'sniffer_egg' || name === 'soul_sand' ||
    name === 'stonecutter' || name === 'moving_piston' || name === 'piston' ||
    name === 'sticky_piston' || name === 'piston_head' ||
    SKULL_BLOCKS.has(name)
  ) {
    return false
  }

  return !isShapeFullBlockState(state)
}

const canWalkThroughCache = new WeakMap<BlockState, boolean>()

export function canWalkThrough (state: BlockState): boolean {
  const cached = canWalkThroughCache.get(state)
  if (cached !== undefined) return cached
  const result = computeCanWalkThrough(state)
  canWalkThroughCache.set(state, result)
  return result
}

function computeCanWalkThrough (state: BlockState): boolean {
  const name = state.getName()
  if (state.isAir()) return true
  if (
    isBaseFireBlock(state) ||
    name === 'cobweb' ||
    name === 'end_portal' ||
    name === 'cocoa' ||
    SKULL_BLOCKS.has(name) ||
    name === 'bubble_column' ||
    isShulkerBoxBlock(name) ||
    name.endsWith('_slab') ||
    name.endsWith('_trapdoor') ||
    name === 'honey_block' ||
    name === 'end_rod' ||
    name === 'sweet_berry_bush' ||
    name === 'wither_rose' ||
    name === 'pointed_dripstone' ||
    isAmethystClusterBlock(name) ||
    isAzaleaBlock(name) ||
    name === 'big_dripleaf' ||
    name === 'powder_snow' ||
    name === 'tripwire' // default blocksToAvoid = [TRIPWIRE]
  ) {
    return false
  }
  if (name.endsWith('_door')) return name !== 'iron_door'
  if (name.endsWith('_fence_gate')) return true
  // Upstream returns MAYBE and checks support below; state-only fallback is true.
  if (isCarpetBlock(name)) return true
  // Upstream returns MAYBE for layers < 5 and checks layers >= 3 + support below.
  if (name === 'snow') return Number(state.getValue('layers') ?? 1) < 3

  const fluid = state.getFluidState()
  if (!fluid.isEmpty()) {
    if (possiblyFlowing(state)) return false
    return fluid.isWater()
  }
  if (isCauldronBlockName(name)) return false
  return isPathfindableLand(state)
}

const canWalkOnCache = new WeakMap<BlockState, boolean>()

export function canWalkOn (state: BlockState): boolean {
  const cached = canWalkOnCache.get(state)
  if (cached !== undefined) return cached
  const result = computeCanWalkOn(state)
  canWalkOnCache.set(state, result)
  return result
}

function computeCanWalkOn (state: BlockState): boolean {
  const name = state.getName()
  if (
    isBlockNormalCube(state) &&
    name !== 'magma_block' && // allowWalkOnMagmaBlocks defaults to false
    name !== 'bubble_column' &&
    name !== 'honey_block'
  ) {
    return true
  }
  if (isAzaleaBlock(name)) return true
  if (name === 'ladder') return true // allowVines defaults to false
  if (name === 'farmland' || name === 'dirt_path' || name === 'soul_sand') return true
  if (name === 'ender_chest' || name === 'chest' || name === 'trapped_chest') return true
  if (name === 'glass' || name.endsWith(STAINED_GLASS_SUFFIX)) return true
  if (name.endsWith('_stairs')) return true
  // Upstream returns MAYBE here and inspects the block above; conservative state-only false.
  if (isWater(state) && !isWaterloggedSolidTop(state) && !name.endsWith('_slab')) return false
  // allowWalkOnBottomSlab defaults to true, so every SlabBlock state is walk-on-able.
  if (name.endsWith('_slab')) return true
  return false
}

const fullyPassableCache = new WeakMap<BlockState, boolean>()

export function fullyPassable (state: BlockState): boolean {
  const cached = fullyPassableCache.get(state)
  if (cached !== undefined) return cached
  const result = computeFullyPassable(state)
  fullyPassableCache.set(state, result)
  return result
}

function computeFullyPassable (state: BlockState): boolean {
  if (state.isAir()) return true
  const name = state.getName()
  if (
    isBaseFireBlock(state) ||
    name === 'tripwire' ||
    name === 'cobweb' ||
    name === 'vine' ||
    name === 'ladder' ||
    name === 'cocoa' ||
    isAzaleaBlock(name) ||
    name.endsWith('_door') ||
    name.endsWith('_fence_gate') ||
    name === 'snow' ||
    !state.getFluidState().isEmpty() ||
    name.endsWith('_trapdoor') ||
    name === 'end_portal' ||
    SKULL_BLOCKS.has(name) ||
    name === 'honey_block' ||
    name === 'sweet_berry_bush' ||
    name === 'wither_rose' ||
    name === 'big_dripleaf' ||
    isAmethystClusterBlock(name) ||
    isShulkerBoxBlock(name)
  ) {
    return false
  }
  return isPathfindableLand(state)
}

/**
 * Single-state port of ChunkPacker#getPathingBlockType. The neighbour/edge
 * flow checks for water require chunk context and are left for ChunkPacker
 * (Task 7).
 */
const pathingBlockTypeCache = new WeakMap<BlockState, PathingBlockType>()

export function getPathingBlockType (state: BlockState): PathingBlockType {
  const cached = pathingBlockTypeCache.get(state)
  if (cached !== undefined) return cached
  const result = computePathingBlockType(state)
  pathingBlockTypeCache.set(state, result)
  return result
}

function computePathingBlockType (state: BlockState): PathingBlockType {
  if (isWater(state)) {
    if (possiblyFlowing(state)) return PathingBlockType.AVOID
    return PathingBlockType.WATER
  }
  if (avoidWalkingInto(state) || isBottomSlab(state)) {
    return PathingBlockType.AVOID
  }
  if (isAirOrPlant(state)) {
    return PathingBlockType.AIR
  }
  return PathingBlockType.SOLID
}
