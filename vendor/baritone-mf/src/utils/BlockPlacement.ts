// Ported from Baritone (LGPL-3.0): Minecraft 1.21.4 BlockItem#getStateForPlacement /
// BlockState#canSurvive behaviour needed by BuilderProcess, InventoryBehavior and
// InventoryHelper.
//
// TS adaptations:
// - Minecraft Level/BlockPlaceContext are replaced by WorldLike/PlayerLike/ItemLike and a
//   BlockPlaceContext class mirroring net.minecraft.world.item.context.BlockPlaceContext.
// - Block collision/support shapes come from prismarine-block's state shapes (static shapes),
//   matching the rest of this port (BlockClip, PlacementPlausible, VecUtils).
// - Level#hasNeighborSignal has no mineflayer equivalent. WorldLike may optionally expose
//   hasNeighborSignal(pos); otherwise this helper reads the loaded neighbouring block states
//   for the standard signal sources (see hasNeighborSignal below).
// - Item -> BlockItem mapping is the exact 1.21.4 Items registry table extracted from the
//   1.21.4 server jar: every item sharing a block registry name is a BlockItem except "wheat"
//   (a plain Item), plus the 13 ItemNameBlockItem aliases below.

import type { WorldLike } from '../api/utils/WorldLike'
import type { ItemLike, PlayerLike } from '../api/utils/PlayerLike'
import { Direction } from '../api/utils/Direction'
import { BlockPos } from '../api/utils/BlockPos'
import type { InteractionHand } from '../api/utils/IPlayerController'
import type { BlockHitResult } from '../api/utils/HitResult'
import { BlockState, type BlockDef } from './BlockState'
import { getBlockDefForName, normalizeBlockName, registry } from './BlockRegistry'
import { isCollisionShapeFullBlock, isFluidSource } from './BlockSemantics'
import { MovementHelper } from '../pathing/movement/MovementHelper'

const EPS = 1e-7
const DEG_TO_RAD = Math.PI / 180

// Item names that differ from the block they place (1.21.4 Items.java ItemNameBlockItem entries).
const BLOCK_ITEM_ALIASES: ReadonlyMap<string, string> = new Map([
  ['redstone', 'redstone_wire'],
  ['string', 'tripwire'],
  ['wheat_seeds', 'wheat'],
  ['cocoa_beans', 'cocoa'],
  ['pumpkin_seeds', 'pumpkin_stem'],
  ['melon_seeds', 'melon_stem'],
  ['carrot', 'carrots'],
  ['potato', 'potatoes'],
  ['torchflower_seeds', 'torchflower_crop'],
  ['pitcher_pod', 'pitcher_crop'],
  ['beetroot_seeds', 'beetroots'],
  ['sweet_berries', 'sweet_berry_bush'],
  ['glow_berries', 'cave_vines']
])

// Items whose registry name also exists as a block name, but which are not BlockItems.
const NON_BLOCK_ITEM_BLOCK_NAME_COLLISIONS = new Set(['wheat'])

interface RegistryBlockNames {
  blocksByName: Record<string, unknown>
}

function hasRegistryBlock (name: string): boolean {
  const data = registry as unknown as RegistryBlockNames
  return Object.prototype.hasOwnProperty.call(data.blocksByName, name)
}

/**
 * The BlockItem's Block for an ItemLike/name, or null when the item is not a BlockItem.
 * Mirrors `stack.getItem() instanceof BlockItem ? ((BlockItem) item).getBlock() : null`.
 */
export function blockForBlockItem (item: ItemLike | string): BlockDef | null {
  const raw = typeof item === 'string' ? item : item.name ?? ''
  const name = normalizeBlockName(raw)
  if (name.length === 0 || NON_BLOCK_ITEM_BLOCK_NAME_COLLISIONS.has(name)) {
    return null
  }
  const blockName = BLOCK_ITEM_ALIASES.get(name) ?? name
  if (!hasRegistryBlock(blockName)) {
    return null
  }
  return getBlockDefForName(blockName)
}

export function isBlockItem (item: ItemLike | string): boolean {
  return blockForBlockItem(item) !== null
}

const DIRT_TAG = new Set([
  'dirt', 'grass_block', 'podzol', 'coarse_dirt', 'mycelium', 'rooted_dirt',
  'moss_block', 'pale_moss_block', 'mud', 'muddy_mangrove_roots'
])
const SAND_TAG = new Set(['sand', 'red_sand', 'suspicious_sand'])
const TERRACOTTA_TAG = new Set([
  'terracotta', 'white_terracotta', 'orange_terracotta', 'magenta_terracotta',
  'light_blue_terracotta', 'yellow_terracotta', 'lime_terracotta', 'pink_terracotta',
  'gray_terracotta', 'light_gray_terracotta', 'cyan_terracotta', 'purple_terracotta',
  'blue_terracotta', 'brown_terracotta', 'green_terracotta', 'red_terracotta',
  'black_terracotta'
])
const SMALL_DRIPLEAF_PLACEABLE = new Set(['clay', 'moss_block'])
const JUNGLE_LOGS = new Set([
  'jungle_log', 'jungle_wood', 'stripped_jungle_log', 'stripped_jungle_wood'
])
const BAMBOO_PLANTABLE_ON = new Set([
  ...SAND_TAG, ...DIRT_TAG, 'bamboo', 'bamboo_sapling', 'gravel', 'suspicious_gravel'
])
const FARMLAND = 'farmland'

function isDirtTaggable (name: string): boolean {
  return DIRT_TAG.has(name)
}

function isSandTaggable (name: string): boolean {
  return SAND_TAG.has(name)
}

function isAzaleaPlaceableOn (name: string): boolean {
  return isDirtTaggable(name) || isSandTaggable(name) || TERRACOTTA_TAG.has(name) ||
    name === 'snow_block' || name === 'powder_snow'
}

function isBigDripleafPlaceableOn (name: string): boolean {
  return SMALL_DRIPLEAF_PLACEABLE.has(name) || isDirtTaggable(name) || name === FARMLAND
}

function isFenceGateName (name: string): boolean {
  return name.endsWith('_fence_gate')
}

function isFenceName (name: string): boolean {
  return name.endsWith('_fence')
}

function isWoodenFenceName (name: string): boolean {
  return isFenceName(name) && name !== 'nether_brick_fence'
}

function isPaneName (name: string): boolean {
  return name.endsWith('_pane') || name === 'iron_bars'
}

function isWallBlockName (name: string): boolean {
  return name.endsWith('_wall')
}

/**
 * Vanilla MultifaceBlock subclasses: GlowLichenBlock (glow_lichen), SculkVeinBlock (sculk_vein)
 * and MultifaceBlock itself for resin_clump (Blocks.<clinit> `new dop(...)`).
 */
function isMultifaceBlockName (name: string): boolean {
  return name === 'glow_lichen' || name === 'sculk_vein' || name === 'resin_clump'
}

function isLeavesName (name: string): boolean {
  return name.endsWith('_leaves')
}

/**
 * Block#isExceptionForConnection (1.21.4 djn.k):
 * LeavesBlock || barrier || carved_pumpkin || jack_o_lantern || melon || pumpkin || shulker boxes.
 */
function isExceptionForConnection (state: BlockState): boolean {
  const name = state.getBlock().name
  return isLeavesName(name) ||
    name === 'barrier' ||
    name === 'carved_pumpkin' ||
    name === 'jack_o_lantern' ||
    name === 'melon' ||
    name === 'pumpkin' ||
    name === 'shulker_box' ||
    name.endsWith('_shulker_box')
}

function isStairsName (name: string): boolean {
  return name.endsWith('_stairs')
}

function isSlabName (name: string): boolean {
  return name.endsWith('_slab')
}

function isTrapdoorName (name: string): boolean {
  return name.endsWith('_trapdoor')
}

function isDoorName (name: string): boolean {
  return name.endsWith('_door')
}

function isBedName (name: string): boolean {
  return name.endsWith('_bed')
}

function isWallTorchName (name: string): boolean {
  return name === 'wall_torch' || name.endsWith('_wall_torch')
}

function isTorchName (name: string): boolean {
  return name === 'torch' || name === 'soul_torch' || name === 'redstone_torch' ||
    isWallTorchName(name)
}

function isWallSignName (name: string): boolean {
  return name.endsWith('_wall_sign')
}

function isWallHangingSignName (name: string): boolean {
  return name.endsWith('_wall_hanging_sign')
}

function isWallBannerName (name: string): boolean {
  return name.endsWith('_wall_banner')
}

function isWallSkullName (name: string): boolean {
  return name.endsWith('_wall_skull') || name.endsWith('_wall_head')
}

function isSkullName (name: string): boolean {
  return name.endsWith('_skull') || name.endsWith('_head')
}

function isCropName (name: string): boolean {
  return name === 'wheat' || name === 'carrots' || name === 'potatoes' || name === 'beetroots' ||
    name === 'melon_stem' || name === 'pumpkin_stem' || name === 'torchflower_crop' ||
    name === 'pitcher_crop' || name === 'attached_melon_stem' || name === 'attached_pumpkin_stem'
}

function isFlowerPotBlock (name: string): boolean {
  return name === 'flower_pot' || name.startsWith('potted_')
}

function isBaseStoneOverworld (name: string): boolean {
  return name === 'stone' || name === 'granite' || name === 'diorite' || name === 'andesite' ||
    name === 'deepslate' || name === 'tuff' || name === 'dripstone_block' || name === 'calcite'
}

function defaultStateOf (name: string): BlockState {
  return BlockState.fromName(name)
}

function withProps (name: string, props: Record<string, string | number | boolean>): BlockState {
  return BlockState.fromName(name, props)
}

function arePositionsEqual (a: BlockPos, b: BlockPos): boolean {
  return a.getX() === b.getX() && a.getY() === b.getY() && a.getZ() === b.getZ()
}

// ---------------------------------------------------------------------------
// Support geometry helpers
// ---------------------------------------------------------------------------

type Box = readonly [number, number, number, number, number, number]
type Rect = readonly [number, number, number, number] // u1, v1, u2, v2

function supportShapes (state: BlockState): number[][] {
  if (state.isAir()) return []
  const name = state.getName()
  // BlockBehaviour.BlockStateBase#getBlockSupportShape overrides: LeavesBlock returns empty,
  // ScaffoldingBlock's empty-context collision shape is empty (see BlockSemantics).
  if (isLeavesName(name) || name === 'scaffolding') return []
  return state.getShapes()
}

function toBox (raw: number[]): Box | null {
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

/** Projects boxes touching the given face plane into a 2D tangent-plane rectangle. */
function faceProjections (shapes: readonly number[][], dir: Direction): Rect[] {
  const projections: Rect[] = []
  for (const raw of shapes) {
    const box = toBox(raw)
    if (box === null) continue
    const [x1, y1, z1, x2, y2, z2] = box
    if (dir === Direction.UP) {
      if (y2 >= 1 - EPS) projections.push([x1, z1, x2, z2])
    } else if (dir === Direction.DOWN) {
      if (y1 <= EPS) projections.push([x1, z1, x2, z2])
    } else if (dir === Direction.NORTH) {
      if (z1 <= EPS) projections.push([x1, y1, x2, y2])
    } else if (dir === Direction.SOUTH) {
      if (z2 >= 1 - EPS) projections.push([x1, y1, x2, y2])
    } else if (dir === Direction.WEST) {
      if (x1 <= EPS) projections.push([z1, y1, z2, y2])
    } else {
      if (x2 >= 1 - EPS) projections.push([z1, y1, z2, y2])
    }
  }
  return projections
}

function rectCovered (rects: readonly Rect[], target: Rect): boolean {
  const [tu1, tv1, tu2, tv2] = target
  if (tu2 - tu1 <= EPS || tv2 - tv1 <= EPS) return false
  if (rects.length === 0) return false
  const us = new Set<number>([tu1, tu2])
  const vs = new Set<number>([tv1, tv2])
  for (const [u1, v1, u2, v2] of rects) {
    us.add(Math.min(tu2, Math.max(tu1, u1)))
    us.add(Math.min(tu2, Math.max(tu1, u2)))
    vs.add(Math.min(tv2, Math.max(tv1, v1)))
    vs.add(Math.min(tv2, Math.max(tv1, v2)))
  }
  const uSorted = [...us].sort((a, b) => a - b)
  const vSorted = [...vs].sort((a, b) => a - b)
  for (let i = 0; i < uSorted.length - 1; i++) {
    const u0 = uSorted[i]!
    const u1 = uSorted[i + 1]!
    if (u1 - u0 <= EPS) continue
    const umid = (u0 + u1) / 2
    for (let j = 0; j < vSorted.length - 1; j++) {
      const v0 = vSorted[j]!
      const v1 = vSorted[j + 1]!
      if (v1 - v0 <= EPS) continue
      const vmid = (v0 + v1) / 2
      let covered = false
      for (const [ru1, rv1, ru2, rv2] of rects) {
        if (umid >= ru1 - EPS && umid <= ru2 + EPS && vmid >= rv1 - EPS && vmid <= rv2 + EPS) {
          covered = true
          break
        }
      }
      if (!covered) return false
    }
  }
  return true
}

type SupportType = 'full' | 'center' | 'rigid'
const FULL_FACE: Rect = [0, 0, 1, 1]
const CENTER_FACE: Rect = [7 / 16, 7 / 16, 9 / 16, 9 / 16]
const RIGID_FACE: Rect = [2 / 16, 2 / 16, 14 / 16, 14 / 16]

function isFaceSturdy (state: BlockState, dir: Direction, type: SupportType = 'full'): boolean {
  if (state.isAir()) return false
  const projections = faceProjections(supportShapes(state), dir)
  const target = type === 'full' ? FULL_FACE : type === 'center' ? CENTER_FACE : RIGID_FACE
  return rectCovered(projections, target)
}

function isFaceSturdyAt (world: WorldLike, pos: BlockPos, dir: Direction, type: SupportType = 'full'): boolean {
  return isFaceSturdy(world.getBlockState(pos), dir, type)
}

function canSupportCenter (world: WorldLike, pos: BlockPos, dir: Direction): boolean {
  const state = world.getBlockState(pos)
  if (dir === Direction.DOWN && isFenceGateName(state.getName())) {
    return false
  }
  return isFaceSturdy(state, dir, 'center')
}

function canSupportRigidBlock (world: WorldLike, pos: BlockPos): boolean {
  return isFaceSturdy(world.getBlockState(pos), Direction.UP, 'rigid')
}

/** Support face check used by wall attachments: support is at pos.relative(dir), facing -dir. */
function canAttachTo (world: WorldLike, pos: BlockPos, dir: Direction, type: SupportType = 'full'): boolean {
  const supportPos = pos.relative(dir)
  return isFaceSturdyAt(world, supportPos, dir.getOpposite(), type)
}

/** Block.isFaceFull(shape, dir): the face-touching slice of the shape covers the whole face. */
function isShapeFaceFull (shapes: readonly number[][], dir: Direction): boolean {
  return rectCovered(faceProjections(shapes, dir), FULL_FACE)
}

/** Block.isFaceFull(state.getCollisionShape(...), dir). */
function isCollisionFaceFull (state: BlockState, dir: Direction): boolean {
  const shapes = state.getShapes()
  return shapes.length > 0 && isShapeFaceFull(shapes, dir)
}

/**
 * MultifaceBlock/VineBlock support check: Block.isFaceFull of either getBlockSupportShape or
 * getCollisionShape (dop.a(level, dir, pos, state)).
 */
function isSupportOrCollisionFaceFull (state: BlockState, dir: Direction): boolean {
  const support = supportShapes(state)
  if (support.length > 0 && isShapeFaceFull(support, dir)) return true
  const collision = state.getShapes()
  return collision.length > 0 && isShapeFaceFull(collision, dir)
}

function isSolidRender (world: WorldLike, pos: BlockPos): boolean {
  const state = world.getBlockState(pos)
  if (state.isAir()) return false
  const name = state.getName()
  if (isLeavesName(name) || name === 'glass' || name.includes('_stained_glass') ||
    name === 'barrier' || name === 'light') {
    return false
  }
  return isCollisionShapeFullBlock(state)
}

/** FluidState#getType() == Fluids.WATER: includes flowing water levels 1-7. */
function isWaterFluid (state: BlockState): boolean {
  return state.getFluidState().isWater()
}

function isWaterSourceFluid (state: BlockState): boolean {
  return state.getFluidState().isWater() && isFluidSource(state)
}

interface SignalWorld extends WorldLike {
  hasNeighborSignal?(pos: BlockPos): boolean
}

function isSignalSourceState (state: BlockState): boolean {
  const name = state.getName()
  if (name === 'redstone_block') return true
  if (name === 'redstone_torch' || name === 'redstone_wall_torch') {
    return state.getValue('lit') === true
  }
  if (name === 'lever' || name.endsWith('_button')) {
    return state.getValue('powered') === true
  }
  if (name === 'repeater' || name === 'comparator') {
    return state.getValue('powered') === true
  }
  if (name === 'redstone_wire') {
    return Number(state.getValue('power') ?? 0) > 0
  }
  if (name === 'powered_rail' || name === 'detector_rail' || name === 'activator_rail') {
    return state.getValue('powered') === true
  }
  return false
}

// Blocks whose 1.21.4 BlockBehaviour.Properties set isRedstoneConductor to a constant false
// (the djp.a()/djp.a(drf)/djp.b(String, DyeColor) helpers and the direct registrations).
// Leaves, stained glass, copper grates, and copper bulbs are name families; the rest are
// individual block names from Blocks.<clinit>.
const REDSTONE_NON_CONDUCTORS: ReadonlySet<string> = new Set([
  'glass', 'tinted_glass', 'piston', 'sticky_piston', 'moving_piston', 'tnt', 'ice',
  'frosted_ice', 'glowstone', 'beacon', 'redstone_block', 'sea_lantern',
  'chorus_flower', 'observer', 'bamboo', 'scaffolding', 'powder_snow', 'pointed_dripstone',
  // Blocks.<clinit> registers trial_spawner and vault with isRedstoneConductor(Blocks::never)
  'trial_spawner', 'vault'
])

// Blocks.<clinit> registers soul_sand and mud with isRedstoneConductor(Blocks::always): they
// conduct even though their collision shape is not a full block.
const REDSTONE_ALWAYS_CONDUCTORS: ReadonlySet<string> = new Set([
  'soul_sand', 'mud'
])

/** BlockState#isRedstoneConductor: default isCollisionShapeFullBlock with the properties overrides. */
function isRedstoneConductor (state: BlockState): boolean {
  const name = state.getName()
  if (REDSTONE_ALWAYS_CONDUCTORS.has(name)) return true
  if (!isCollisionShapeFullBlock(state)) return false
  if (isLeavesName(name) || name.endsWith('_stained_glass') ||
    name === 'copper_grate' || name.endsWith('_copper_grate') ||
    name === 'copper_bulb' || name.endsWith('_copper_bulb')) {
    return false
  }
  return !REDSTONE_NON_CONDUCTORS.has(name)
}

/**
 * BlockState#isSignalSource (Block#isSignalSource overrides in 1.21.4): every state of these
 * block classes returns true, independent of powered/lit state.
 */
function isSignalSourceCapability (state: BlockState): boolean {
  const name = state.getName()
  if (name === 'daylight_detector' || name === 'detector_rail' || name === 'repeater' ||
    name === 'comparator' || name === 'jukebox' || name === 'lectern' || name === 'lever' ||
    name === 'lightning_rod' || name === 'observer' || name === 'redstone_block' ||
    name === 'redstone_wire' || name === 'redstone_torch' || name === 'redstone_wall_torch' ||
    name === 'sculk_sensor' || name === 'calibrated_sculk_sensor' || name === 'target' ||
    name === 'trapped_chest' || name === 'tripwire_hook') {
    return true
  }
  return name.endsWith('_button') || name.endsWith('_pressure_plate')
}

/**
 * RedStoneWireBlock#shouldConnectTo(BlockState, Direction): wire connects to wire, repeaters
 * along their facing axis, observers facing the wire, and all signal-source blocks.
 */
function redstoneWireShouldConnectTo (state: BlockState, direction: Direction | null): boolean {
  const name = state.getName()
  if (name === 'redstone_wire') return true
  if (name === 'repeater') {
    const facing = Direction.byName(String(state.getValue('facing')))
    return facing !== null && direction !== null &&
      (facing === direction || facing.getOpposite() === direction)
  }
  if (name === 'observer') {
    const facing = Direction.byName(String(state.getValue('facing')))
    return facing !== null && direction !== null && facing === direction
  }
  return direction !== null && isSignalSourceCapability(state)
}

function redstoneWireSide (
  world: WorldLike,
  pos: BlockPos,
  dir: Direction,
  canConnectUp: boolean
): 'up' | 'side' | 'none' {
  const neighborPos = pos.relative(dir)
  const neighbor = world.getBlockState(neighborPos)
  if (canConnectUp) {
    const neighborName = neighbor.getBlock().name
    const hasTopSupport = isTrapdoorName(neighborName) ||
      isFaceSturdy(neighbor, Direction.UP, 'full') ||
      neighborName === 'hopper'
    if (hasTopSupport && world.getBlockState(neighborPos.above()).getName() === 'redstone_wire') {
      return isFaceSturdy(neighbor, dir.getOpposite(), 'full') ? 'up' : 'side'
    }
  }
  if (redstoneWireShouldConnectTo(neighbor, dir) ||
    (!isRedstoneConductor(neighbor) &&
      world.getBlockState(neighborPos.below()).getName() === 'redstone_wire')) {
    return 'side'
  }
  return 'none'
}

function redstoneWireState (name: string, context: BlockPlaceContext): BlockState {
  const world = context.getLevel()
  const pos = context.getClickedPos()
  const canConnectUp = !isRedstoneConductor(world.getBlockState(pos.above()))
  const northSide = redstoneWireSide(world, pos, Direction.NORTH, canConnectUp)
  const eastSide = redstoneWireSide(world, pos, Direction.EAST, canConnectUp)
  const southSide = redstoneWireSide(world, pos, Direction.SOUTH, canConnectUp)
  const westSide = redstoneWireSide(world, pos, Direction.WEST, canConnectUp)
  const northConnected = northSide !== 'none'
  const eastConnected = eastSide !== 'none'
  const southConnected = southSide !== 'none'
  const westConnected = westSide !== 'none'
  const noNorthSouth = !northConnected && !southConnected
  const noEastWest = !eastConnected && !westConnected
  let north = northSide
  let east = eastSide
  let south = southSide
  let west = westSide
  if (!westConnected && noNorthSouth) west = 'side'
  if (!eastConnected && noNorthSouth) east = 'side'
  if (!northConnected && noEastWest) north = 'side'
  if (!southConnected && noEastWest) south = 'side'
  return withProps(name, { north, east, south, west, power: 0 })
}

function hasNeighborSignal (world: WorldLike, pos: BlockPos): boolean {
  const hook = (world as SignalWorld).hasNeighborSignal
  if (typeof hook === 'function') {
    return hook.call(world, pos)
  }
  for (const dir of Direction.values()) {
    const neighbor = world.getBlockState(pos.relative(dir))
    if (isSignalSourceState(neighbor)) {
      return true
    }
  }
  return false
}

// ---------------------------------------------------------------------------
// BlockPlaceContext
// ---------------------------------------------------------------------------

/** Direction.getNearest for all 6 directions (net.minecraft.core.Direction#orderedByNearest). */
function orderedByNearest (player: PlayerLike): Direction[] {
  const xRot = player.getXRot() * DEG_TO_RAD
  const yRot = -player.getYRot() * DEG_TO_RAD
  const sinPitch = Math.sin(xRot)
  const cosPitch = Math.cos(xRot)
  const sinYaw = Math.sin(yRot)
  const cosYaw = Math.cos(yRot)
  const east = sinYaw > 0
  const up = sinPitch < 0
  const south = cosYaw > 0
  const f6 = east ? sinYaw : -sinYaw
  const f7 = up ? -sinPitch : sinPitch
  const f8 = south ? cosYaw : -cosYaw
  const f9 = f6 * cosPitch
  const f10 = f8 * cosPitch
  const dirX = east ? Direction.EAST : Direction.WEST
  const dirY = up ? Direction.UP : Direction.DOWN
  const dirZ = south ? Direction.SOUTH : Direction.NORTH
  const order = (a: Direction, b: Direction, c: Direction): Direction[] => [
    a, b, c, c.getOpposite(), b.getOpposite(), a.getOpposite()
  ]
  if (f6 > f8) {
    if (f7 > f9) return order(dirY, dirX, dirZ)
    if (f10 > f7) return order(dirX, dirZ, dirY)
    return order(dirX, dirY, dirZ)
  }
  if (f7 > f10) return order(dirY, dirZ, dirX)
  if (f9 > f7) return order(dirZ, dirX, dirY)
  return order(dirZ, dirY, dirX)
}

function stackIsBlockItemOfState (stack: ItemLike | null, state: BlockState): boolean {
  if (stack === null || stack.isEmpty()) return false
  const block = blockForBlockItem(stack)
  return block !== null && block.id === state.getBlock().id
}

/** Vanilla BlockBehaviour#canBeReplaced(BlockState, BlockPlaceContext) default implementation. */
function defaultCanBeReplaced (state: BlockState, context: BlockPlaceContext): boolean {
  if (!MovementHelper.canBeReplaced(state)) return false
  const stack = context.getItemInHand()
  return stack === null || stack.isEmpty() || !stackIsBlockItemOfState(stack, state)
}

const GROWING_PLANT_HEAD_BY_BODY: ReadonlyMap<string, string> = new Map([
  ['cave_vines_plant', 'cave_vines'],
  ['twisting_vines_plant', 'twisting_vines'],
  ['weeping_vines_plant', 'weeping_vines']
])

function countVineFaces (state: BlockState): number {
  let count = 0
  for (const dir of Direction.values()) {
    if (dir === Direction.DOWN) continue
    if (state.hasProperty(dir.name) && state.getValue(dir.name) === true) count++
  }
  return count
}

/**
 * BlockStateBase#canBeReplaced(BlockPlaceContext) dispatch to the 1.21.4 block overrides:
 * SlabBlock, SnowLayerBlock, PinkPetalsBlock, CandleBlock, SeaPickleBlock, TurtleEggBlock,
 * ScaffoldingBlock, MultifaceBlock, VineBlock, PitcherCropBlock, GrowingPlantBodyBlock and the
 * BlockBehaviour default (replaceable property + not placing the same item).
 */
function blockCanBeReplacedWithContext (state: BlockState, context: BlockPlaceContext): boolean {
  const name = state.getName()
  const stack = context.getItemInHand()
  const sameItem = stackIsBlockItemOfState(stack, state)
  if (isSlabName(name)) {
    // SlabBlock#canBeReplaced
    const type = String(state.getValue('type') ?? 'bottom')
    if (type === 'double' || !sameItem) return false
    if (context.replacingClickedOnBlock()) {
      const clickedTop = context.getClickLocation().y - context.getClickedPos().y > 0.5
      const face = context.getClickedFace()
      if (type === 'bottom') {
        return face === Direction.UP || (clickedTop && face.getAxis().isHorizontal())
      }
      return face === Direction.DOWN || (!clickedTop && face.getAxis().isHorizontal())
    }
    return true
  }
  if (name === 'snow') {
    // SnowLayerBlock#canBeReplaced
    const layers = Number(state.getValue('layers') ?? 1)
    if (sameItem && layers < 8) {
      if (context.replacingClickedOnBlock()) {
        return context.getClickedFace() === Direction.UP
      }
      return true
    }
    return layers === 1
  }
  if (name === 'pink_petals') {
    // PinkPetalsBlock#canBeReplaced
    const amount = Number(state.getValue('flower_amount') ?? 1)
    if (!context.isSecondaryUseActive() && sameItem && amount < 4) return true
    return defaultCanBeReplaced(state, context)
  }
  if (name === 'scaffolding') {
    // ScaffoldingBlock#canBeReplaced: only another scaffolding item may replace it.
    return sameItem
  }
  if (name === 'candle' || name.endsWith('_candle')) {
    // CandleBlock#canBeReplaced
    if (!context.isSecondaryUseActive() && sameItem &&
      Number(state.getValue('candles') ?? 1) < 4) {
      return true
    }
    return defaultCanBeReplaced(state, context)
  }
  if (name === 'sea_pickle') {
    // SeaPickleBlock#canBeReplaced
    if (!context.isSecondaryUseActive() && sameItem &&
      Number(state.getValue('pickles') ?? 1) < 4) {
      return true
    }
    return defaultCanBeReplaced(state, context)
  }
  if (name === 'turtle_egg') {
    // TurtleEggBlock#canBeReplaced
    if (!context.isSecondaryUseActive() && sameItem &&
      Number(state.getValue('eggs') ?? 1) < 4) {
      return true
    }
    return defaultCanBeReplaced(state, context)
  }
  if (isMultifaceBlockName(name)) {
    // MultifaceBlock#canBeReplaced: !holding the same item || any face direction is absent.
    if (!sameItem) return true
    for (const dir of Direction.values()) {
      if (state.hasProperty(dir.name) && state.getValue(dir.name) !== true) return true
    }
    return false
  }
  if (name === 'vine') {
    // VineBlock#canBeReplaced: an existing vine can be extended while some face is absent.
    const existing = context.getLevel().getBlockState(context.getClickedPos())
    if (existing.getBlock().name === 'vine') {
      return countVineFaces(existing) < 5
    }
    return defaultCanBeReplaced(state, context)
  }
  if (name === 'pitcher_crop') {
    // PitcherCropBlock#canBeReplaced always returns false.
    return false
  }
  const headName = GROWING_PLANT_HEAD_BY_BODY.get(name)
  if (headName !== undefined) {
    // GrowingPlantBodyBlock#canBeReplaced
    const superValue = defaultCanBeReplaced(state, context)
    if (superValue && stack !== null && !stack.isEmpty() &&
      blockForBlockItem(stack)?.name === headName) {
      return false
    }
    return superValue
  }
  return defaultCanBeReplaced(state, context)
}

export class BlockPlaceContext {
  readonly world: WorldLike
  readonly player: PlayerLike
  readonly hand: InteractionHand
  readonly itemStack: ItemLike | null
  readonly hitResult: BlockHitResult
  readonly relativePos: BlockPos
  readonly replaceClicked: boolean

  constructor (
    world: WorldLike,
    player: PlayerLike,
    hand: InteractionHand,
    itemStack: ItemLike | null,
    hitResult: BlockHitResult
  ) {
    this.world = world
    this.player = player
    this.hand = hand
    this.itemStack = itemStack
    this.hitResult = hitResult
    this.relativePos = hitResult.getBlockPos().relative(hitResult.getDirection())
    // BlockPlaceContext's replaceClicked field starts as true while it queries the clicked
    // block's canBeReplaced(this), so getClickedPos() returns the clicked block inside that call.
    this.replaceClicked = true
    this.replaceClicked = blockCanBeReplacedWithContext(world.getBlockState(hitResult.getBlockPos()), this)
  }

  getClickedPos (): BlockPos {
    return this.replaceClicked ? this.hitResult.getBlockPos() : this.relativePos
  }

  canPlace (): boolean {
    return this.replaceClicked ||
      blockCanBeReplacedWithContext(this.world.getBlockState(this.getClickedPos()), this)
  }

  replacingClickedOnBlock (): boolean {
    return this.replaceClicked
  }

  getNearestLookingDirection (): Direction {
    return orderedByNearest(this.player)[0]!
  }

  getNearestLookingVerticalDirection (): Direction {
    return this.player.getXRot() < 0 ? Direction.UP : Direction.DOWN
  }

  getNearestLookingDirections (): Direction[] {
    const directions = orderedByNearest(this.player)
    if (this.replaceClicked) {
      return directions
    }
    const opposite = this.getClickedFace().getOpposite()
    const index = directions.indexOf(opposite)
    if (index > 0) {
      directions.splice(index, 1)
      directions.unshift(opposite)
    }
    return directions
  }

  getClickedFace (): Direction {
    return this.hitResult.getDirection()
  }

  getClickLocation (): ReturnType<BlockHitResult['getLocation']> {
    return this.hitResult.getLocation()
  }

  isInside (): boolean {
    return this.hitResult.isInside()
  }

  getItemInHand (): ItemLike | null {
    return this.itemStack
  }

  getPlayer (): PlayerLike {
    return this.player
  }

  getHand (): InteractionHand {
    return this.hand
  }

  getLevel (): WorldLike {
    return this.world
  }

  getHorizontalDirection (): Direction {
    return Direction.fromYRot(this.player.getYRot())
  }

  getRotation (): number {
    return this.player.getYRot()
  }

  isSecondaryUseActive (): boolean {
    // LocalPlayer#isShiftKeyDown; PlayerLike exposes the combined crouch/sneak state.
    return this.player.isCrouching()
  }
}

// ---------------------------------------------------------------------------
// Placement state helpers
// ---------------------------------------------------------------------------

function yawRotation (yRot: number): number {
  // RotationSegment.convertToSegment(float): Math.round(f * (16 / 360)) & 15 (masked to 0..15).
  return Math.floor(yRot * (16 / 360) + 0.5) & 15
}

function signRotation (yRot: number): number {
  // RotationSegment.convertToSegment(yRot + 180): Math.round(f * (16 / 360)) & 15
  return yawRotation(yRot + 180)
}

function directionToRotation (dir: Direction): number {
  // RotationSegment.convertToSegment(Direction): vertical directions map to 0; horizontal map
  // their 2D data value shifted left by 2 (NORTH=8, EAST=12, SOUTH=0, WEST=4 per vanilla).
  if (dir.getAxis().isVertical()) return 0
  return dir.get2DDataValue() << 2
}

function slabState (name: string, context: BlockPlaceContext, sourceWater: boolean): BlockState {
  const pos = context.getClickedPos()
  const existing = context.getLevel().getBlockState(pos)
  if (existing.getBlock().name === name && existing.hasProperty('type')) {
    return withProps(name, { type: 'double', waterlogged: false })
  }
  const clickedFace = context.getClickedFace()
  const top = clickedFace === Direction.DOWN ||
    (clickedFace !== Direction.UP && context.getClickLocation().y - pos.y > 0.5)
  return withProps(name, {
    type: top ? 'top' : 'bottom',
    waterlogged: sourceWater
  })
}

function stairsShape (state: BlockState, world: WorldLike, pos: BlockPos): string {
  const facing = Direction.byName(String(state.getValue('facing')))!
  const half = state.getValue('half')
  const behindPos = pos.relative(facing)
  const behind = world.getBlockState(behindPos)
  if (isStairsName(behind.getBlock().name) && behind.getValue('half') === half) {
    const behindFacing = Direction.byName(String(behind.getValue('facing')))
    if (behindFacing !== null && behindFacing.getAxis() !== facing.getAxis() &&
      stairsCanTakeShape(state, world, pos, behindFacing.getOpposite())) {
      return behindFacing === facing.getCounterClockWise() ? 'outer_left' : 'outer_right'
    }
  }
  const forwardPos = pos.relative(facing.getOpposite())
  const forward = world.getBlockState(forwardPos)
  if (isStairsName(forward.getBlock().name) && forward.getValue('half') === half) {
    const forwardFacing = Direction.byName(String(forward.getValue('facing')))
    if (forwardFacing !== null && forwardFacing.getAxis() !== facing.getAxis() &&
      stairsCanTakeShape(state, world, pos, forwardFacing)) {
      return forwardFacing === facing.getCounterClockWise() ? 'inner_left' : 'inner_right'
    }
  }
  return 'straight'
}

function stairsCanTakeShape (state: BlockState, world: WorldLike, pos: BlockPos, dir: Direction): boolean {
  const other = world.getBlockState(pos.relative(dir))
  return !isStairsName(other.getBlock().name) ||
    other.getValue('facing') !== state.getValue('facing') ||
    other.getValue('half') !== state.getValue('half')
}

function stairsState (name: string, context: BlockPlaceContext, sourceWater: boolean): BlockState {
  const clickedFace = context.getClickedFace()
  const pos = context.getClickedPos()
  const top = clickedFace === Direction.DOWN ||
    (clickedFace !== Direction.UP && context.getClickLocation().y - pos.y > 0.5)
  const facing = context.getHorizontalDirection()
  const base = withProps(name, {
    facing: facing.name,
    half: top ? 'top' : 'bottom',
    waterlogged: sourceWater
  })
  const shape = stairsShape(base, context.getLevel(), pos)
  return withProps(name, {
    facing: facing.name,
    half: top ? 'top' : 'bottom',
    shape,
    waterlogged: sourceWater
  })
}

function trapdoorState (name: string, context: BlockPlaceContext, sourceWater: boolean): BlockState {
  const clickedFace = context.getClickedFace()
  const pos = context.getClickedPos()
  let facing: string
  let half: string
  if (context.replacingClickedOnBlock() || clickedFace.getAxis().isVertical()) {
    // TrapDoorBlock#getStateForPlacement: replacing the clicked block or clicking a vertical
    // face uses the horizontal opposite and half from the clicked face.
    facing = context.getHorizontalDirection().getOpposite().name
    half = clickedFace === Direction.UP ? 'bottom' : 'top'
  } else {
    // Clicking the horizontal side of an existing block: facing is the clicked face and half
    // is determined by the click height within the placement cell.
    facing = clickedFace.name
    half = context.getClickLocation().y - pos.y > 0.5 ? 'top' : 'bottom'
  }
  const powered = hasNeighborSignal(context.getLevel(), pos)
  return withProps(name, {
    facing,
    half,
    open: powered,
    powered,
    waterlogged: sourceWater
  })
}

function doorHinge (context: BlockPlaceContext): 'left' | 'right' {
  const world = context.getLevel()
  const pos = context.getClickedPos()
  const facing = context.getHorizontalDirection()
  const above = pos.above()
  const ccw = facing.getCounterClockWise()
  const cw = facing.getClockWise()
  const ccwPos = pos.relative(ccw)
  const ccwAbove = above.relative(ccw)
  const cwPos = pos.relative(cw)
  const cwAbove = above.relative(cw)
  const ccwState = world.getBlockState(ccwPos)
  const ccwAboveState = world.getBlockState(ccwAbove)
  const cwState = world.getBlockState(cwPos)
  const cwAboveState = world.getBlockState(cwAbove)
  const solid = (p: BlockPos): number => isSolidRender(world, p) ? 1 : 0
  const delta = -solid(ccwPos) - solid(ccwAbove) + solid(cwPos) + solid(cwAbove)
  const ccwDoor = isDoorName(ccwState.getBlock().name) && ccwState.getValue('half') === 'lower'
  const cwDoor = isDoorName(cwState.getBlock().name) && cwState.getValue('half') === 'lower'
  if ((ccwDoor && !cwDoor) || delta > 0) {
    return 'right'
  }
  if ((cwDoor && !ccwDoor) || delta < 0) {
    return 'left'
  }
  const stepX = facing.getStepX()
  const stepZ = facing.getStepZ()
  const click = context.getClickLocation()
  const dx = click.x - pos.x
  const dz = click.z - pos.z
  return ((stepX < 0 && dz < 0.5) || (stepX > 0 && dz > 0.5) ||
    (stepZ < 0 && dx > 0.5) || (stepZ > 0 && dx < 0.5)) ? 'right' : 'left'
}

function doorState (name: string, context: BlockPlaceContext): BlockState | null {
  const world = context.getLevel()
  const pos = context.getClickedPos()
  if (pos.y >= world.getMaxY() ||
    !blockCanBeReplacedWithContext(world.getBlockState(pos.above()), context)) {
    return null
  }
  const powered = hasNeighborSignal(world, pos) || hasNeighborSignal(world, pos.above())
  return withProps(name, {
    facing: context.getHorizontalDirection().name,
    half: 'lower',
    hinge: doorHinge(context),
    open: powered,
    powered
  })
}

function bedState (name: string, context: BlockPlaceContext): BlockState | null {
  const world = context.getLevel()
  const facing = context.getHorizontalDirection()
  const pos = context.getClickedPos()
  const headPos = pos.relative(facing)
  const head = world.getBlockState(headPos)
  if (!blockCanBeReplacedWithContext(head, context)) return null
  const border = world.getWorldBorder?.()
  if (border !== undefined) {
    const within = (v: number, min: number, max: number): boolean => v + 1 > min && v < max
    if (!within(headPos.x, border.getMinX(), border.getMaxX()) ||
      !within(headPos.z, border.getMinZ(), border.getMaxZ())) {
      return null
    }
  }
  return withProps(name, { facing: facing.name })
}

function faceAttachedCanSurvive (state: BlockState, world: WorldLike, pos: BlockPos): boolean {
  const face = String(state.getValue('face'))
  const facing = Direction.byName(String(state.getValue('facing')))
  if (facing === null) return false
  const supportDir = face === 'ceiling'
    ? Direction.DOWN
    : face === 'floor'
      ? Direction.UP
      : facing.getOpposite()
  return canAttachTo(world, pos, supportDir)
}

function faceAttachedState (name: string, context: BlockPlaceContext): BlockState | null {
  for (const direction of context.getNearestLookingDirections()) {
    let state: BlockState
    if (direction.getAxis().isVertical()) {
      state = withProps(name, {
        face: direction === Direction.UP ? 'ceiling' : 'floor',
        facing: context.getHorizontalDirection().name
      })
    } else {
      state = withProps(name, {
        face: 'wall',
        facing: direction.getOpposite().name
      })
    }
    if (faceAttachedCanSurvive(state, context.getLevel(), context.getClickedPos())) {
      return state
    }
  }
  return null
}

function wallAttachmentState (
  name: string,
  context: BlockPlaceContext,
  prop: 'facing' | 'rotation' = 'facing'
): BlockState | null {
  for (const direction of context.getNearestLookingDirections()) {
    if (!direction.getAxis().isHorizontal()) continue
    const state = withProps(name, { [prop]: direction.getOpposite().name })
    if (wallAttachmentCanSurvive(state, context.getLevel(), context.getClickedPos())) {
      return state
    }
  }
  return null
}

function wallAttachmentCanSurvive (state: BlockState, world: WorldLike, pos: BlockPos): boolean {
  const facing = Direction.byName(String(state.getValue('facing')))
  if (facing === null) return false
  return canAttachTo(world, pos, facing.getOpposite())
}

function ladderState (name: string, context: BlockPlaceContext, sourceWater: boolean): BlockState | null {
  const world = context.getLevel()
  const clickedFace = context.getClickedFace()
  if (!context.replacingClickedOnBlock()) {
    const neighbor = world.getBlockState(context.getClickedPos().relative(clickedFace.getOpposite()))
    if (neighbor.getBlock().name === name && neighbor.getValue('facing') === clickedFace.name) {
      return null
    }
  }
  const pos = context.getClickedPos()
  for (const direction of context.getNearestLookingDirections()) {
    if (!direction.getAxis().isHorizontal()) continue
    const state = withProps(name, { facing: direction.getOpposite().name, waterlogged: sourceWater })
    if (canAttachTo(world, pos, direction)) {
      return state
    }
  }
  return null
}

function fenceConnectionState (name: string, context: BlockPlaceContext, sourceWater: boolean): BlockState {
  const world = context.getLevel()
  const pos = context.getClickedPos()
  const props: Record<string, string | boolean> = { waterlogged: sourceWater }
  const connects = (dir: Direction, prop: string): boolean => {
    const neighborPos = pos.relative(dir)
    const neighbor = world.getBlockState(neighborPos)
    const sturdy = isFaceSturdy(neighbor, dir.getOpposite(), 'full')
    const blockName = neighbor.getBlock().name
    // FenceBlock#canConnect: !isExceptionForConnection && sturdy || sameFence || gate.
    // sameFence = state.is(BlockTags.FENCES) && wooden-fence membership matches; all wooden
    // fences (including crimson/warped) connect to one another, nether_brick_fence only to itself.
    const sameFence = isFenceName(blockName) &&
      isWoodenFenceName(name) === isWoodenFenceName(blockName)
    const gateConnect = isFenceGateName(blockName) &&
      connectsToDirection(neighbor, dir.getOpposite())
    props[prop] = (!isExceptionForConnection(neighbor) && sturdy) || sameFence || gateConnect
    return props[prop] as boolean
  }
  connects(Direction.NORTH, 'north')
  connects(Direction.EAST, 'east')
  connects(Direction.SOUTH, 'south')
  connects(Direction.WEST, 'west')
  return withProps(name, props)
}

function fenceGateState (name: string, context: BlockPlaceContext, sourceWater: boolean): BlockState {
  const world = context.getLevel()
  const pos = context.getClickedPos()
  const facing = context.getHorizontalDirection()
  const powered = hasNeighborSignal(world, pos)
  const inWall = facing.getAxis() === Direction.Axis.Z
    ? isWallBlockName(world.getBlockState(pos.east()).getBlock().name) ||
      isWallBlockName(world.getBlockState(pos.west()).getBlock().name)
    : isWallBlockName(world.getBlockState(pos.north()).getBlock().name) ||
      isWallBlockName(world.getBlockState(pos.south()).getBlock().name)
  return withProps(name, {
    facing: facing.name,
    open: powered,
    powered,
    in_wall: inWall
  })
}

function connectsToDirection (gateState: BlockState, direction: Direction): boolean {
  const facing = Direction.byName(String(gateState.getValue('facing')))
  return facing !== null && facing.getAxis() === direction.getClockWise().getAxis()
}

function paneConnectionState (name: string, context: BlockPlaceContext, sourceWater: boolean): BlockState {
  const world = context.getLevel()
  const pos = context.getClickedPos()
  const props: Record<string, boolean | string> = { waterlogged: sourceWater }
  const connects = (dir: Direction, prop: string): boolean => {
    const neighborPos = pos.relative(dir)
    const neighbor = world.getBlockState(neighborPos)
    const sturdy = isFaceSturdy(neighbor, dir.getOpposite(), 'full')
    const neighborName = neighbor.getBlock().name
    // IronBarsBlock#attachsTo: !isExceptionForConnection && sturdy || IronBarsBlock (all
    // glass panes and iron bars) || walls. Every pane family connects to every other pane.
    const result = (!isExceptionForConnection(neighbor) && sturdy) ||
      isPaneName(neighborName) ||
      isWallBlockName(neighborName)
    props[prop] = result
    return result
  }
  connects(Direction.NORTH, 'north')
  connects(Direction.EAST, 'east')
  connects(Direction.SOUTH, 'south')
  connects(Direction.WEST, 'west')
  return withProps(name, props)
}

// WallBlock test shapes (WallBlock.java static VoxelShapes, normalized to 1/16 units):
// NORTH_TEST, EAST_TEST, SOUTH_TEST, WEST_TEST and POST_TEST. A connected wall side is TALL
// when the collision shape's DOWN face covers its side test shape.
const WALL_TEST_SHAPES = {
  north: [7 / 16, 0, 9 / 16, 9 / 16] as Rect,
  east: [7 / 16, 7 / 16, 1, 9 / 16] as Rect,
  south: [7 / 16, 7 / 16, 9 / 16, 1] as Rect,
  west: [0, 7 / 16, 9 / 16, 9 / 16] as Rect,
  post: [7 / 16, 7 / 16, 9 / 16, 9 / 16] as Rect
}

function isWallPostOverride (state: BlockState): boolean {
  // BlockTags.WALL_POST_OVERRIDE = torches, tripwire, #signs, #banners, #pressure_plates.
  const name = state.getBlock().name
  if (name === 'torch' || name === 'soul_torch' || name === 'redstone_torch') return true
  if (name === 'tripwire') return true
  if (name.endsWith('_sign') && !name.endsWith('_hanging_sign')) return true
  if (name.endsWith('_banner')) return true
  return name.endsWith('_pressure_plate')
}

function wallSideForConnection (
  connected: boolean,
  aboveFaceRects: readonly Rect[],
  testRect: Rect
): 'none' | 'low' | 'tall' {
  if (!connected) return 'none'
  return rectCovered(aboveFaceRects, testRect) ? 'tall' : 'low'
}

function wallConnectionState (name: string, context: BlockPlaceContext, sourceWater: boolean): BlockState {
  const world = context.getLevel()
  const pos = context.getClickedPos()
  const connect = (dir: Direction): boolean => {
    const neighborPos = pos.relative(dir)
    const neighbor = world.getBlockState(neighborPos)
    const sturdy = isFaceSturdy(neighbor, dir.getOpposite(), 'full')
    const neighborName = neighbor.getBlock().name
    const gateConnect = isFenceGateName(neighborName) && connectsToDirection(neighbor, dir.getOpposite())
    // WallBlock#connectsTo: walls tag || (!isExceptionForConnection && sturdy) || panes/bars || gate.
    return isWallBlockName(neighborName) || (!isExceptionForConnection(neighbor) && sturdy) ||
      isPaneName(neighborName) || gateConnect
  }
  const northConnected = connect(Direction.NORTH)
  const eastConnected = connect(Direction.EAST)
  const southConnected = connect(Direction.SOUTH)
  const westConnected = connect(Direction.WEST)

  const abovePos = pos.above()
  const above = world.getBlockState(abovePos)
  const aboveFaceRects = faceProjections(above.getShapes(), Direction.DOWN)
  const north = wallSideForConnection(northConnected, aboveFaceRects, WALL_TEST_SHAPES.north)
  const east = wallSideForConnection(eastConnected, aboveFaceRects, WALL_TEST_SHAPES.east)
  const south = wallSideForConnection(southConnected, aboveFaceRects, WALL_TEST_SHAPES.south)
  const west = wallSideForConnection(westConnected, aboveFaceRects, WALL_TEST_SHAPES.west)

  // WallBlock#shouldRaisePost
  let up: boolean
  if (isWallBlockName(above.getBlock().name) && above.getValue('up') === true) {
    up = true
  } else {
    const northNone = north === 'none'
    const southNone = south === 'none'
    const eastNone = east === 'none'
    const westNone = west === 'none'
    if ((northNone && southNone && eastNone && westNone) ||
      northNone !== southNone || westNone !== eastNone) {
      up = true
    } else if ((north === 'tall' && south === 'tall') ||
      (east === 'tall' && west === 'tall')) {
      up = false
    } else {
      up = isWallPostOverride(above) ||
        rectCovered(aboveFaceRects, WALL_TEST_SHAPES.post)
    }
  }

  return withProps(name, {
    up,
    north,
    east,
    south,
    west,
    waterlogged: sourceWater
  })
}

function canAttachMultiface (world: WorldLike, pos: BlockPos, direction: Direction): boolean {
  const neighbor = world.getBlockState(pos.relative(direction))
  return isSupportOrCollisionFaceFull(neighbor, direction.getOpposite())
}

function multifaceState (name: string, context: BlockPlaceContext, sourceWater: boolean): BlockState | null {
  const world = context.getLevel()
  const pos = context.getClickedPos()
  const existing = world.getBlockState(pos)
  const isExisting = existing.getBlock().name === name
  if (isExisting) {
    // MultifaceBlock adds one missing face to an existing multiface block; waterlogged is kept.
    for (const direction of context.getNearestLookingDirections()) {
      const prop = direction.name
      if (!existing.hasProperty(prop) || existing.getValue(prop) === true) continue
      if (canAttachMultiface(world, pos, direction)) {
        return withProps(name, {
          ...existing.getProperties(),
          [prop]: true
        })
      }
    }
    return null
  }
  for (const direction of context.getNearestLookingDirections()) {
    const prop = direction.name
    if (!defaultStateOf(name).hasProperty(prop)) continue
    if (!canAttachMultiface(world, pos, direction)) continue
    return withProps(name, {
      [prop]: true,
      ...(defaultStateOf(name).hasProperty('waterlogged') ? { waterlogged: sourceWater } : {})
    })
  }
  return null
}

function vineCanAttach (world: WorldLike, pos: BlockPos, direction: Direction): boolean {
  if (direction === Direction.DOWN) return false
  const neighbor = world.getBlockState(pos.relative(direction))
  if (isSupportOrCollisionFaceFull(neighbor, direction.getOpposite())) return true
  if (direction.getAxis() !== Direction.Axis.Y) {
    const above = world.getBlockState(pos.above())
    return above.getBlock().name === 'vine' && above.getValue(direction.name) === true
  }
  return false
}

function vineState (name: string, context: BlockPlaceContext): BlockState | null {
  const world = context.getLevel()
  const pos = context.getClickedPos()
  const existing = world.getBlockState(pos)
  const isExisting = existing.getBlock().name === name
  const base = isExisting ? existing : defaultStateOf(name)
  for (const direction of context.getNearestLookingDirections()) {
    if (direction === Direction.DOWN) continue
    const prop = direction.name
    if (!defaultStateOf(name).hasProperty(prop)) continue
    const already = isExisting && existing.getValue(prop) === true
    if (already) continue
    if (vineCanAttach(world, pos, direction)) {
      return withProps(name, {
        ...base.getProperties(),
        [prop]: true
      })
    }
  }
  return isExisting ? base : null
}

function chestState (
  name: string,
  context: BlockPlaceContext,
  sourceWater: boolean
): BlockState {
  const world = context.getLevel()
  const pos = context.getClickedPos()
  let facing = context.getHorizontalDirection().getOpposite()
  let type: 'single' | 'left' | 'right' = 'single'
  const secondary = context.isSecondaryUseActive()
  const clickedFace = context.getClickedFace()
  const getNeighborFacing = (dir: Direction): Direction | null => {
    const neighbor = world.getBlockState(pos.relative(dir))
    if (neighbor.getBlock().name !== name || !neighbor.hasProperty('type')) return null
    if (neighbor.getValue('type') !== 'single') return null
    const neighborFacing = Direction.byName(String(neighbor.getValue('facing')))
    return neighborFacing
  }
  if (clickedFace.getAxis().isHorizontal() && secondary) {
    const neighbor = getNeighborFacing(clickedFace.getOpposite())
    if (neighbor !== null && neighbor.getAxis() !== clickedFace.getAxis()) {
      facing = neighbor
      type = facing.getCounterClockWise() === clickedFace.getOpposite() ? 'right' : 'left'
    }
  }
  if (type === 'single' && !secondary) {
    if (facing === getNeighborFacing(facing.getClockWise())) {
      type = 'left'
    } else if (facing === getNeighborFacing(facing.getCounterClockWise())) {
      type = 'right'
    }
  }
  return withProps(name, {
    facing: facing.name,
    type,
    waterlogged: sourceWater
  })
}

function bellState (name: string, context: BlockPlaceContext): BlockState | null {
  const world = context.getLevel()
  const pos = context.getClickedPos()
  const clickedFace = context.getClickedFace()
  const axis = clickedFace.getAxis()
  if (axis === Direction.Axis.Y) {
    const state = withProps(name, {
      attachment: clickedFace === Direction.DOWN ? 'ceiling' : 'floor',
      facing: context.getHorizontalDirection().name
    })
    if (bellCanSurvive(state, world, pos)) return state
    return null
  }
  const doubleWall = axis === Direction.Axis.X
    ? isFaceSturdyAt(world, pos.north(), Direction.SOUTH, 'full') &&
      isFaceSturdyAt(world, pos.south(), Direction.NORTH, 'full')
    : isFaceSturdyAt(world, pos.west(), Direction.EAST, 'full') &&
      isFaceSturdyAt(world, pos.east(), Direction.WEST, 'full')
  let state = withProps(name, {
    attachment: doubleWall ? 'double_wall' : 'single_wall',
    facing: clickedFace.getOpposite().name
  })
  if (bellCanSurvive(state, world, pos)) return state
  const supportBelow = isFaceSturdyAt(world, pos.below(), Direction.UP, 'full')
  state = withProps(name, {
    ...state.getProperties(),
    attachment: supportBelow ? 'floor' : 'ceiling'
  })
  if (bellCanSurvive(state, world, pos)) return state
  return null
}

function bellCanSurvive (state: BlockState, world: WorldLike, pos: BlockPos): boolean {
  const attachment = String(state.getValue('attachment'))
  if (attachment === 'floor') return canSupportCenter(world, pos.below(), Direction.UP)
  if (attachment === 'ceiling') return canSupportCenter(world, pos.above(), Direction.DOWN)
  const facing = Direction.byName(String(state.getValue('facing')))
  if (facing === null) return false
  return canAttachTo(world, pos, facing.getOpposite())
}

function railState (name: string, context: BlockPlaceContext, sourceWater: boolean): BlockState {
  // 1.21.4 BaseRailBlock#getStateForPlacement (djc.a(BlockPlaceContext)) sets the shape from
  // context.getHorizontalDirection() (EAST/WEST -> east_west, otherwise north_south) and
  // waterlogged from fluidState.getType() == Fluids.WATER; it does not leave the shape default.
  const facing = context.getHorizontalDirection()
  const eastWest = facing === Direction.EAST || facing === Direction.WEST
  return withProps(name, {
    shape: eastWest ? 'east_west' : 'north_south',
    waterlogged: sourceWater
  })
}

function leafState (name: string, context: BlockPlaceContext, sourceWater: boolean): BlockState {
  void context
  return withProps(name, { distance: 1, waterlogged: sourceWater })
}

function scaffoldingDistance (world: WorldLike, pos: BlockPos): number {
  const below = world.getBlockState(pos.below())
  let distance = 7
  if (below.getBlock().name === 'scaffolding') {
    distance = Number(below.getValue('distance') ?? 7)
  } else if (isFaceSturdy(below, Direction.UP, 'full')) {
    return 0
  }
  const base = pos.below()
  for (const dir of [Direction.NORTH, Direction.EAST, Direction.SOUTH, Direction.WEST]) {
    const neighbor = world.getBlockState(base.relative(dir))
    if (neighbor.getBlock().name === 'scaffolding') {
      distance = Math.min(distance, Number(neighbor.getValue('distance') ?? 7) + 1)
      if (distance === 1) break
    }
  }
  return distance
}

function scaffoldingState (name: string, context: BlockPlaceContext, sourceWater: boolean): BlockState {
  const world = context.getLevel()
  const pos = context.getClickedPos()
  const distance = scaffoldingDistance(world, pos)
  const below = world.getBlockState(pos.below())
  return withProps(name, {
    distance,
    bottom: distance > 0 && below.getBlock().name !== 'scaffolding',
    waterlogged: sourceWater
  })
}

function rotationSegmentDirection (rotation: number): Direction | null {
  // RotationSegment.convertToDirection(int): 0=NORTH, 4=EAST, 8=SOUTH, 12=WEST.
  switch (((rotation % 16) + 16) % 16) {
    case 0: return Direction.NORTH
    case 4: return Direction.EAST
    case 8: return Direction.SOUTH
    case 12: return Direction.WEST
    default: return null
  }
}

function isHangingSignName (name: string): boolean {
  return name.endsWith('_hanging_sign')
}

/**
 * WallHangingSignBlock#canPlace: one of the two blocks flanking the sign plank either is a
 * WALL_HANGING_SIGNS block with a matching facing axis, or has a full support face toward the
 * sign (SupportType.FULL).
 */
function wallHangingSignCanPlace (state: BlockState, world: WorldLike, pos: BlockPos): boolean {
  const facing = Direction.byName(String(state.getValue('facing')))
  if (facing === null) return false
  const clockWise = facing.getClockWise()
  const counterClockWise = facing.getCounterClockWise()
  const attachTo = (neighborPos: BlockPos, face: Direction): boolean => {
    const neighbor = world.getBlockState(neighborPos)
    if (isWallHangingSignName(neighbor.getBlock().name)) {
      const neighborFacing = Direction.byName(String(neighbor.getValue('facing')))
      return neighborFacing !== null && neighborFacing.getAxis() === facing.getAxis()
    }
    return isFaceSturdy(neighbor, face, 'full')
  }
  return attachTo(pos.relative(clockWise), counterClockWise) ||
    attachTo(pos.relative(counterClockWise), clockWise)
}

function hugeMushroomState (name: string, block: BlockDef, world: WorldLike, pos: BlockPos): BlockState {
  const same = (neighborPos: BlockPos): boolean => {
    const neighbor = world.getBlockState(neighborPos).getBlock()
    return neighbor.id === block.id && neighbor.name === block.name
  }
  return withProps(name, {
    down: !same(pos.below()),
    up: !same(pos.above()),
    north: !same(pos.north()),
    south: !same(pos.south()),
    east: !same(pos.east()),
    west: !same(pos.west())
  })
}

const HUGE_MUSHROOM_BLOCKS: ReadonlySet<string> = new Set([
  'brown_mushroom_block', 'red_mushroom_block', 'mushroom_stem'
])

const PALE_OAK_LOGS: ReadonlySet<string> = new Set([
  'pale_oak_log', 'pale_oak_wood', 'stripped_pale_oak_log', 'stripped_pale_oak_wood'
])

function creakingHeartState (name: string, context: BlockPlaceContext): BlockState {
  const world = context.getLevel()
  const pos = context.getClickedPos()
  const axis = context.getClickedFace().getAxis()
  const axisDirections = axis === Direction.Axis.X
    ? [Direction.WEST, Direction.EAST]
    : axis === Direction.Axis.Y
      ? [Direction.DOWN, Direction.UP]
      : [Direction.NORTH, Direction.SOUTH]
  let active = true
  for (const dir of axisDirections) {
    const neighbor = world.getBlockState(pos.relative(dir))
    if (PALE_OAK_LOGS.has(neighbor.getBlock().name) &&
      String(neighbor.getValue('axis')) === axis.getName()) {
      continue
    }
    active = false
    break
  }
  return withProps(name, { axis: axis.getName(), active, natural: false })
}

function isPointedDripstoneWithDirection (state: BlockState, dir: Direction): boolean {
  return state.getBlock().name === 'pointed_dripstone' &&
    String(state.getValue('vertical_direction')) === dir.name
}

function isValidPointedDripstonePlacement (
  world: WorldLike,
  pos: BlockPos,
  dir: Direction
): boolean {
  const supportPos = pos.relative(dir.getOpposite())
  const support = world.getBlockState(supportPos)
  return isFaceSturdy(support, dir, 'full') || isPointedDripstoneWithDirection(support, dir)
}

function calculateTipDirection (world: WorldLike, pos: BlockPos, dir: Direction): Direction | null {
  if (isValidPointedDripstonePlacement(world, pos, dir)) return dir
  const opposite = dir.getOpposite()
  return isValidPointedDripstonePlacement(world, pos, opposite) ? opposite : null
}

function calculateDripstoneThickness (
  world: WorldLike,
  pos: BlockPos,
  tipDirection: Direction,
  isStart: boolean
): string {
  const opposite = tipDirection.getOpposite()
  const front = world.getBlockState(pos.relative(tipDirection))
  if (isPointedDripstoneWithDirection(front, opposite)) {
    if (isStart || String(front.getValue('thickness')) === 'tip_merge') return 'tip_merge'
    return 'tip'
  }
  if (!isPointedDripstoneWithDirection(front, tipDirection)) return 'tip'
  const frontThickness = String(front.getValue('thickness'))
  if (frontThickness === 'tip' || frontThickness === 'tip_merge') return 'frustum'
  const back = world.getBlockState(pos.relative(opposite))
  if (!isPointedDripstoneWithDirection(back, tipDirection)) return 'base'
  return 'middle'
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Mirrors BlockItem#getStateForPlacement (the block's Block#getStateForPlacement) for the
 * 1.21.4 block families that override it. Returns null when placement is invalid at the
 * context position (matching a null return from Block#getStateForPlacement).
 */
export function getStateForPlacement (block: BlockDef, context: BlockPlaceContext): BlockState | null {
  const name = block.name
  const world = context.getLevel()
  const pos = context.getClickedPos()
  const clickedFace = context.getClickedFace()
  const defaultState = defaultStateOf(name)
  const sourceWater = defaultState.hasProperty('waterlogged')
    ? isWaterFluid(world.getBlockState(pos))
    : false
  const present = new Set(Object.keys(defaultState.getProperties()))

  if (isStairsName(name)) {
    return stairsState(name, context, sourceWater)
  }
  if (isSlabName(name)) {
    return slabState(name, context, sourceWater)
  }
  if (isTrapdoorName(name)) {
    return trapdoorState(name, context, sourceWater)
  }
  if (isDoorName(name)) {
    return doorState(name, context)
  }
  if (isFenceGateName(name)) {
    return fenceGateState(name, context, sourceWater)
  }
  if (isFenceName(name)) {
    return fenceConnectionState(name, context, sourceWater)
  }
  if (isWallBlockName(name)) {
    return wallConnectionState(name, context, sourceWater)
  }
  if (isPaneName(name)) {
    return paneConnectionState(name, context, sourceWater)
  }
  if (isWallHangingSignName(name)) {
    for (const direction of context.getNearestLookingDirections()) {
      if (!direction.getAxis().isHorizontal()) continue
      if (direction.getAxis() === clickedFace.getAxis()) continue
      const state = withProps(name, {
        facing: direction.getOpposite().name,
        waterlogged: sourceWater
      })
      if (wallHangingSignCanPlace(state, world, pos)) return state
    }
    return null
  }
  if (isHangingSignName(name)) {
    // CeilingHangingSignBlock
    const above = world.getBlockState(pos.above())
    const yaw = context.getRotation()
    const playerDir = context.getHorizontalDirection()
    let attached = !isCollisionFaceFull(above, Direction.DOWN) || context.isSecondaryUseActive()
    if (isHangingSignName(above.getBlock().name) && !context.isSecondaryUseActive()) {
      // Chaining under another hanging sign: when its facing/rotation axis matches the player's
      // horizontal axis, the new sign hangs from the existing sign rather than the ceiling.
      if (above.hasProperty('facing')) {
        const aboveFacing = Direction.byName(String(above.getValue('facing')))
        if (aboveFacing !== null && aboveFacing.getAxis() === playerDir.getAxis()) {
          attached = false
        }
      } else if (above.hasProperty('rotation')) {
        const aboveDir = rotationSegmentDirection(Number(above.getValue('rotation') ?? 0))
        if (aboveDir !== null && aboveDir.getAxis() === playerDir.getAxis()) {
          attached = false
        }
      }
    }
    const rotation = attached
      ? signRotation(yaw)
      : directionToRotation(playerDir.getOpposite())
    return withProps(name, { attached, rotation, waterlogged: sourceWater })
  }
  if (name.endsWith('_coral_wall_fan')) {
    for (const direction of context.getNearestLookingDirections()) {
      if (!direction.getAxis().isHorizontal()) continue
      const state = withProps(name, {
        facing: direction.getOpposite().name,
        ...(defaultState.hasProperty('waterlogged') ? { waterlogged: sourceWater } : {})
      })
      if (wallAttachmentCanSurvive(state, world, pos)) return state
    }
    return null
  }
  if (isWallSignName(name)) {
    for (const direction of context.getNearestLookingDirections()) {
      if (!direction.getAxis().isHorizontal()) continue
      const state = withProps(name, {
        facing: direction.getOpposite().name,
        waterlogged: sourceWater
      })
      if (wallAttachmentCanSurvive(state, world, pos)) return state
    }
    return null
  }
  if (name.endsWith('_sign')) {
    return withProps(name, {
      rotation: signRotation(context.getRotation()),
      waterlogged: sourceWater
    })
  }
  if (isWallBannerName(name)) {
    return wallAttachmentState(name, context)
  }
  if (name.endsWith('_banner')) {
    return withProps(name, { rotation: signRotation(context.getRotation()) })
  }
  if (isWallSkullName(name)) {
    for (const direction of context.getNearestLookingDirections()) {
      if (!direction.getAxis().isHorizontal()) continue
      const state = withProps(name, {
        facing: direction.getOpposite().name,
        powered: hasNeighborSignal(world, pos)
      })
      if (wallAttachmentCanSurvive(state, world, pos)) return state
    }
    return null
  }
  if (isSkullName(name)) {
    return withProps(name, {
      rotation: yawRotation(context.getRotation()),
      powered: hasNeighborSignal(world, pos)
    })
  }
  if (isWallTorchName(name)) {
    for (const direction of context.getNearestLookingDirections()) {
      if (!direction.getAxis().isHorizontal()) continue
      const state = withProps(name, { facing: direction.getOpposite().name })
      if (wallAttachmentCanSurvive(state, world, pos)) return state
    }
    return null
  }
  if (isTorchName(name)) {
    return withProps(name, {})
  }
  if (name === 'ladder') {
    return ladderState(name, context, sourceWater)
  }
  if (name === 'lever' || name.endsWith('_button') || name === 'grindstone') {
    return faceAttachedState(name, context)
  }
  if (name === 'cocoa') {
    for (const direction of context.getNearestLookingDirections()) {
      if (!direction.getAxis().isHorizontal()) continue
      const state = withProps(name, { facing: direction.name })
      if (JUNGLE_LOGS.has(world.getBlockState(pos.relative(direction)).getBlock().name)) {
        return state
      }
    }
    return null
  }
  if (isBedName(name)) {
    return bedState(name, context)
  }
  if (name.endsWith('_glazed_terracotta')) {
    return withProps(name, { facing: context.getHorizontalDirection().getOpposite().name })
  }
  if (name === 'anvil' || name === 'chipped_anvil' || name === 'damaged_anvil') {
    return withProps(name, { facing: context.getHorizontalDirection().getOpposite().name })
  }
  if (name === 'end_portal_frame') {
    return withProps(name, { facing: context.getHorizontalDirection().getOpposite().name, eye: false })
  }
  if (name === 'carved_pumpkin' || name === 'jack_o_lantern') {
    return withProps(name, { facing: context.getHorizontalDirection().getOpposite().name })
  }
  if (name === 'command_block' || name === 'repeating_command_block' || name === 'chain_command_block') {
    return withProps(name, { facing: context.getNearestLookingDirection().getOpposite().name })
  }
  if (name === 'barrel' || name === 'dispenser' || name === 'dropper') {
    return withProps(name, { facing: context.getNearestLookingDirection().getOpposite().name })
  }
  if (name === 'observer') {
    return withProps(name, {
      facing: context.getNearestLookingDirection().getOpposite().getOpposite().name,
      powered: hasNeighborSignal(world, pos)
    })
  }
  if (name === 'piston' || name === 'sticky_piston') {
    return withProps(name, {
      facing: context.getNearestLookingDirection().getOpposite().name,
      extended: false
    })
  }
  if (name === 'hopper') {
    const opposite = clickedFace.getOpposite()
    const facing = opposite.getAxis().isVertical() ? Direction.DOWN : opposite
    return withProps(name, { facing: facing.name, enabled: true })
  }
  if (name === 'chest' || name === 'trapped_chest') {
    return chestState(name, context, sourceWater)
  }
  if (name === 'ender_chest') {
    return withProps(name, {
      facing: context.getHorizontalDirection().getOpposite().name,
      waterlogged: sourceWater
    })
  }
  if (name === 'furnace' || name === 'blast_furnace' || name === 'smoker' ||
    name === 'beehive' || name === 'bee_nest' || name === 'loom' || name === 'stonecutter' ||
    name === 'chiseled_bookshelf' || name === 'vault') {
    return withProps(name, { facing: context.getHorizontalDirection().getOpposite().name })
  }
  if (name === 'lectern') {
    // LecternBlock#getStateForPlacement sets has_book only when !level.isClientSide,
    // player.canUseGameMasterBlocks() (abilities.instabuild && permission level >= 2), and the
    // held stack's BLOCK_ENTITY_DATA custom data contains "Book". Baritone (and this port) predict
    // placement on the client where isClientSide is true, so has_book is always false here; the
    // server can still set it for an op in creative placing such a lectern item.
    return withProps(name, {
      facing: context.getHorizontalDirection().getOpposite().name,
      powered: false,
      has_book: false
    })
  }
  if (name === 'decorated_pot') {
    return withProps(name, {
      facing: context.getHorizontalDirection().name,
      cracked: false,
      waterlogged: sourceWater
    })
  }
  if (name === 'campfire' || name === 'soul_campfire') {
    const waterlogged = sourceWater
    const below = world.getBlockState(pos.below())
    const signalFire = below.getBlock().name === 'hay_block'
    return withProps(name, {
      facing: context.getHorizontalDirection().name,
      signal_fire: signalFire,
      lit: !waterlogged,
      waterlogged
    })
  }
  if (name === 'bell') {
    return bellState(name, context)
  }
  if (name === 'shulker_box' || name.endsWith('_shulker_box')) {
    return withProps(name, { facing: clickedFace.name })
  }
  if (name === 'chain') {
    return withProps(name, { axis: clickedFace.getAxis().getName(), waterlogged: sourceWater })
  }
  if (HUGE_MUSHROOM_BLOCKS.has(name)) {
    return hugeMushroomState(name, block, world, pos)
  }
  if (name === 'creaking_heart') {
    return creakingHeartState(name, context)
  }
  if (present.has('axis')) {
    return withProps(name, {
      axis: clickedFace.getAxis().getName(),
      ...(present.has('waterlogged') ? { waterlogged: sourceWater } : {})
    })
  }
  if (name === 'jigsaw') {
    const top = clickedFace.getAxis().isVertical()
      ? context.getHorizontalDirection().getOpposite()
      : Direction.UP
    return withProps(name, { orientation: frontAndTop(clickedFace, top) })
  }
  if (name === 'crafter') {
    const facing = context.getNearestLookingDirection().getOpposite()
    let top: Direction
    switch (facing) {
      case Direction.DOWN:
        top = context.getHorizontalDirection().getOpposite()
        break
      case Direction.UP:
        top = context.getHorizontalDirection()
        break
      default:
        top = Direction.UP
    }
    return withProps(name, {
      orientation: frontAndTop(facing, top),
      crafting: hasNeighborSignal(world, pos),
      triggered: false
    })
  }
  if (name === 'calibrated_sculk_sensor') {
    return withProps(name, {
      facing: context.getHorizontalDirection().name,
      waterlogged: sourceWater
    })
  }
  if (name === 'sculk_sensor') {
    return withProps(name, { waterlogged: sourceWater })
  }
  if (name === 'sculk_shrieker') {
    return withProps(name, { waterlogged: sourceWater })
  }
  if (name === 'end_rod') {
    const neighbor = world.getBlockState(pos.relative(clickedFace.getOpposite()))
    const opposite = neighbor.getBlock().name === name && neighbor.getValue('facing') === clickedFace.name
    return withProps(name, { facing: opposite ? clickedFace.getOpposite().name : clickedFace.name })
  }
  if (name === 'lightning_rod') {
    return withProps(name, { facing: clickedFace.name, waterlogged: sourceWater })
  }
  if (name === 'heavy_core') {
    return withProps(name, { waterlogged: isWaterFluid(world.getBlockState(pos)) })
  }
  if (name === 'lantern' || name === 'soul_lantern') {
    for (const direction of context.getNearestLookingDirections()) {
      if (!direction.getAxis().isVertical()) continue
      const hanging = direction === Direction.UP
      const state = withProps(name, { hanging, waterlogged: sourceWater })
      if (lanternCanSurvive(state, world, pos)) return state
    }
    return null
  }
  if (name === 'amethyst_cluster' || name.endsWith('_amethyst_bud')) {
    return withProps(name, {
      facing: clickedFace.name,
      waterlogged: sourceWater
    })
  }
  if (name === 'hanging_roots') {
    const above = world.getBlockState(pos.above())
    if (!isFaceSturdy(above, Direction.DOWN, 'full')) return null
    return withProps(name, { waterlogged: sourceWater })
  }
  if (name === 'sea_pickle') {
    const existing = world.getBlockState(pos)
    if (existing.getBlock().name === name) {
      return withProps(name, {
        ...existing.getProperties(),
        pickles: Math.min(4, Number(existing.getValue('pickles') ?? 1) + 1)
      })
    }
    return withProps(name, { pickles: 1, waterlogged: sourceWater })
  }
  if (name === 'turtle_egg') {
    const existing = world.getBlockState(pos)
    if (existing.getBlock().name === name) {
      return withProps(name, {
        ...existing.getProperties(),
        eggs: Math.min(4, Number(existing.getValue('eggs') ?? 1) + 1)
      })
    }
    return withProps(name, { eggs: 1 })
  }
  if (name === 'pink_petals') {
    const existing = world.getBlockState(pos)
    if (existing.getBlock().name === name) {
      return withProps(name, {
        ...existing.getProperties(),
        flower_amount: Math.min(4, Number(existing.getValue('flower_amount') ?? 1) + 1)
      })
    }
    return withProps(name, { facing: context.getHorizontalDirection().getOpposite().name, flower_amount: 1 })
  }
  if (name === 'snow') {
    const existing = world.getBlockState(pos)
    if (existing.getBlock().name === name) {
      return withProps(name, {
        ...existing.getProperties(),
        layers: Math.min(8, Number(existing.getValue('layers') ?? 1) + 1)
      })
    }
    return withProps(name, { layers: 1 })
  }
  if (name === 'vine') {
    return vineState(name, context)
  }
  if (isMultifaceBlockName(name)) {
    return multifaceState(name, context, sourceWater)
  }
  if (name === 'tripwire') {
    return withProps(name, {
      north: tripwireConnects(world, pos, Direction.NORTH),
      east: tripwireConnects(world, pos, Direction.EAST),
      south: tripwireConnects(world, pos, Direction.SOUTH),
      west: tripwireConnects(world, pos, Direction.WEST),
      attached: false,
      disarmed: false,
      powered: false
    })
  }
  if (name === 'tripwire_hook') {
    for (const direction of context.getNearestLookingDirections()) {
      if (!direction.getAxis().isHorizontal()) continue
      const state = withProps(name, {
        facing: direction.getOpposite().name,
        attached: false,
        powered: false
      })
      if (wallAttachmentCanSurvive(state, world, pos)) return state
    }
    return null
  }
  if (name === 'rail' || name === 'powered_rail' || name === 'detector_rail' || name === 'activator_rail') {
    return railState(name, context, sourceWater)
  }
  if (name === 'repeater' || name === 'comparator') {
    const facing = context.getHorizontalDirection().getOpposite().name
    if (name === 'repeater') {
      return withProps(name, {
        facing,
        delay: 1,
        locked: false,
        powered: hasNeighborSignal(world, pos)
      })
    }
    return withProps(name, { facing, mode: 'compare', powered: hasNeighborSignal(world, pos) })
  }
  if (name === 'redstone_wire') {
    return redstoneWireState(name, context)
  }
  if (name === 'redstone_lamp') {
    return withProps(name, { lit: hasNeighborSignal(world, pos) })
  }
  if (name === 'redstone_torch' || name === 'redstone_wall_torch') {
    return defaultState
  }
  if (name === 'candle' || name.endsWith('_candle')) {
    const existing = world.getBlockState(pos)
    if (existing.getBlock().name === name) {
      return withProps(name, {
        ...existing.getProperties(),
        candles: Math.min(4, Number(existing.getValue('candles') ?? 1) + 1)
      })
    }
    return withProps(name, { candles: 1, lit: false, waterlogged: sourceWater })
  }
  if (name === 'scaffolding') {
    return scaffoldingState(name, context, sourceWater)
  }
  if (name === 'pointed_dripstone') {
    // PointedDripstoneBlock#getStateForPlacement
    const lookVertical = context.getNearestLookingVerticalDirection()
    const tipDirection = calculateTipDirection(world, pos, lookVertical.getOpposite())
    if (tipDirection === null) return null
    const thickness = calculateDripstoneThickness(
      world,
      pos,
      tipDirection,
      !context.isSecondaryUseActive()
    )
    return withProps(name, {
      vertical_direction: tipDirection.name,
      thickness,
      waterlogged: sourceWater
    })
  }
  if (name === 'mangrove_propagule') {
    const hanging = context.isSecondaryUseActive() || !isFaceSturdy(world.getBlockState(pos.below()), Direction.UP, 'full')
    if (hanging && !isFaceSturdy(world.getBlockState(pos.above()), Direction.DOWN, 'full')) return null
    return withProps(name, { hanging, stage: 0, waterlogged: sourceWater })
  }
  if (name === 'big_dripleaf') {
    const above = world.getBlockState(pos.above())
    const aboveIsBig = above.getBlock().name === 'big_dripleaf' || above.getBlock().name === 'big_dripleaf_stem'
    const facing = aboveIsBig && above.hasProperty('facing')
      ? String(above.getValue('facing'))
      : context.getHorizontalDirection().getOpposite().name
    return withProps(name, { facing, waterlogged: sourceWater })
  }
  if (name === 'small_dripleaf') {
    return withProps(name, { half: 'lower', facing: context.getHorizontalDirection().getOpposite().name, waterlogged: sourceWater })
  }
  if (name === 'bamboo') {
    if (!world.getBlockState(pos).getFluidState().isEmpty()) return null
    const below = world.getBlockState(pos.below())
    if (!BAMBOO_PLANTABLE_ON.has(below.getBlock().name)) return null
    if (below.getBlock().name === 'bamboo_sapling') {
      return withProps(name, { age: '0' })
    }
    if (below.getBlock().name === 'bamboo') {
      const age = Number(below.getValue('age') ?? 0) > 0 ? '1' : '0'
      return withProps(name, { age })
    }
    const below2 = world.getBlockState(pos.below(2))
    if (below2.getBlock().name === 'bamboo') {
      return withProps(name, { age: String(below2.getValue('age') ?? '0') })
    }
    return BlockState.fromName('bamboo_sapling')
  }
  if (name === 'kelp') {
    const stateAtPos = world.getBlockState(pos)
    if (!(stateAtPos.getFluidState().isWater() && isFluidSource(stateAtPos))) {
      return null
    }
    return defaultState
  }
  if (name === 'grass_block' || name === 'podzol' || name === 'mycelium') {
    const aboveName = world.getBlockState(pos.above()).getBlock().name
    return withProps(name, {
      snowy: aboveName === 'snow' || aboveName === 'snow_block' || aboveName === 'powder_snow'
    })
  }
  if (name.endsWith('_concrete_powder')) {
    const stateAtPos = world.getBlockState(pos)
    let touchesWater = stateAtPos.getFluidState().isWater()
    if (!touchesWater) {
      for (const dir of Direction.values()) {
        const neighbor = world.getBlockState(pos.relative(dir))
        if (dir === Direction.DOWN) {
          if (!isFaceSturdy(neighbor, Direction.UP, 'full')) {
            if (neighbor.getFluidState().isWater()) { touchesWater = true; break }
          }
          continue
        }
        if (neighbor.getFluidState().isWater()) {
          touchesWater = true
          break
        }
      }
    }
    if (touchesWater) {
      return BlockState.fromName(name.replace(/_concrete_powder$/, '_concrete'))
    }
    return defaultState
  }
  if (name === 'leaves' || isLeavesName(name)) {
    return leafState(name, context, sourceWater)
  }
  if (name === 'note_block') {
    return defaultState
  }
  // Blocks with a 4-way facing property but no special override above.
  if (present.has('facing') && !hasSixWayFacing(name)) {
    if (name === 'ladder') {
      return ladderState(name, context, sourceWater)
    }
    if (name === 'lightning_rod' || name === 'end_rod') {
      return defaultState
    }
    if (name === 'campfire' || name === 'soul_campfire') {
      return defaultState
    }
    // Directional blocks whose getStateForPlacement is inherited from HorizontalDirectionalBlock
    // are not placeable as items without their own override; default to opposite player facing
    // only where the vanilla class does so via the explicit list above.
  }
  if (present.has('waterlogged')) {
    return withProps(name, { waterlogged: sourceWater })
  }
  return defaultState
}

function tripwireConnects (world: WorldLike, pos: BlockPos, dir: Direction): boolean {
  const neighbor = world.getBlockState(pos.relative(dir))
  const name = neighbor.getBlock().name
  if (name === 'tripwire_hook') {
    const facing = Direction.byName(String(neighbor.getValue('facing')))
    return facing !== null && facing === dir.getOpposite()
  }
  return name === 'tripwire'
}

function hasSixWayFacing (name: string): boolean {
  return name === 'dispenser' || name === 'dropper' || name === 'observer' ||
    name === 'piston' || name === 'sticky_piston' || name === 'barrel' ||
    name === 'command_block' || name === 'repeating_command_block' ||
    name === 'chain_command_block' || name === 'end_rod' || name === 'lightning_rod' ||
    name === 'jigsaw' || name === 'crafter' || name === 'hopper'
}

function frontAndTop (front: Direction, top: Direction): string {
  if (front.getAxis().isVertical()) {
    switch (front) {
      case Direction.DOWN:
        return `down_${top.name}`
      case Direction.UP:
        return `up_${top.name}`
      default:
        break
    }
  }
  return `${front.name}_${top.name}`
}

function lanternCanSurvive (state: BlockState, world: WorldLike, pos: BlockPos): boolean {
  const hanging = state.getValue('hanging') === true
  if (hanging) {
    return canSupportCenter(world, pos.above(), Direction.DOWN)
  }
  return canSupportCenter(world, pos.below(), Direction.UP)
}

/**
 * Mirrors BlockState#canSurvive for the 1.21.4 blocks that override it; default true.
 */
export function canSurvive (state: BlockState, world: WorldLike, pos: BlockPos): boolean {
  const name = state.getName()
  const below = world.getBlockState(pos.below())
  const above = world.getBlockState(pos.above())
  const belowName = below.getBlock().name
  const aboveName = above.getBlock().name

  if (isCropName(name)) {
    if (name === 'pitcher_crop') {
      if (state.getValue('half') === 'upper') {
        return belowName === 'pitcher_crop' && below.getValue('half') === 'lower'
      }
      return belowName === FARMLAND
    }
    return belowName === FARMLAND
  }
  if (name === 'small_dripleaf') {
    if (state.getValue('half') === 'upper') return true
    return SMALL_DRIPLEAF_PLACEABLE.has(belowName) ||
      (isWaterSourceFluid(world.getBlockState(pos)) && (isDirtTaggable(belowName) || belowName === FARMLAND))
  }
  if (name === 'big_dripleaf') {
    return belowName === 'big_dripleaf' || belowName === 'big_dripleaf_stem' ||
      isBigDripleafPlaceableOn(belowName)
  }
  if (name === 'big_dripleaf_stem') {
    const belowOk = belowName === 'big_dripleaf_stem' || isBigDripleafPlaceableOn(belowName)
    const aboveOk = aboveName === 'big_dripleaf_stem' || aboveName === 'big_dripleaf'
    return belowOk && aboveOk
  }
  if (name === 'azalea' || name === 'flowering_azalea') {
    return isAzaleaPlaceableOn(belowName)
  }
  if (name === 'mangrove_propagule') {
    if (state.getValue('hanging') === true) {
      return isFaceSturdy(above, Direction.DOWN, 'full')
    }
    return belowName === 'mangrove_propagule' || isDirtTaggable(belowName) || belowName === FARMLAND
  }
  if (name === 'bamboo' || name === 'bamboo_sapling') {
    return BAMBOO_PLANTABLE_ON.has(belowName)
  }
  if (name === 'cactus') {
    for (const dir of [Direction.NORTH, Direction.EAST, Direction.SOUTH, Direction.WEST]) {
      const neighbor = world.getBlockState(pos.relative(dir))
      if (!neighbor.isAir() && !neighbor.getFluidState().isLava()) return false
    }
    return (belowName === 'cactus' || isSandTaggable(belowName)) && !isCollisionShapeFullBlock(above)
  }
  if (name === 'sugar_cane') {
    if (belowName === 'sugar_cane') return true
    if (!isDirtTaggable(belowName) && !isSandTaggable(belowName)) return false
    const base = pos.below()
    for (const dir of [Direction.NORTH, Direction.EAST, Direction.SOUTH, Direction.WEST]) {
      const neighbor = world.getBlockState(base.relative(dir))
      if (isWaterSourceFluid(neighbor) || neighbor.getBlock().name === 'frosted_ice') return true
    }
    return false
  }
  if (name === 'cocoa') {
    const facing = Direction.byName(String(state.getValue('facing')))
    return facing !== null && JUNGLE_LOGS.has(world.getBlockState(pos.relative(facing)).getBlock().name)
  }
  if (name === 'chorus_plant' || name === 'chorus_flower') {
    if (belowName === 'chorus_plant' || belowName === 'chorus_flower' || belowName === 'end_stone') return true
    for (const dir of [Direction.NORTH, Direction.EAST, Direction.SOUTH, Direction.WEST, Direction.UP]) {
      const n = world.getBlockState(pos.relative(dir)).getBlock().name
      if (n === 'chorus_plant' || n === 'chorus_flower') return true
    }
    return false
  }
  if (isWallHangingSignName(name)) {
    // WallHangingSignBlock does not override canSurvive (BlockBehaviour default true); the
    // flanking-support check in WallHangingSignBlock#canPlace only gates getStateForPlacement.
    return true
  }
  if (name.endsWith('_hanging_sign')) {
    return isFaceSturdy(above, Direction.DOWN, 'center')
  }
  if (isWallSignName(name)) return wallAttachmentCanSurvive(state, world, pos)
  if (name.endsWith('_sign')) return isSolidRender(world, pos.below())
  if (isWallBannerName(name)) return wallAttachmentCanSurvive(state, world, pos)
  if (name.endsWith('_banner')) return isSolidRender(world, pos.below())
  if (isWallSkullName(name)) return wallAttachmentCanSurvive(state, world, pos)
  if (isSkullName(name)) return isSolidRender(world, pos.below())
  if (isWallTorchName(name)) return wallAttachmentCanSurvive(state, world, pos)
  if (name === 'torch' || name === 'redstone_torch' || name === 'soul_torch') {
    return canSupportCenter(world, pos.below(), Direction.UP)
  }
  if (name === 'ladder') {
    const facing = Direction.byName(String(state.getValue('facing')))
    return facing !== null && canAttachTo(world, pos, facing.getOpposite())
  }
  if (name === 'lever' || name.endsWith('_button') || name === 'grindstone') {
    return faceAttachedCanSurvive(state, world, pos)
  }
  if (name === 'lantern' || name === 'soul_lantern') return lanternCanSurvive(state, world, pos)
  if (name === 'bell') return bellCanSurvive(state, world, pos)
  if (name === 'repeater' || name === 'comparator') {
    return isSolidRender(world, pos.below())
  }
  if (name === 'redstone_wire') {
    return isFaceSturdy(below, Direction.UP, 'full') || belowName === 'hopper'
  }
  if (name === 'rail' || name === 'powered_rail' || name === 'detector_rail' || name === 'activator_rail') {
    return isSolidRender(world, pos.below())
  }
  if (name.endsWith('_pressure_plate')) {
    return isSolidRender(world, pos.below()) || isFaceSturdy(below, Direction.UP, 'center')
  }
  if (name === 'tripwire_hook') return wallAttachmentCanSurvive(state, world, pos)
  if (name === 'tripwire') return true
  if (name === 'candle' || name.endsWith('_candle')) {
    return canSupportCenter(world, pos.below(), Direction.UP)
  }
  if (name.endsWith('_candle_cake')) return belowName.endsWith('_cake')
  if (name.endsWith('_cake')) return isSolidRender(world, pos.below())
  if (name === 'pale_moss_carpet') {
    if (state.getValue('bottom') === true) return isSolidRender(world, pos.below()) || belowName.includes('moss')
    return belowName === name || belowName === 'moss_block' || belowName === 'pale_moss_block'
  }
  if (name === 'moss_carpet') return isSolidRender(world, pos.below())
  if (name === 'carpet' || name.endsWith('_carpet')) return !below.isAir()
  if (isMultifaceBlockName(name)) {
    // MultifaceBlock#canSurvive: at least one face set, every set face supported by either the
    // neighbour's support or collision shape (same predicate as placement/updateShape).
    let any = false
    for (const dir of Direction.values()) {
      if (!state.hasProperty(dir.name) || state.getValue(dir.name) !== true) continue
      if (!canAttachMultiface(world, pos, dir)) return false
      any = true
    }
    return any
  }
  if (name === 'vine') {
    // VineBlock#canSurvive = q(getUpdatedState(...)): keep faces supported by a neighbour's
    // support/collision face (horizontal also chains under an above vine with the same face),
    // and UP when the block above supports it (updateShape checks the above block's UP face;
    // getStateForPlacement checks its DOWN face, so accept either). Drop unsupported faces and
    // require at least one remaining face.
    for (const dir of Direction.values()) {
      if (!state.hasProperty(dir.name) || state.getValue(dir.name) !== true) continue
      if (dir === Direction.UP) {
        if (isSupportOrCollisionFaceFull(above, Direction.UP) ||
          isSupportOrCollisionFaceFull(above, Direction.DOWN)) {
          return true
        }
        continue
      }
      if (vineCanAttach(world, pos, dir)) return true
    }
    return false
  }
  if (name === 'snow') {
    if (belowName.endsWith('_ice') || belowName === 'packed_ice' || belowName === 'barrier') return false
    return isFaceSturdy(below, Direction.UP, 'full') ||
      (belowName === name && Number(below.getValue('layers') ?? 0) === 8)
  }
  if (name === 'sea_pickle') {
    if (state.getValue('waterlogged') !== true) return false
    return isCollisionShapeFullBlock(below) || belowName === 'sea_pickle' || !below.getFluidState().isEmpty()
  }
  if (name === 'turtle_egg' || name === 'pink_petals') return isSolidRender(world, pos.below())
  if (name === 'hanging_roots' || name === 'pale_hanging_moss' || name === 'spore_blossom') {
    return isFaceSturdy(above, Direction.DOWN, 'full')
  }
  if (name === 'pointed_dripstone') {
    const dirName = String(state.getValue('vertical_direction'))
    const dir = dirName === 'up' ? Direction.UP : Direction.DOWN
    return isValidPointedDripstonePlacement(world, pos, dir)
  }
  if (name === 'kelp') {
    const baseNames = new Set(['kelp', 'kelp_plant', 'seagrass', 'seagrass', 'tall_seagrass', 'sand', 'red_sand', 'gravel', 'clay', ...DIRT_TAG])
    return baseNames.has(belowName) && state.getValue('waterlogged') !== false
  }
  if (name === 'seagrass' || name === 'tall_seagrass') {
    if (name === 'tall_seagrass' && state.getValue('half') === 'upper') {
      return belowName === 'tall_seagrass' && below.getValue('half') === 'lower'
    }
    return isWaterSourceFluid(world.getBlockState(pos))
  }
  if (name.endsWith('_coral_wall_fan')) return wallAttachmentCanSurvive(state, world, pos)
  if (name.endsWith('_coral') || name.endsWith('_coral_fan')) {
    return isFaceSturdy(below, Direction.UP, 'full') || isWaterSourceFluid(world.getBlockState(pos))
  }
  if (name.endsWith('_door')) {
    if (state.getValue('half') === 'lower') {
      return isFaceSturdy(below, Direction.UP, 'full')
    }
    return belowName === name
  }
  if (name === 'dirt_path' || name === 'farmland') {
    return above.isAir() || !isCollisionShapeFullBlock(above)
  }
  if (name === 'lily_pad') return isWaterSourceFluid(world.getBlockState(pos))
  if (name === 'frogspawn') return isWaterSourceFluid(world.getBlockState(pos))
  if (name === 'cave_vines' || name === 'cave_vines_plant') {
    return isFaceSturdy(above, Direction.DOWN, 'full')
  }
  if (isBushBlockName(name)) {
    return isDirtTaggable(belowName) || belowName === FARMLAND ||
      (name === 'dead_bush' && isSandTaggable(belowName)) ||
      (name === 'sweet_berry_bush' && (isDirtTaggable(belowName) || isSandTaggable(belowName) || belowName === FARMLAND))
  }
  return true
}

const BUSH_BLOCK_NAMES = new Set([
  'short_grass', 'fern', 'dead_bush', 'dandelion', 'poppy', 'blue_orchid', 'allium',
  'azure_bluet', 'red_tulip', 'orange_tulip', 'white_tulip', 'pink_tulip', 'oxeye_daisy',
  'cornflower', 'lily_of_the_valley', 'wither_rose', 'torchflower', 'open_eyeblossom',
  'closed_eyeblossom', 'sunflower', 'lilac', 'rose_bush', 'peony', 'tall_grass',
  'large_fern', 'pitcher_plant', 'oak_sapling', 'spruce_sapling', 'birch_sapling',
  'jungle_sapling', 'acacia_sapling', 'dark_oak_sapling', 'pale_oak_sapling',
  'cherry_sapling', 'crimson_roots', 'warped_roots', 'nether_sprouts',
  'crimson_fungus', 'warped_fungus', 'sweet_berry_bush', 'spore_blossom',
  'cave_vines', 'cave_vines_plant', 'flowering_azalea_leaves', 'lily_of_the_valley'
])

function isBushBlockName (name: string): boolean {
  return BUSH_BLOCK_NAMES.has(name)
}
