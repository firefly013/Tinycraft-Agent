// Runtime physics extension for mineflayer / prismarine-physics 1.11 on Minecraft 1.21.4.
//
// prismarine-physics 1.11 has no swimming state, no swim pose eye height/hitbox, and its water
// travel is missing the 1.21.4 Player.travel swim pull, sprinting water drag (0.9) and the
// sprinting skip of applyFluidMovingSpeed. This module wraps bot.physics.simulatePlayer to:
//   1. steer state.yaw/pitch with Baritone's look target (equivalent to RotationMoveEvent),
//   2. maintain the 1.21.4 swimming flag / pose / eye height / underwater / fluid height fields
//      on bot.entity so Baritone's allowSwimming & waterline code has the same data as vanilla,
//   3. patch the prismarine-physics water travel numbers to the 1.21.4 vanilla ones,
//   4. translate a fresh jump press while airborne with an equipped elytra into the vanilla
//      start_fall_flying entity_action + fall-flying state (LocalPlayer.aiStep bridge), which
//      mineflayer's physics plugin never sends; Baritone's elytraAutoJump takeoff relies on it.
// Vanilla references (Mojang/Yarn 1.21.4):
//   LocalPlayer.aiStep / Player.tryToStartFallFlying / Player.canGlide /
//   LivingEntity.canGlide / LivingEntity.canGlideUsing / LivingEntity.onClimbable,
//   Entity.baseTick / updateWaterState / checkWaterState / updateSubmergedInWaterState /
//   updateSwimming (baritone MixinEntity.allowSwimStart redirects isUnderWater there),
//   Player.updatePlayerPose / getBaseDimensions (POSE_DIMENSIONS eye heights 0.4 / 1.27 / 1.62),
//   Player.travel (swim pitch pull, SWIM_PULL 0.06 / SWIM_PULL_STEEP 0.085 / SWIM_STEEP_LOOK -0.2),
//   LivingEntity.travel water branch (horizontal inertia 0.9f sprinting / 0.8f walking,
//   water_movement_efficiency attribute from Depth Strider 0.33333334f/level, movement_speed
//   attribute for acceleration, dolphins grace 0.96f) and applyFluidMovingSpeed /
//   getFluidFallingAdjustedMovement (no gravity while sprinting; slow falling 0.01f gravity and
//   the -0.003 clamp band), LivingEntity.tickMovement jump-in-fluid (jumpFromGround 0.42 /
//   swimUpward 0.04 / jumping cooldown), climbable travel (o() horizontal clamp ±0.15 and
//   sneak hold; post-move climb jump delta.y = 0.2 for #climbable blocks and open trapdoors over
//   ladders, with gravity and 0.98f air drag), and Baritone Movement.java's waterline constants.
//   Known residual ordering gap: vanilla baseTick applies the fluid current push and zeroes
//   |velocity| < 0.003 before tickMovement, while the extension pre-applies the jump/swim-pull
//   deltas before prismarine's simulatePlayer runs its push/threshold; horizontal water flow is
//   unaffected (additive), vertical flow and sub-0.003 pre-step values can differ.

import { Vec3 } from 'vec3'
import registryFactory from 'prismarine-registry'
import { Rotation } from '../api/utils/Rotation'
import type { LookEntityOutput } from '../behavior/LookBehavior'

export type LookTargetMode = 'CLIENT' | 'SERVER' | 'NONE'

export interface LookTarget {
  readonly rotation: Rotation
  readonly mode: LookTargetMode
  /** Optional post-packet rotation write-back (e.g. smoothLook average). */
  readonly postRotation?: Rotation | null
}

export type LookTargetProvider = () => LookTarget | null

export interface PhysicsExtension extends LookEntityOutput {
  readonly installed: boolean
  setLookTarget(target: LookTarget | null): void
  getLookTarget(): LookTarget | null
  /** Apply a look target to bot.entity according to Target.Mode, scheduling restore via process.nextTick. */
  applyLookTarget(target: LookTarget | null): void
  applyEntityRotation(yaw: number, pitch: number): void
  setEntityRotationDirect(yaw: number, pitch: number): void
  getEntityRotation(): Rotation
  restoreEntityRotationAfterPacket(yaw: number, pitch: number): void
  setAllowSwimStart(fn: (() => boolean) | null): void
  /**
   * MixinClientPlayerEntity#isKeyDown equivalent: returns the effective sprint key state
   * (PathingBehavior#onPlayerSprintState override) or null to fall back to the real key.
   */
  setSprintKeyOverride(fn: (() => boolean | null) | null): void
  /**
   * Recompute the entity's pose/eye height from the current control state and the last
   * simulated world. Baritone applies forced controls during the physicsTick handler after the
   * physics simulation for that tick; without this refresh, ray traces done later in the same
   * tick (block place/break helpers in process.nextTick) would use the previous tick's sneak
   * eye height while the control-state packet sent to the server describes the new pose.
   */
  syncEntityPoseFromControls(): void
  setAutoApply(enabled: boolean): void
  uninstall(): void
}

interface VecLike {
  x: number
  y: number
  z: number
}

interface BlockLike {
  type?: number
  name?: string
  metadata?: number
  stateId?: number
  isWaterlogged?: boolean
  getProperties?(): Record<string, unknown>
  shapes?: number[][]
  boundingBox?: string
}

interface WorldLike {
  getBlock(pos: Vec3): BlockLike | null
}

interface EntityLike {
  id?: number
  position: Vec3
  velocity: Vec3
  yaw: number
  pitch: number
  onGround: boolean
  width?: number
  height?: number
  eyeHeight?: number
  isInWater?: boolean
  isInLava?: boolean
  isUnderWater?: boolean
  isSwimming?: boolean
  isSprinting?: boolean
  isSneaking?: boolean
  crouching?: boolean
  flying?: boolean
  elytraFlying?: boolean
  pose?: string
  waterHeight?: number
  lavaHeight?: number
  fluidHeight?: { water: number; lava: number }
  effects?: Record<string, unknown>
  vehicle?: unknown
  attributes?: Record<string, unknown>
}

export interface PhysicsBotLike {
  entity: EntityLike
  /** Runtime mineflayer physics object (bot type declares PhysicsOptions; accept both). */
  physics?: unknown
  look?(yaw: number, pitch: number, force?: boolean): unknown
  on?(event: string, listener: (...args: any[]) => void): unknown
  removeListener?(event: string, listener: (...args: any[]) => void): unknown
  getControlState?(control: string): boolean
  controlState?: {
    forward?: boolean
    back?: boolean
    left?: boolean
    right?: boolean
    jump?: boolean
    sprint?: boolean
    sneak?: boolean
  }
  vehicle?: unknown
  inventory?: { slots?: unknown[] }
  getEquipmentDestSlot?(destination: string): number
  abilities?: { flying?: boolean; mayFly?: boolean }
  game?: { gameMode?: string }
  _client?: { write?: (name: string, params: Record<string, unknown>) => unknown }
  elytraFly?: () => unknown
}

interface PhysicsStateLike {
  pos: Vec3
  vel: Vec3
  onGround: boolean
  isInWater?: boolean
  isInLava?: boolean
  isInWeb?: boolean
  isCollidedHorizontally?: boolean
  minorHorizontalCollision?: boolean
  isCollidedVertically?: boolean
  isSprinting?: boolean
  isSwimming?: boolean
  isUnderWater?: boolean
  elytraFlying?: boolean
  jumpTicks?: number
  jumpQueued?: boolean
  fireworkRocketDuration?: number
  flying?: boolean
  yaw: number
  pitch: number
  control?: {
    forward?: boolean
    back?: boolean
    left?: boolean
    right?: boolean
    jump?: boolean
    sprint?: boolean
    sneak?: boolean
  }
  slowFalling?: number
  dolphinsGrace?: number
  depthStrider?: number
  attributes?: unknown
  speed?: number
  slowness?: number
  [key: string]: unknown
}

const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI
const TWO_PI = Math.PI * 2
const F32 = Math.fround

function euclideanMod (value: number, mod: number): number {
  const result = value % mod
  return result < 0 ? result + mod : result
}

/** Minecraft (Baritone) yaw/pitch in degrees -> mineflayer bot.entity radians. */
export function rotationToMineflayer (rotation: Rotation): { yaw: number; pitch: number } {
  const yaw = euclideanMod(Math.PI - rotation.getYaw() * DEG_TO_RAD, TWO_PI)
  const pitch = euclideanMod(-rotation.getPitch() * DEG_TO_RAD + Math.PI, TWO_PI) - Math.PI
  return { yaw, pitch }
}

/** Mineflayer bot.entity radians -> Minecraft (Baritone) yaw/pitch in degrees. */
export function mineflayerToRotation (yaw: number, pitch: number): Rotation {
  const yawDeg = Rotation.normalizeYaw((Math.PI - yaw) * RAD_TO_DEG)
  const pitchDeg = Rotation.clampPitch(-pitch * RAD_TO_DEG)
  return new Rotation(yawDeg, pitchDeg)
}

// Player POSE_DIMENSIONS from vanilla Player.java (1.21.4)
const POSE_DIMENSIONS: Readonly<Record<string, { width: number; height: number; eyeHeight: number }>> = {
  standing: { width: 0.6, height: 1.8, eyeHeight: 1.62 },
  crouching: { width: 0.6, height: 1.5, eyeHeight: 1.27 },
  swimming: { width: 0.6, height: 0.6, eyeHeight: 0.4 },
  fall_flying: { width: 0.6, height: 0.6, eyeHeight: 0.4 },
  spin_attack: { width: 0.6, height: 0.6, eyeHeight: 0.4 },
  sleeping: { width: 0.2, height: 0.2, eyeHeight: 0.2 },
  dying: { width: 0.2, height: 0.2, eyeHeight: 1.62 }
}

function dimensionsForPose (pose: string): { width: number; height: number; eyeHeight: number } {
  return POSE_DIMENSIONS[pose] ?? POSE_DIMENSIONS.standing!
}

interface FluidIds {
  water: number
  flowingWater: number
  lava: number
  waterMinStateId: number
  lavaMinStateId: number
  honey: number
  waterLike: Set<number>
}

let cachedFluidIds: FluidIds | null = null

function getFluidIds (): FluidIds {
  if (cachedFluidIds === null) {
    // Static 1.21.4 table: blocks come from prismarine-registry('1.21.4'), never from bot.registry.
    const registry = registryFactory('1.21.4') as unknown as {
      blocksByName: Record<string, { id: number; minStateId?: number } | undefined>
    }
    const waterLike = new Set<number>()
    for (const name of ['seagrass', 'tall_seagrass', 'kelp', 'kelp_plant', 'bubble_column']) {
      const id = registry.blocksByName[name]?.id
      if (id !== undefined) waterLike.add(id)
    }
    cachedFluidIds = {
      water: registry.blocksByName.water?.id ?? 35,
      flowingWater: registry.blocksByName.flowing_water?.id ?? -1,
      lava: registry.blocksByName.lava?.id ?? 36,
      waterMinStateId: registry.blocksByName.water?.minStateId ?? 86,
      lavaMinStateId: registry.blocksByName.lava?.minStateId ?? 102,
      honey: registry.blocksByName.honey_block?.id ?? -1,
      waterLike
    }
  }
  return cachedFluidIds
}

function isWaterBlock (block: BlockLike | null | undefined): boolean {
  if (block === null || block === undefined) return false
  if (block.isWaterlogged === true) return true
  const ids = getFluidIds()
  if (typeof block.type === 'number') {
    return block.type === ids.water || ids.waterLike.has(block.type)
  }
  return block.name === 'water' || block.name === 'flowing_water'
}

function isLavaBlock (block: BlockLike | null | undefined): boolean {
  if (block === null || block === undefined) return false
  const ids = getFluidIds()
  if (typeof block.type === 'number') {
    return block.type === ids.lava
  }
  return block.name === 'lava' || block.name === 'flowing_lava'
}

function isFluidBlock (block: BlockLike | null | undefined): boolean {
  return isWaterBlock(block) || isLavaBlock(block)
}

/**
 * The block-state level (0 = source, 1..7 flowing, 8+ falling) for actual water/lava blocks.
 * Other blocks that carry a water fluid state (waterlogged blocks, kelp, seagrass, bubble
 * columns, ...) have no fluid level property; their metadata is a state index / age / etc. and
 * must not be interpreted as a level. Returns null for those blocks.
 */
function fluidBlockLevel (block: BlockLike): number | null {
  const ids = getFluidIds()
  const isWater = block.type === ids.water ||
    (block.type === undefined && (block.name === 'water' || block.name === 'flowing_water'))
  const isLava = block.type === ids.lava ||
    (block.type === undefined && (block.name === 'lava' || block.name === 'flowing_lava'))
  if (!isWater && !isLava) {
    return null
  }
  if (typeof block.getProperties === 'function') {
    const properties = block.getProperties()
    if (properties.level !== undefined) {
      const level = Number(properties.level)
      if (Number.isFinite(level)) return level
    }
  }
  if (typeof block.metadata === 'number') {
    return block.metadata
  }
  if (typeof block.stateId === 'number') {
    const minStateId = isWater ? ids.waterMinStateId : ids.lavaMinStateId
    return Math.max(0, block.stateId - minStateId)
  }
  return 0
}

/**
 * FluidState.getHeight(world, pos): 1.0 when the block above holds the same fluid, otherwise
 * level / 9 for water/lava source & flowing states. Waterlogged blocks and water-like plants
 * (kelp, seagrass, bubble column, ...) are full-source water (8/9, or 1.0 with water above).
 */
function fluidSurfaceHeight (
  world: WorldLike,
  block: BlockLike,
  x: number,
  y: number,
  z: number,
  matcher: (block: BlockLike | null | undefined) => boolean
): number {
  const above = world.getBlock(new Vec3(x, y + 1, z))
  if (matcher(above)) {
    return 1.0
  }
  const level = fluidBlockLevel(block)
  if (level === null) {
    return 8 / 9
  }
  const depth = level >= 8 ? 0 : level
  return (8 - depth) / 9
}

interface FluidScan {
  touching: boolean
  height: number
}

/**
 * Entity.updateMovementInFluid: scan the player box contracted by 0.001, a fluid block counts
 * when its surface is at or above the box bottom; height is surface - box.minY.
 */
function scanFluid (
  world: WorldLike,
  pos: VecLike,
  height: number,
  matcher: (block: BlockLike | null | undefined) => boolean
): FluidScan {
  const halfWidth = 0.3
  const boxMinX = pos.x - halfWidth + 0.001
  const boxMaxX = pos.x + halfWidth - 0.001
  const boxMinY = pos.y + 0.001
  const boxMaxY = pos.y + height - 0.001
  const boxMinZ = pos.z - halfWidth + 0.001
  const boxMaxZ = pos.z + halfWidth - 0.001

  let touching = false
  let fluidHeight = 0
  const cursor = new Vec3(0, 0, 0)
  for (let x = Math.floor(boxMinX); x < Math.ceil(boxMaxX); x++) {
    for (let y = Math.floor(boxMinY); y < Math.ceil(boxMaxY); y++) {
      for (let z = Math.floor(boxMinZ); z < Math.ceil(boxMaxZ); z++) {
        cursor.set(x, y, z)
        const block = world.getBlock(cursor)
        if (!matcher(block)) continue
        const surface = y + fluidSurfaceHeight(world, block!, x, y, z, matcher)
        if (surface >= boxMinY) {
          touching = true
          fluidHeight = Math.max(surface - boxMinY, fluidHeight)
        }
      }
    }
  }
  return { touching, height: fluidHeight }
}

/**
 * Entity.updateSubmergedInWaterState (1.21.4): checks the fluid at
 * d0 = getEyeY() - 0.1111111119389534 (1/9 below the eye) and marks the eye submerged when the
 * block surface at floor(d0) is strictly above d0. isUnderWater is that flag alone (no
 * isInWater conjunction).
 */
const EYE_SUBMERGED_OFFSET = 0.1111111119389534

function isEyeSubmergedInWater (world: WorldLike, pos: VecLike, eyeHeight: number): boolean {
  const eyeY = pos.y + eyeHeight - EYE_SUBMERGED_OFFSET
  const blockX = Math.floor(pos.x)
  const blockY = Math.floor(eyeY)
  const blockZ = Math.floor(pos.z)
  const block = world.getBlock(new Vec3(blockX, blockY, blockZ))
  if (!isWaterBlock(block)) return false
  const surface = blockY + fluidSurfaceHeight(world, block!, blockX, blockY, blockZ, isWaterBlock)
  return surface > eyeY
}

const FLOAT_0_5 = F32(0.5)
const FLOAT_0_42 = F32(0.42)

function isHoneyBlock (block: BlockLike | null | undefined): boolean {
  if (block === null || block === undefined) return false
  if (typeof block.type === 'number' && block.type === getFluidIds().honey) return true
  return block.name === 'honey_block'
}

/**
 * BlockBehaviour#getJumpFactor for the blocks with a non-default factor in 1.21.4: only
 * honey_block (0.5f, set via properties .c(0.5f)). Entity.jumpPowerScale checks the block at
 * the entity position first and falls back to the block 0.500001 below (BlockPos.containing(y -
 * 0.500001)).
 */
interface SupportingBlock {
  x: number
  y: number
  z: number
  block: BlockLike
}

/**
 * Level.findSupportingBlock for the thin slice just below the entity box (Entity.updateSupportingBlockPos
 * passes playerBB shrunk to [minY - 1e-6, minY]). Picks the block whose collision shape intersects the
 * slice, nearest to the entity position by block center distance; this is what makes a honey block
 * under the edge of the player box count even when the player center is over adjacent air.
 */
function findSupportingBlock (world: WorldLike, pos: VecLike, halfWidth: number): SupportingBlock | null {
  const minX = pos.x - halfWidth
  const maxX = pos.x + halfWidth
  const minZ = pos.z - halfWidth
  const maxZ = pos.z + halfWidth
  const sliceMinY = pos.y - 1e-6
  const sliceMaxY = pos.y
  let best: SupportingBlock | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  const cursor = new Vec3(0, 0, 0)
  for (let y = Math.floor(sliceMinY); y <= Math.floor(sliceMaxY); y++) {
    for (let x = Math.floor(minX); x <= Math.floor(maxX); x++) {
      for (let z = Math.floor(minZ); z <= Math.floor(maxZ); z++) {
        cursor.set(x, y, z)
        const block = world.getBlock(cursor)
        if (block === null || block === undefined || !Array.isArray(block.shapes)) continue
        let intersects = false
        for (const shape of block.shapes) {
          if (shape.length < 6) continue
          const boxMinX = x + shape[0]!
          const boxMinY = y + shape[1]!
          const boxMinZ = z + shape[2]!
          const boxMaxX = x + shape[3]!
          const boxMaxY = y + shape[4]!
          const boxMaxZ = z + shape[5]!
          if (boxMaxX > minX && boxMinX < maxX &&
              boxMaxY > sliceMinY && boxMinY < sliceMaxY &&
              boxMaxZ > minZ && boxMinZ < maxZ) {
            intersects = true
            break
          }
        }
        if (!intersects) continue
        const dx = (x + 0.5) - pos.x
        const dy = (y + 0.5) - pos.y
        const dz = (z + 0.5) - pos.z
        const distance = dx * dx + dy * dy + dz * dz
        if (distance < bestDistance) {
          bestDistance = distance
          best = { x, y, z, block }
        }
      }
    }
  }
  return best
}

function isWallOrFenceGate (block: BlockLike | null | undefined): boolean {
  const name = typeof block?.name === 'string' ? block.name : ''
  return name === 'wall' || name.endsWith('_wall') || name.endsWith('_fence_gate')
}

/**
 * Entity.jumpPowerScale (bum.java:734-766 aS/e): feet block's jump factor first; otherwise the
 * block 0.500001 below, using the supporting block's x/z when present. For walls/fence gates
 * e(0.500001) keeps the supporting block's own y. Only honey_block has a non-default factor (0.5f).
 */
function jumpFactorAt (world: WorldLike, pos: VecLike, halfWidth: number): number {
  const feet = world.getBlock(new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)))
  if (isHoneyBlock(feet)) return FLOAT_0_5
  const support = findSupportingBlock(world, pos, halfWidth)
  let belowPos: Vec3
  if (support !== null) {
    belowPos = isWallOrFenceGate(support.block)
      ? new Vec3(support.x, support.y, support.z)
      : new Vec3(support.x, Math.floor(pos.y - F32(0.500001)), support.z)
  } else {
    belowPos = new Vec3(
      Math.floor(pos.x),
      Math.floor(pos.y - F32(0.500001)),
      Math.floor(pos.z)
    )
  }
  return isHoneyBlock(world.getBlock(belowPos)) ? FLOAT_0_5 : 1
}

function resolveJumpStrength (state: PhysicsStateLike, bot: PhysicsBotLike): number {
  const attributes = state.attributes ?? bot.entity.attributes
  const attr = findAttribute(attributes, 'jump_strength')
  const base = attr === undefined
    ? FLOAT_0_42
    : finiteNumber(attr.value) ?? finiteNumber(attr.base) ?? FLOAT_0_42
  const value = applyAttributeModifiers(base, parseAttributeModifiers(attr))
  return Math.min(32, Math.max(0, value))
}

/**
 * LivingEntity.jumpFromGround (1.21.4): jump velocity = float(jump_strength attribute) *
 * jump factor + 0.1f * jump-boost amplifier(+1), taking the max with existing upward velocity;
 * sprinting adds a 0.2 horizontal impulse along the look direction. Prismarine-physics 1.11
 * hardcodes 0.42, uses honey's 0.4 speed factor as its jump factor, and ignores the attribute.
 */
function applyGroundJump (
  state: PhysicsStateLike,
  world: WorldLike,
  hasWorld: boolean,
  bot: PhysicsBotLike,
  halfWidth: number
): void {
  const jumpFactor = hasWorld ? jumpFactorAt(world, state.pos, halfWidth) : 1
  const jumpStrength = F32(resolveJumpStrength(state, bot))
  let jumpPower = F32(jumpStrength * jumpFactor)
  const jumpBoost = finiteNumber(state.jumpBoost) ?? 0
  if (jumpBoost > 0) jumpPower = F32(jumpPower + F32(F32(0.1) * jumpBoost))
  if (jumpPower <= 1e-5) return
  state.vel.y = Math.max(jumpPower, state.vel.y)
  if (state.isSprinting) {
    const yaw = Math.PI - state.yaw
    state.vel.x -= Math.sin(yaw) * 0.2
    state.vel.z += Math.cos(yaw) * 0.2
  }
}

function blockAtFeetIsWater (world: WorldLike, pos: VecLike): boolean {
  const block = world.getBlock(new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)))
  return isWaterBlock(block)
}

/**
 * prismarine-physics updateSprinting for 1.21.4 (sneakStopsSprinting=false,
 * sprintSurvivesMinorCollision=true). Used before updateSwimming so the same tick's control
 * inputs can latch swimming, matching Baritone's sprint key behaviour.
 */
function computeSprinting (
  state: PhysicsStateLike,
  control: NonNullable<PhysicsStateLike['control']>
): boolean {
  const hasForwardImpulse = Boolean(control.forward && !control.back)
  let sprinting = Boolean(state.isSprinting)
  if (!control.sprint) {
    return false
  }
  if (!sprinting && control.sprint && hasForwardImpulse && !control.sneak) {
    sprinting = true
  }
  if (sprinting) {
    const collided = Boolean(state.isCollidedHorizontally) && !Boolean(state.minorHorizontalCollision)
    if (!hasForwardImpulse || collided) {
      sprinting = false
    }
  }
  return sprinting
}

function collidesWithPose (world: WorldLike, pos: VecLike, pose: string): boolean {
  const dims = dimensionsForPose(pose)
  const halfWidth = dims.width / 2
  const minX = pos.x - halfWidth + 1e-7
  const maxX = pos.x + halfWidth - 1e-7
  const minY = pos.y + 1e-7
  const maxY = pos.y + dims.height - 1e-7
  const minZ = pos.z - halfWidth + 1e-7
  const maxZ = pos.z + halfWidth - 1e-7
  const cursor = new Vec3(0, 0, 0)
  for (let x = Math.floor(minX); x <= Math.floor(maxX); x++) {
    for (let y = Math.floor(minY); y <= Math.floor(maxY); y++) {
      for (let z = Math.floor(minZ); z <= Math.floor(maxZ); z++) {
        cursor.set(x, y, z)
        const block = world.getBlock(cursor)
        if (block === null || block === undefined || !Array.isArray(block.shapes)) continue
        for (const shape of block.shapes) {
          if (shape.length < 6) continue
          const boxMinX = x + shape[0]!
          const boxMinY = y + shape[1]!
          const boxMinZ = z + shape[2]!
          const boxMaxX = x + shape[3]!
          const boxMaxY = y + shape[4]!
          const boxMaxZ = z + shape[5]!
          if (boxMaxX > minX && boxMinX < maxX && boxMaxY > minY && boxMinY < maxY && boxMaxZ > minZ && boxMinZ < maxZ) {
            return true
          }
        }
      }
    }
  }
  return false
}

/**
 * Player.updatePlayerPose (vanilla 1.21.4): SWIMMING/FALL_FLYING have 0.6x0.6 hitbox and 0.4 eye
 * height, CROUCHING 1.5 height / 1.27 eye height, STANDING 1.8 / 1.62. simulatePlayer swaps
 * prismarine's playerHeight/playerHalfWidth to match the pose (0.6 / 1.5 / 1.8).
 */
function updatePose (
  world: WorldLike,
  pos: VecLike,
  previousPose: string,
  swimming: boolean,
  fallFlying: boolean,
  sneaking: boolean,
  flying: boolean
): string {
  const canChangeIntoSwimming = !collidesWithPose(world, pos, 'swimming')
  if (!canChangeIntoSwimming) {
    return previousPose
  }
  let pose: string
  if (fallFlying) {
    pose = 'fall_flying'
  } else if (swimming) {
    pose = 'swimming'
  } else if (sneaking && !flying) {
    pose = 'crouching'
  } else {
    pose = 'standing'
  }
  if (pose === 'standing' || pose === 'crouching') {
    if (collidesWithPose(world, pos, pose)) {
      pose = 'crouching'
      if (collidesWithPose(world, pos, 'crouching')) {
        pose = 'swimming'
      }
    }
  }
  return pose
}

// --- 1.21.4 attributes / enchantments used by LivingEntity.travel ---------------------------
// Float literals in the vanilla source are kept at float32 precision (Math.fround) wherever
// Java performs float arithmetic, because these values feed the per-tick movement integration.

const FLOAT_0_8 = F32(0.8)
const FLOAT_0_9 = F32(0.9)
const FLOAT_0_96 = F32(0.96)
const FLOAT_0_02 = F32(0.02)
const FLOAT_0_54600006 = F32(0.54600006)
const FLOAT_0_1 = F32(0.1)
const FLOAT_0_2 = F32(0.2)
const FLOAT_0_3 = F32(0.3)
const FLOAT_NEG_0_15 = F32(-0.15)
const FLOAT_DEPTH_STRIDER_STEP = F32(0.33333334)
const SPRINTING_UUID = '662a6b8d-da3e-4c1c-8813-96ea6097278d'
const FALLING_BAND_LEGACY = 0.005
const FALLING_BAND_HALF = 0.003
const FALLING_CLAMPED_Y = -0.003

interface ParsedAttributeModifier {
  id: string
  operation: number
  amount: number
}

interface AttributeInstanceLike {
  value?: unknown
  base?: unknown
  modifiers?: unknown
}

function attributeLeafName (key: string): string {
  const normalized = key.toLowerCase()
  const separator = Math.max(normalized.lastIndexOf(':'), normalized.lastIndexOf('.'))
  return separator === -1 ? normalized : normalized.slice(separator + 1)
}

function findAttribute (attributes: unknown, leafName: string): AttributeInstanceLike | undefined {
  if (attributes === null || attributes === undefined || typeof attributes !== 'object') return undefined
  for (const [key, value] of Object.entries(attributes as Record<string, unknown>)) {
    if (attributeLeafName(key) === leafName && value !== null && typeof value === 'object') {
      return value as AttributeInstanceLike
    }
  }
  return undefined
}

function finiteNumber (value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 1.21.4 attribute modifier ids are ResourceLocations; also accept unnamespaced/legacy UUIDs. */
function attributeModifierPath (id: string): string {
  const normalized = id.trim().toLowerCase()
  if (normalized === SPRINTING_UUID) return 'sprinting'
  const separator = normalized.indexOf(':')
  return separator === -1 ? normalized : normalized.slice(separator + 1)
}

function parseAttributeModifiers (attr: AttributeInstanceLike | undefined): ParsedAttributeModifier[] {
  if (attr === undefined || !Array.isArray(attr.modifiers)) return []
  const out: ParsedAttributeModifier[] = []
  for (const raw of attr.modifiers as unknown[]) {
    if (raw === null || raw === undefined || typeof raw !== 'object') continue
    const record = raw as Record<string, unknown>
    const operation = finiteNumber(record.operation)
    const amount = finiteNumber(record.amount)
    if (operation === undefined || amount === undefined) continue
    const rawId = record.uuid ?? record.id
    out.push({ id: typeof rawId === 'string' ? rawId.toLowerCase() : '', operation, amount })
  }
  return out
}

/** AttributeInstance.getValue: add_value, add_multiplied_base, then add_multiplied_total. */
function applyAttributeModifiers (base: number, modifiers: ParsedAttributeModifier[]): number {
  let x = base
  for (const modifier of modifiers) {
    if (modifier.operation === 0) x += modifier.amount
  }
  let y = x
  for (const modifier of modifiers) {
    if (modifier.operation === 1) y += x * modifier.amount
  }
  for (const modifier of modifiers) {
    if (modifier.operation === 2) y *= 1 + modifier.amount
  }
  return y
}

/**
 * Player.fp() / getAttributeValue(MOVEMENT_SPEED). The local client maintains the sprinting
 * attribute modifier itself (LivingEntity.setSprinting); Speed/Slowness are applied locally from
 * the active effects as add_multiplied_total modifiers (MobEffects attribute templates).
 */
function resolveMovementSpeed (state: PhysicsStateLike, bot: PhysicsBotLike, isSprinting: boolean): number {
  const attributes = state.attributes ?? bot.entity.attributes
  const attr = findAttribute(attributes, 'movement_speed')
  const base = attr === undefined
    ? FLOAT_0_1
    : finiteNumber(attr.value) ?? finiteNumber(attr.base) ?? FLOAT_0_1
  const speedLevel = finiteNumber(state.speed) ?? 0
  const slownessLevel = finiteNumber(state.slowness) ?? 0
  const modifiers: ParsedAttributeModifier[] = []
  for (const modifier of parseAttributeModifiers(attr)) {
    const path = attributeModifierPath(modifier.id)
    if (path === 'sprinting') continue
    if (speedLevel > 0 && path === 'effect.speed') continue
    if (slownessLevel > 0 && path === 'effect.slowness') continue
    modifiers.push(modifier)
  }
  if (isSprinting) modifiers.push({ id: SPRINTING_UUID, operation: 2, amount: FLOAT_0_3 })
  if (speedLevel > 0) modifiers.push({ id: 'effect.speed', operation: 2, amount: FLOAT_0_2 * speedLevel })
  if (slownessLevel > 0) modifiers.push({ id: 'effect.slowness', operation: 2, amount: FLOAT_NEG_0_15 * slownessLevel })
  const value = applyAttributeModifiers(base, modifiers)
  return Math.min(1024, Math.max(0, value))
}

let cachedDepthStriderEnchantId: number | null | undefined

function depthStriderEnchantmentId (): number | null {
  if (cachedDepthStriderEnchantId === undefined) {
    const registry = registryFactory('1.21.4') as unknown as {
      enchantmentsByName?: Record<string, { id?: number } | undefined>
    }
    cachedDepthStriderEnchantId = registry.enchantmentsByName?.depth_strider?.id ?? null
  }
  return cachedDepthStriderEnchantId
}

function collectEnchantmentEntries (value: unknown, out: Record<string, unknown>[], depth = 0): void {
  if (value === null || value === undefined || depth > 4) return
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item === null || item === undefined || typeof item !== 'object') continue
      const record = item as Record<string, unknown>
      if ('name' in record || 'id' in record || 'lvl' in record || 'level' in record) {
        out.push(record)
      }
      for (const key of ['enchantments', 'Enchantments', 'ench', 'stored_enchantments', 'StoredEnchantments']) {
        if (key in record) collectEnchantmentEntries(record[key], out, depth + 1)
      }
    }
    return
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    for (const key of ['enchantments', 'Enchantments', 'ench', 'stored_enchantments', 'StoredEnchantments']) {
      if (key in record) collectEnchantmentEntries(record[key], out, depth + 1)
    }
  }
}

function depthStriderLevelFromItem (item: unknown): number {
  if (item === null || item === undefined || typeof item !== 'object') return 0
  const record = item as Record<string, unknown>
  const candidates: unknown[] = []
  try {
    // prismarine-item defines enchants as a getter that can throw for unknown item shapes.
    if (record.enchants !== undefined) candidates.push(record.enchants)
  } catch {
    // Unreadable enchants getter; componentMap/nbt fallbacks below still apply.
  }
  try {
    const componentMap = record.componentMap
    if (componentMap !== null && componentMap !== undefined &&
        typeof (componentMap as { get?: unknown }).get === 'function') {
      const component = (componentMap as { get(key: string): unknown }).get('enchantments') as { data?: unknown } | undefined
      if (component?.data !== undefined) candidates.push(component.data)
    }
  } catch {
    // Unreadable component map; other sources still apply.
  }
  if (Array.isArray(record.components)) {
    for (const component of record.components) {
      if (component === null || component === undefined || typeof component !== 'object') continue
      if ((component as { type?: unknown }).type === 'enchantments') {
        candidates.push((component as { data?: unknown }).data)
      }
    }
  }
  try {
    if (record.enchantments !== undefined) candidates.push(record.enchantments)
  } catch {
    // Unreadable enchantments getter.
  }
  const entries: Record<string, unknown>[] = []
  for (const candidate of candidates) collectEnchantmentEntries(candidate, entries)
  let maxLevel = 0
  const enchantId = depthStriderEnchantmentId()
  for (const entry of entries) {
    const rawName = typeof entry.name === 'string'
      ? entry.name
      : typeof entry.id === 'string'
        ? entry.id
        : undefined
    const matches = rawName !== undefined
      ? rawName.toLowerCase().includes('depth_strider')
      : (typeof entry.id === 'number' && enchantId !== null && entry.id === enchantId)
    if (!matches) continue
    const level = finiteNumber(entry.level) ?? finiteNumber(entry.lvl)
    if (level !== undefined && level > maxLevel) maxLevel = level
  }
  return maxLevel
}

function depthStriderLevelFromBot (bot: PhysicsBotLike): number | null {
  const slots = bot.inventory?.slots
  if (!Array.isArray(slots)) return null
  const boots = slots[8]
  if (boots === null || boots === undefined) return 0
  return depthStriderLevelFromItem(boots)
}

/**
 * LivingEntity.travel water branch h value: (float) getAttributeValue(WATER_MOVEMENT_EFFICIENCY).
 * Depth Strider (1.21.4 data) adds a linear add_value modifier: base 0.33333334 per level above
 * first; the attribute range clamps to [0, 1]. Mineflayer's own PlayerState reads legacy boots.nbt,
 * which is null for 1.21.4 component items, so read the boots enchants / component map directly.
 */
function resolveWaterMovementEfficiency (state: PhysicsStateLike, bot: PhysicsBotLike): number {
  const attributes = state.attributes ?? bot.entity.attributes
  const attr = findAttribute(attributes, 'water_movement_efficiency')
  const base = attr === undefined
    ? 0
    : finiteNumber(attr.value) ?? finiteNumber(attr.base) ?? 0
  const modifiers = parseAttributeModifiers(attr)
  let hasDepthStriderModifier = false
  for (const modifier of modifiers) {
    if (modifier.id.includes('depth_strider')) hasDepthStriderModifier = true
  }
  let level = 0
  const stateLevel = finiteNumber(state.depthStrider) ?? 0
  if (stateLevel > 0) level = Math.max(level, stateLevel)
  const bootsLevel = depthStriderLevelFromBot(bot)
  if (bootsLevel !== null && bootsLevel > 0) level = Math.max(level, bootsLevel)
  if (!hasDepthStriderModifier && level > 0) {
    const amount = F32(FLOAT_DEPTH_STRIDER_STEP + F32(FLOAT_DEPTH_STRIDER_STEP * F32(level - 1)))
    modifiers.push({ id: 'minecraft:enchantment.depth_strider', operation: 0, amount })
  }
  const value = applyAttributeModifiers(base, modifiers)
  return F32(Math.min(1, Math.max(0, value)))
}

function resolveGravity (state: PhysicsStateLike, bot: PhysicsBotLike): number {
  const attributes = state.attributes ?? bot.entity.attributes
  const attr = findAttribute(attributes, 'gravity')
  if (attr === undefined) return 0.08
  const base = finiteNumber(attr.value) ?? finiteNumber(attr.base) ?? 0.08
  return Math.min(1, Math.max(-1, applyAttributeModifiers(base, parseAttributeModifiers(attr))))
}

interface VanillaWaterTravelParams {
  drag: number
  acceleration: number
}

function computeVanillaWaterTravelParams (
  state: PhysicsStateLike,
  bot: PhysicsBotLike,
  isSprinting: boolean,
  onGround: boolean
): VanillaWaterTravelParams {
  let efficiency = resolveWaterMovementEfficiency(state, bot)
  if (!onGround) efficiency = F32(efficiency * 0.5)
  let drag = isSprinting ? FLOAT_0_9 : FLOAT_0_8
  let acceleration = FLOAT_0_02
  if (efficiency > 0) {
    drag = F32(drag + F32(F32(FLOAT_0_54600006 - drag) * efficiency))
    const speedFloat = F32(resolveMovementSpeed(state, bot, isSprinting))
    acceleration = F32(acceleration + F32(F32(speedFloat - acceleration) * efficiency))
  }
  if ((finiteNumber(state.dolphinsGrace) ?? 0) > 0) drag = FLOAT_0_96
  return { drag, acceleration }
}

function physicsNumber (physics: unknown, key: string, fallback: number): number {
  if (physics === null || physics === undefined || typeof physics !== 'object') return fallback
  const value = (physics as Record<string, unknown>)[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

interface PrismarineWaterProperties {
  inertia: number
  acceleration: number
}

/**
 * Exact replica of the prismarine-physics 1.11 water-branch blend inputs. The wrapper
 * temporarily sets physics.waterInertia = 0.8f and physics.liquidAcceleration = 0.02f for the
 * wrapped call (the same float literals vanilla uses), so the blend base is 0.8f/0.02f.
 */
function prismarineWaterProperties (
  state: PhysicsStateLike,
  onGround: boolean
): PrismarineWaterProperties {
  let inertia = FLOAT_0_8
  let acceleration = FLOAT_0_02
  const depthStrider = finiteNumber(state.depthStrider) ?? 0
  let strider = Math.min(depthStrider, 3)
  if (!onGround) strider *= 0.5
  if (strider > 0) {
    inertia += (0.546 - inertia) * strider / 3
    acceleration += (0.7 - acceleration) * strider / 3
  }
  if ((finiteNumber(state.dolphinsGrace) ?? 0) > 0) inertia = 0.96
  return { inertia, acceleration }
}

function prismarineInputDirection (
  state: PhysicsStateLike,
  control: NonNullable<PhysicsStateLike['control']>,
  physics: unknown
): { x: number; z: number } {
  let strafe = ((control.right === true ? 1 : 0) - (control.left === true ? 1 : 0)) * 0.98
  let forward = ((control.forward === true ? 1 : 0) - (control.back === true ? 1 : 0)) * 0.98
  if (control.sneak === true) {
    const sneakSpeed = physicsNumber(physics, 'sneakSpeed', 0.3)
    strafe *= sneakSpeed
    forward *= sneakSpeed
  }
  const length = Math.sqrt(strafe * strafe + forward * forward)
  if (length < 0.01) return { x: 0, z: 0 }
  const scale = 1 / Math.max(length, 1)
  strafe *= scale
  forward *= scale
  const yaw = Math.PI - state.yaw
  const sin = Math.sin(yaw)
  const cos = Math.cos(yaw)
  return {
    x: -(strafe * cos + forward * sin),
    z: forward * cos - strafe * sin
  }
}

function prismarineRenderedDepth (block: BlockLike): number {
  const ids = getFluidIds()
  if (typeof block.type === 'number') {
    if (ids.waterLike.has(block.type)) return 0
    if (block.isWaterlogged === true) return 0
    if (block.type !== ids.water && block.type !== ids.flowingWater) return -1
    const meta = block.metadata ?? 0
    return meta >= 8 ? 0 : meta
  }
  if (block.isWaterlogged === true) return 0
  return -1
}

/**
 * Prismarine-physics 1.11 simulatePlayer water detection: getPlayerBB(pos).contract(0.001, 0.401,
 * 0.001), getWaterInBB() using block metadata water levels. Used only to predict whether the
 * wrapped simulatePlayer will enter its water branch, so velocity corrections are applied only to
 * ticks where prismarine actually integrates the water branch.
 */
function prismarineIsInWater (world: WorldLike, pos: VecLike, playerHeight: number): boolean {
  const halfWidth = 0.3
  const minX = pos.x - halfWidth + 0.001
  const maxX = pos.x + halfWidth - 0.001
  const minY = pos.y + 0.401
  const maxY = pos.y + playerHeight - 0.401
  const minZ = pos.z - halfWidth + 0.001
  const maxZ = pos.z + halfWidth - 0.001
  const ceilMaxY = Math.ceil(maxY)
  const cursor = new Vec3(0, 0, 0)
  for (let y = Math.floor(minY); y <= Math.floor(maxY); y++) {
    for (let z = Math.floor(minZ); z <= Math.floor(maxZ); z++) {
      for (let x = Math.floor(minX); x <= Math.floor(maxX); x++) {
        cursor.set(x, y, z)
        const block = world.getBlock(cursor)
        if (block === null || block === undefined || !isWaterBlock(block)) continue
        const depth = prismarineRenderedDepth(block)
        if (depth < 0) continue
        const waterLevel = y + 1 - (depth + 1) / 9
        if (ceilMaxY >= waterLevel) return true
      }
    }
  }
  return false
}

let cachedLevitationEffectId: number | null | undefined

function levitationEffectId (): number | null {
  if (cachedLevitationEffectId === undefined) {
    const registry = registryFactory('1.21.4') as unknown as {
      effectsByName?: Record<string, { id?: number } | undefined>
    }
    cachedLevitationEffectId =
      registry.effectsByName?.Levitation?.id ?? registry.effectsByName?.levitation?.id ?? null
  }
  return cachedLevitationEffectId
}

/**
 * Player abilities.flying: prismarine-physics' PlayerState does not copy it, mineflayer's
 * abilities plugin mirrors it onto bot.entity.flying and bot.abilities.flying. Accept all three
 * so vanilla's `!abilities.flying` checks (canGlide, isAffectedByFluids jump gating, pose) work.
 */
function isFlyingState (state: PhysicsStateLike, bot: PhysicsBotLike): boolean {
  return state.flying === true || bot.entity.flying === true || bot.abilities?.flying === true
}

/**
 * LivingEntity.hasEffect(MobEffects.LEVITATION). PlayerState already exposes state.levitation
 * (amplifier + 1), but some callers/fakes only populate bot.entity.effects, so check both.
 */
function hasLevitationEffect (state: PhysicsStateLike, bot: PhysicsBotLike): boolean {
  if ((finiteNumber(state.levitation) ?? 0) > 0) return true
  const effects = bot.entity.effects
  if (effects === null || effects === undefined || typeof effects !== 'object') return false
  const effectId = levitationEffectId()
  for (const [key, raw] of Object.entries(effects)) {
    if (raw === null || raw === undefined) continue
    if (key === 'levitation' || key === 'Levitation') return true
    if (effectId !== null && Number(key) === effectId) return true
    if (typeof raw === 'object') {
      const record = raw as Record<string, unknown>
      if (effectId !== null && record.id === effectId) return true
      if (typeof record.name === 'string' && record.name.toLowerCase() === 'levitation') return true
    }
  }
  return false
}

function chestSlotFor (bot: PhysicsBotLike): number {
  const getDest = bot.getEquipmentDestSlot
  if (typeof getDest === 'function') {
    try {
      const slot = getDest.call(bot, 'torso')
      if (typeof slot === 'number' && Number.isFinite(slot) && slot >= 0) return slot
    } catch {
      // Fall back to the standard mineflayer inventory chest slot index.
    }
  }
  return 6
}

/**
 * ItemStack.nextDamageWillBreak (1.21.4): damageable items cannot start gliding when one point
 * of durability remains. 1.21.4 item stacks carry damage in the data component map, exposed via
 * prismarine-item's durabilityUsed getter; raw item shapes may use a damage field instead.
 */
function itemNextDamageWillBreak (item: unknown): boolean {
  if (item === null || item === undefined || typeof item !== 'object') return false
  const record = item as Record<string, unknown>
  const maxDurability = finiteNumber(record.maxDurability)
  if (maxDurability === undefined || maxDurability <= 0) return false
  let damage: number | undefined
  try {
    damage = finiteNumber(record.durabilityUsed)
  } catch {
    // Unreadable component-map getter; the raw damage fallback below still applies.
  }
  if (damage === undefined) damage = finiteNumber(record.damage)
  return damage !== undefined && damage >= maxDurability - 1
}

/**
 * LivingEntity.canGlideUsing + Player.canGlide(equipment): the chest slot holds an elytra
 * (GLIDER data component + EQUIPPABLE slot chest in 1.21.4) that is not about to break.
 */
function hasGliderInChest (bot: PhysicsBotLike): boolean {
  const slots = bot.inventory?.slots
  if (!Array.isArray(slots)) return false
  const item = slots[chestSlotFor(bot)]
  if (item === null || item === undefined || typeof item !== 'object') return false
  if ((item as { name?: unknown }).name !== 'elytra') return false
  return !itemNextDamageWillBreak(item)
}

// Vanilla 1.21.4 #minecraft:climbable block tag.
const CLIMBABLE_BLOCK_NAMES: ReadonlySet<string> = new Set([
  'ladder',
  'vine',
  'scaffolding',
  'weeping_vines',
  'weeping_vines_plant',
  'twisting_vines',
  'twisting_vines_plant',
  'cave_vines',
  'cave_vines_plant'
])

function blockBooleanProperty (block: BlockLike, name: string): boolean {
  if (typeof block.getProperties === 'function') {
    try {
      const properties = block.getProperties()
      const value = properties?.[name]
      if (value === true || value === 'true') return true
      if (value === false || value === 'false') return false
    } catch {
      // Unreadable block properties; fall through to the flat block fields.
    }
  }
  if (name === 'waterlogged' && typeof block.isWaterlogged === 'boolean') return block.isWaterlogged
  return false
}

/**
 * LivingEntity.onClimbable (1.21.4): block at the entity's block position is in #climbable, or is
 * an open trapdoor with a ladder directly below sharing its waterlogged state. Player.onClimbable
 * returns false while abilities.flying, which is checked separately before calling this.
 */
function isClimbableAt (world: WorldLike, pos: VecLike): boolean {
  const x = Math.floor(pos.x)
  const y = Math.floor(pos.y)
  const z = Math.floor(pos.z)
  const block = world.getBlock(new Vec3(x, y, z))
  if (block === null || block === undefined) return false
  const name = typeof block.name === 'string' ? block.name : ''
  if (CLIMBABLE_BLOCK_NAMES.has(name)) return true
  if (!name.endsWith('_trapdoor') || !blockBooleanProperty(block, 'open')) return false
  const below = world.getBlock(new Vec3(x, y - 1, z))
  if (below === null || below === undefined || below.name !== 'ladder') return false
  return blockBooleanProperty(below, 'waterlogged') === blockBooleanProperty(block, 'waterlogged')
}

let cachedLadderBlockId: number | null = null

function getLadderBlockId (): number {
  if (cachedLadderBlockId === null) {
    const registry = registryFactory('1.21.4') as unknown as {
      blocksByName: Record<string, { id: number } | undefined>
    }
    cachedLadderBlockId = registry.blocksByName.ladder?.id ?? 0
  }
  return cachedLadderBlockId
}

/**
 * prismarine-physics 1.11's isOnLadder only knows the hardcoded 1.18-era ladder/vine/
 * scaffolding/trapdoor ids (missing weeping/twisting/cave vines and using a different trapdoor
 * predicate). Wrap the world handed to the wrapped simulatePlayer so every 1.21.4 #climbable
 * position (including the open-trapdoor-over-ladder case) looks like a ladder to prismarine,
 * while preserving block shapes/properties for collision and fluid scans. While flying,
 * Player.onClimbable() is false, so hide climbable types from prismarine instead.
 */
function createClimbableWorldView (world: WorldLike, hide: boolean): WorldLike {
  const ladderId = getLadderBlockId()
  return {
    getBlock (pos: Vec3): BlockLike | null {
      const block = world.getBlock(pos)
      if (block === null || block === undefined) return block
      const name = typeof block.name === 'string' ? block.name : ''
      if (!CLIMBABLE_BLOCK_NAMES.has(name) && !name.endsWith('_trapdoor')) return block
      if (!isClimbableAt(world, pos)) return block
      const proxy = Object.create(block) as BlockLike
      Object.defineProperty(proxy, 'type', {
        value: hide ? 0 : ladderId,
        writable: true,
        enumerable: true,
        configurable: true
      })
      return proxy
    }
  }
}

interface BotPhysicsLike {
  simulatePlayer(state: PhysicsStateLike, world: WorldLike): PhysicsStateLike
  [key: string]: unknown
}

class PhysicsExtensionImpl implements PhysicsExtension {
  installed = true
  private readonly bot: PhysicsBotLike
  private readonly botPhysics: BotPhysicsLike
  private readonly originalSimulatePlayer: BotPhysicsLike['simulatePlayer']
  private lookTargetProvider: LookTargetProvider | null
  private injectedTarget: LookTarget | null = null
  private pendingMovementRotation: Rotation | null = null
  private allowSwimStart: (() => boolean) | null = null
  private sprintKeyOverride: (() => boolean | null) | null = null
  private lastWorld: WorldLike | null = null
  private autoApply = true
  /**
   * Previous tick's effective jump key state, mirroring LocalPlayer.aiStep's pre-input.tick()
   * keyPresses.jump() snapshot: fall-flying starts only on a fresh jump press, not a held key.
   */
  private previousJumpHeld = false
  private readonly physicsTickListener = (): void => {
    if (!this.autoApply) {
      return
    }
    const target = this.injectedTarget ?? this.lookTargetProvider?.() ?? null
    this.applyLookTarget(target)
  }

  constructor (bot: PhysicsBotLike, lookTargetProvider: LookTargetProvider | null) {
    const physics = bot.physics as BotPhysicsLike | undefined
    if (physics === undefined || physics === null || typeof physics.simulatePlayer !== 'function') {
      throw new Error('installPhysicsExtension requires bot.physics.simulatePlayer (is mineflayer physics loaded?)')
    }
    this.bot = bot
    this.botPhysics = physics
    this.lookTargetProvider = lookTargetProvider
    this.originalSimulatePlayer = physics.simulatePlayer
    const self = this
    physics.simulatePlayer = function wrappedSimulatePlayer (state, world) {
      return self.simulatePlayer(state, world)
    }
    if (typeof bot.on === 'function') {
      bot.on('physicsTick', this.physicsTickListener)
    }
  }

  setLookTargetProvider (provider: LookTargetProvider | null): void {
    this.lookTargetProvider = provider
  }

  setLookTarget (target: LookTarget | null): void {
    this.injectedTarget = target
  }

  getLookTarget (): LookTarget | null {
    return this.injectedTarget ?? this.lookTargetProvider?.() ?? null
  }

  setMovementTarget (rotation: Rotation | null): void {
    this.pendingMovementRotation = rotation
  }

  getMovementTarget (): Rotation | null {
    return this.pendingMovementRotation
  }

  setAllowSwimStart (fn: (() => boolean) | null): void {
    this.allowSwimStart = fn
  }

  setSprintKeyOverride (fn: (() => boolean | null) | null): void {
    this.sprintKeyOverride = fn
  }

  syncEntityPoseFromControls (): void {
    if (!this.installed || this.lastWorld === null) {
      return
    }
    const entity = this.bot.entity
    const pos = entity.position
    const sneaking = Boolean(this.bot.getControlState?.('sneak')) ||
      Boolean(this.bot.controlState?.sneak) ||
      Boolean(entity.isSneaking) ||
      Boolean(entity.crouching)
    const flying = Boolean((entity as unknown as { flying?: boolean }).flying)
    const swimming = Boolean(entity.isSwimming)
    const fallFlying = Boolean(entity.elytraFlying) || entity.pose === 'fall_flying'
    const pose = updatePose(
      this.lastWorld,
      pos,
      entity.pose ?? 'standing',
      swimming,
      fallFlying,
      sneaking,
      flying
    )
    const dims = dimensionsForPose(pose)
    entity.pose = pose
    entity.height = dims.height
    entity.width = dims.width
    entity.eyeHeight = dims.eyeHeight
  }

  setAutoApply (enabled: boolean): void {
    this.autoApply = enabled
  }

  /** Applies a target to bot.entity according to Target.Mode, restoring via process.nextTick. */
  applyLookTarget (target: LookTarget | null): void {
    if (target === null || target.mode === 'NONE') {
      return
    }
    const entity = this.bot.entity
    const prevYaw = entity.yaw
    const prevPitch = entity.pitch
    const actual = rotationToMineflayer(target.rotation)
    this.applyEntityRotationMineflayer(actual.yaw, actual.pitch)

    let post: { yaw: number; pitch: number } | null = null
    if (target.mode === 'SERVER') {
      post = { yaw: prevYaw, pitch: prevPitch }
    } else if (target.postRotation !== undefined && target.postRotation !== null) {
      post = rotationToMineflayer(target.postRotation)
    }
    if (post !== null) {
      const restore = post
      process.nextTick(() => {
        if (this.installed) {
          this.setEntityRotationMineflayerDirect(restore.yaw, restore.pitch)
        }
      })
    }
  }

  applyEntityRotation (yaw: number, pitch: number): void {
    const mineflayer = rotationToMineflayer(new Rotation(yaw, pitch))
    this.applyEntityRotationMineflayer(mineflayer.yaw, mineflayer.pitch)
  }

  /** LookEntityOutput: apply a rotation that will be sent with this tick's packet (force path). */
  setEntityRotation (yaw: number, pitch: number): void {
    this.applyEntityRotation(yaw, pitch)
  }

  setEntityRotationDirect (yaw: number, pitch: number): void {
    const mineflayer = rotationToMineflayer(new Rotation(yaw, pitch))
    this.setEntityRotationMineflayerDirect(mineflayer.yaw, mineflayer.pitch)
  }

  restoreEntityRotationAfterPacket (yaw: number, pitch: number): void {
    const mineflayer = rotationToMineflayer(new Rotation(yaw, pitch))
    const restore = mineflayer
    process.nextTick(() => {
      if (this.installed) {
        this.setEntityRotationMineflayerDirect(restore.yaw, restore.pitch)
      }
    })
  }

  getEntityRotation (): Rotation {
    return mineflayerToRotation(this.bot.entity.yaw, this.bot.entity.pitch)
  }

  private applyEntityRotationMineflayer (yaw: number, pitch: number): void {
    if (typeof this.bot.look === 'function') {
      // bot.look(..., force=true) sets lastSentYaw/lastSentPitch synchronously, bypassing
      // mineflayer's per-tick yawSpeed clamp so this tick's packet carries the rotation.
      // The returned promise resolves when the move packet is emitted; nothing awaits it.
      void this.bot.look(yaw, pitch, true)
      return
    }
    this.setEntityRotationMineflayerDirect(yaw, pitch)
  }

  private setEntityRotationMineflayerDirect (yaw: number, pitch: number): void {
    this.bot.entity.yaw = yaw
    this.bot.entity.pitch = pitch
  }

  uninstall (): void {
    if (!this.installed) {
      return
    }
    this.installed = false
    this.botPhysics.simulatePlayer = this.originalSimulatePlayer
    if (typeof this.bot.removeListener === 'function') {
      this.bot.removeListener('physicsTick', this.physicsTickListener)
    }
    if (installedExtensions.get(this.bot) === this) {
      installedExtensions.delete(this.bot)
    }
  }

  private resolveSimulationTarget (): LookTarget | null {
    if (this.pendingMovementRotation !== null) {
      const rotation = this.pendingMovementRotation
      this.pendingMovementRotation = null
      return { rotation, mode: 'CLIENT' }
    }
    if (this.injectedTarget !== null) {
      const target = this.injectedTarget
      this.injectedTarget = null
      return target
    }
    return this.lookTargetProvider?.() ?? null
  }

  /**
   * Vanilla 1.21.4 LocalPlayer.aiStep (verified against the 1.21.4 client jar):
   *   jumpBefore = input.keyPresses.jump()
   *   input.tick() // polls the new key state
   *   ... creative flight toggle sets flightToggled ...
   *   if (input.keyPresses.jump() && !flightToggled && !jumpBefore && !onClimbable()
   *       && tryToStartFallFlying()) send ServerboundPlayerCommandPacket START_FALL_FLYING
   * Player.tryToStartFallFlying: !isFallFlying() && canGlide() && !isInWater()
   * Player.canGlide: !abilities.flying && super.canGlide()
   * LivingEntity.canGlide: !onGround() && !isPassenger() && !hasEffect(LEVITATION)
   *   && any equipment slot has a glider item that is not about to break
   * (no lava check exists in vanilla; jumpTriggerTime only gates the creative double-tap
   * flight toggle, not fall-flying itself).
   *
   * Mineflayer's physics plugin never translates control.jump into this entity_action packet,
   * so Baritone's ElytraProcess START_FLYING auto-jump (forced JUMP while falling) cannot take
   * off without this bridge.
   */
  private maybeStartFallFlying (
    state: PhysicsStateLike,
    world: WorldLike | null,
    control: NonNullable<PhysicsStateLike['control']>,
    touchingWater: boolean,
    hasVehicle: boolean,
    pos: VecLike
  ): boolean {
    const bot = this.bot
    const entity = bot.entity
    const jumpHeld = Boolean(control.jump)
    const jumpBefore = this.previousJumpHeld
    this.previousJumpHeld = jumpHeld
    if (!jumpHeld || jumpBefore) return false
    // Spectator always-flying mode cannot start fall flying (LocalPlayer sets abilities.flying
    // on the tick it observes isAlwaysFlying()).
    if (bot.game?.gameMode === 'spectator') return false
    if (state.elytraFlying === true || entity.elytraFlying === true) return false
    if (state.onGround === true) return false
    if (hasVehicle) return false
    // Player.tryToStartFallFlying checks !isInWater() using the state refreshed earlier this
    // tick (Entity.baseTick -> updateInWaterStateAndDoFluidPushing), not last tick's flags:
    // the fresh world scan (`touchingWater`) is authoritative, so a jump pressed on the exact
    // tick the bot leaves water still starts fall flying.
    if (touchingWater) return false
    if (isFlyingState(state, bot)) return false
    if (hasLevitationEffect(state, bot)) return false
    if (!hasGliderInChest(bot)) return false
    if (world !== null && isClimbableAt(world, pos)) return false

    // Player.startFallFlying sets shared flag 7 (fall flying) before movement in the same tick.
    // Send the vanilla entity_action packet first: mineflayer's bot.elytraFly refuses to run if
    // entity.elytraFlying is already true.
    this.sendStartFallFlying(entity)
    state.elytraFlying = true
    // prismarine-physics' elytra branch requires elytraEquipped, which PlayerState computes from
    // slots[6]; keep it consistent with the elytra we just verified in the chest slot.
    state.elytraEquipped = true
    entity.elytraFlying = true
    return true
  }

  /**
   * Send ServerboundPlayerCommandPacket START_FALL_FLYING. Prefer mineflayer's bot.elytraFly
   * (same protocol packet), falling back to a direct entity_action write when the bot is a fake
   * without elytraFly or when elytraFly rejects before writing. Exactly one of the two paths
   * writes for a given start.
   */
  private sendStartFallFlying (entity: EntityLike): void {
    const bot = this.bot
    const writeDirect = (): void => {
      const client = bot._client
      if (client === undefined || client === null || typeof client.write !== 'function') return
      client.write('entity_action', {
        entityId: entity.id,
        actionId: 'start_fall_flying',
        jumpBoost: 0
      })
    }
    if (typeof bot.elytraFly === 'function') {
      let result: unknown
      try {
        result = bot.elytraFly.call(bot)
      } catch {
        // elytraFly threw before sending; fall back to the raw vanilla packet.
        writeDirect()
        return
      }
      if (result !== null && result !== undefined && typeof (result as PromiseLike<unknown>).then === 'function') {
        Promise.resolve(result).catch(() => {
          // elytraFly rejected before writing (e.g. stale flags); send the vanilla packet.
          writeDirect()
        })
      }
      return
    }
    writeDirect()
  }

  private simulatePlayer (state: PhysicsStateLike, world: WorldLike): PhysicsStateLike {
    const bot = this.bot
    const entity = bot.entity

    // 1. Look target -> physics yaw/pitch (equivalent to upstream RotationMoveEvent override)
    const lookTarget = this.resolveSimulationTarget()
    if (lookTarget !== null) {
      const mineflayer = rotationToMineflayer(lookTarget.rotation)
      state.yaw = mineflayer.yaw
      state.pitch = mineflayer.pitch
    }

    const hasWorld = world !== undefined && world !== null && typeof world.getBlock === 'function'
    if (hasWorld) {
      this.lastWorld = world
    }
    const pos = state.pos
    const previousPose = entity.pose ?? 'standing'
    const previousDims = dimensionsForPose(previousPose)
    const previousHeight = entity.height ?? previousDims.height
    const previousEyeHeight = entity.eyeHeight ?? previousDims.eyeHeight

    // 2. Vanilla baseTick: updateWaterState -> updateSubmergedInWaterState -> updateSwimming
    const waterScan: FluidScan = hasWorld
      ? scanFluid(world, pos, previousHeight, isWaterBlock)
      : { touching: Boolean(entity.isInWater), height: entity.waterHeight ?? 0 }
    const lavaScan: FluidScan = hasWorld
      ? scanFluid(world, pos, previousHeight, isLavaBlock)
      : { touching: Boolean(entity.isInLava), height: entity.lavaHeight ?? 0 }
    const touchingWater = waterScan.touching
    const eyeSubmerged = hasWorld
      ? isEyeSubmergedInWater(world, pos, previousEyeHeight)
      : Boolean(entity.isUnderWater)
    const underwater = eyeSubmerged

    // MixinClientPlayerEntity#isKeyDown redirect: while pathing, PathingBehavior answers the
    // sprint key query with PathExecutor#isSprinting; otherwise the real key applies.
    const rawControl = state.control ?? {}
    const sprintOverride = this.sprintKeyOverride?.() ?? null
    const sprintKey = sprintOverride === null ? Boolean(rawControl.sprint) : sprintOverride
    const control = sprintKey === Boolean(rawControl.sprint)
      ? rawControl
      : { ...rawControl, sprint: sprintKey }
    const savedControl = state.control
    let controlChanged = false
    if (sprintOverride !== null) {
      state.control = control
      controlChanged = true
    }
    const sprinting = computeSprinting(state, control)
    state.isSprinting = sprinting
    const sneaking = Boolean(control.sneak) ||
      Boolean(bot.getControlState?.('sneak')) ||
      Boolean(bot.controlState?.sneak) ||
      Boolean(entity.isSneaking) ||
      Boolean(entity.crouching)

    const hasVehicle = (entity.vehicle !== undefined && entity.vehicle !== null) || (bot.vehicle !== undefined && bot.vehicle !== null)
    const wasSwimming = Boolean(entity.isSwimming)
    const allowSwimStart = this.allowSwimStart?.() === true
    let swimming: boolean
    if (wasSwimming) {
      // Entity.updateSwimming: continue while sprinting and touching water
      swimming = sprinting && touchingWater && !hasVehicle
    } else {
      // Entity.updateSwimming + MixinEntity.allowSwimStart: vanilla requires eye submerged and
      // touching water (bo() == isUnderWater && isInWater); Baritone may pretend the eye is
      // under water at the surface while allowSwimming is active.
      const submergedForStart = (underwater && touchingWater) || (allowSwimStart && sprinting && touchingWater)
      const feetWater = hasWorld ? blockAtFeetIsWater(world, pos) : touchingWater
      swimming = sprinting && submergedForStart && !hasVehicle && feetWater
    }
    state.isSwimming = swimming
    state.isUnderWater = underwater

    // 2b. Client-side start_fall_flying bridge (LocalPlayer.aiStep): a fresh jump press while
    //     airborne with an equipped elytra starts fall flying before travel this tick.
    this.maybeStartFallFlying(state, hasWorld ? world : null, control, touchingWater, hasVehicle, pos)

    // 3. Vanilla LivingEntity.tickMovement jump-in-fluid logic, then Player.travel swim pull,
    //    applied before prismarine-physics moves the player. Prismarine always adds the water
    //    jump boost (0.04) even when vanilla would do a normal 0.42 ground jump out of shallow
    //    water, and has no swim pose pitch pull; both are restored here from vanilla 1.21.4.
    const preFlying = isFlyingState(state, bot)
    const wantsJump = Boolean(control.jump || state.jumpQueued)
    const fallFlyingBox = Boolean(state.elytraFlying) || Boolean(entity.elytraFlying) || previousPose === 'fall_flying'
    // Player.updatePlayerPose resolves pose from the current flags AND clearance; in particular a
    // forced crouch persists after sneak release while standing does not fit (1.5-1.8 clearance).
    // Use that resolved pose for prismarine's collision box instead of raw sneak input.
    const physicsPose = hasWorld
      ? updatePose(world, pos, previousPose, swimming, fallFlyingBox, sneaking, preFlying)
      : (swimming ? 'swimming' : fallFlyingBox ? 'fall_flying' : (sneaking && !preFlying) ? 'crouching' : 'standing')
    const physicsDims = dimensionsForPose(physicsPose)
    const physicsHeight = physicsDims.height
    const physicsHalfWidth = physicsDims.width / 2
    let jumpTicksAfter: number | null = null
    if (wantsJump && !preFlying) {
      let cooldown = Number(state.jumpTicks ?? 0)
      if (cooldown > 0) cooldown--
      const g = lavaScan.touching ? lavaScan.height : waterScan.height
      const bl = touchingWater && g > 0.0
      // Entity.getSwimHeight: 0.4 for the player bodies (eye heights 1.62, 1.27, 0.4)
      const swimHeight = previousEyeHeight < 0.4 ? 0.0 : 0.4
      const onGround = Boolean(state.onGround)
      let groundJump = false
      let swimUpward: 'water' | 'lava' | null = null
      if (!bl || (onGround && !(g > swimHeight))) {
        if (!lavaScan.touching || (onGround && !(g > swimHeight))) {
          if ((onGround || (bl && g <= swimHeight)) && cooldown === 0) {
            groundJump = true
            cooldown = 10
          }
        } else {
          swimUpward = 'lava'
        }
      } else {
        swimUpward = 'water'
      }
      if (groundJump) {
        applyGroundJump(state, world, hasWorld, bot, physicsHalfWidth)
      } else if (swimUpward !== null) {
        // LivingEntity.swimUpward / jumpInLiquid: vel.y += 0.04
        state.vel.y += 0.04
      }
      // suppress prismarine-physics's own jump handling so it is applied from vanilla once
      state.control = { ...control, jump: false }
      controlChanged = true
      state.jumpQueued = false
      jumpTicksAfter = cooldown
    } else if (wantsJump && preFlying) {
      // LivingEntity.tickMovement gates jumping on isAffectedByFluids (!flying); prismarine
      // still applies its jump boost, so suppress it and reset the cooldown like vanilla.
      state.control = { ...control, jump: false }
      controlChanged = true
      state.jumpQueued = false
      jumpTicksAfter = 0
    }
    // LivingEntity.travel's o(delta) vertical climb clamp (before moveEntity, after jump):
    // max(y, -0.15), raised to 0 while sneaking except on scaffolding. The horizontal clamp and
    // the post-move 0.2 climb jump are applied around prismarine's normal branch below.
    if (!preFlying && !touchingWater && !lavaScan.touching && !fallFlyingBox &&
        hasWorld && isClimbableAt(world, pos)) {
      const feetBlock = world.getBlock(new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)))
      const onScaffolding = feetBlock !== null && feetBlock !== undefined && feetBlock.name === 'scaffolding'
      const minY = sneaking && !onScaffolding ? 0 : -0.15
      state.vel.y = Math.max(state.vel.y, minY)
    }
    if (swimming && touchingWater && !preFlying) {
      // Player.travel: pull vertical velocity toward the look vector's y
      const lookY = Math.sin(state.pitch) // mineflayer pitch is negated: sin(mfPitch) == vanilla look.y
      const pull = lookY < -0.2 ? 0.085 : 0.06
      const blockAbove = hasWorld
        ? world.getBlock(new Vec3(Math.floor(pos.x), Math.floor(pos.y + 1.0 - 0.1), Math.floor(pos.z)))
        : null
      const fluidAbove = hasWorld && isFluidBlock(blockAbove)
      if (lookY <= 0.0 || wantsJump || fluidAbove) {
        state.vel.y += (lookY - state.vel.y) * pull
      }
    }
    // gravityMultiplier in LivingEntity.travel is chosen from velocity.y at the start of the
    // movement branch (after the jump boost / swim pull above)
    const yAtBranchStart = state.vel.y
    const preOnGround = Boolean(state.onGround)
    // prismarine's elytra branch condition at moveEntityWithHeading entry (before it can clear
    // elytraFlying after landing); needed to distinguish normal-branch climbable handling.
    const preElytraBranch = Boolean(state.elytraFlying) && Boolean(state.elytraEquipped) &&
      !preOnGround && !((finiteNumber(state.levitation) ?? 0) > 0)

    // 4. Vanilla LivingEntity.travel water branch acceleration/drag inputs. prismarine blends
    //    depth strider with a hardcoded 0.7 acceleration base and 0.8/0.546 doubles, so its
    //    horizontal impulse and drag differ from 1.21.4 (water_movement_efficiency attribute,
    //    movement_speed attribute, sprinting 0.9f, float32 arithmetic). We compensate before the
    //    original call so the moved position integrates the vanilla velocity, then fix the
    //    post-move drag/gravity below. Only applied when prismarine's own water detection will
    //    select its water branch.
    const waterCorrectionEligible = !preFlying && touchingWater
    let vanillaWaterParams: VanillaWaterTravelParams | null = null
    let prismarineWaterProps: PrismarineWaterProperties | null = null
    if (waterCorrectionEligible) {
      vanillaWaterParams = computeVanillaWaterTravelParams(state, bot, sprinting, preOnGround)
      prismarineWaterProps = prismarineWaterProperties(state, preOnGround)
      if (hasWorld && prismarineIsInWater(world, pos, physicsHeight)) {
        const direction = prismarineInputDirection(state, control, this.botPhysics)
        const accelerationDelta = vanillaWaterParams.acceleration - prismarineWaterProps.acceleration
        state.vel.x += accelerationDelta * direction.x
        state.vel.z += accelerationDelta * direction.z
      }
    }

    // 5. Run prismarine-physics with the vanilla pose collision box. prismarine's moveEntity
    //    reads physics.playerHalfWidth / physics.playerHeight at call time; Player.updatePose
    //    gives SWIMMING / FALL_FLYING a 0.6x0.6 box and CROUCHING a 0.6x1.5 box.
    const physicsWithDimensions = this.botPhysics as BotPhysicsLike & {
      playerHalfWidth?: number
      playerHeight?: number
      waterInertia?: number
      liquidAcceleration?: number
    }
    const hadHalfWidth = Object.prototype.hasOwnProperty.call(physicsWithDimensions, 'playerHalfWidth')
    const hadHeight = Object.prototype.hasOwnProperty.call(physicsWithDimensions, 'playerHeight')
    const hadWaterInertia = Object.prototype.hasOwnProperty.call(physicsWithDimensions, 'waterInertia')
    const hadLiquidAcceleration = Object.prototype.hasOwnProperty.call(physicsWithDimensions, 'liquidAcceleration')
    const savedHalfWidth = physicsWithDimensions.playerHalfWidth
    const savedHeight = physicsWithDimensions.playerHeight
    const savedWaterInertia = physicsWithDimensions.waterInertia
    const savedLiquidAcceleration = physicsWithDimensions.liquidAcceleration
    physicsWithDimensions.playerHalfWidth = physicsHalfWidth
    physicsWithDimensions.playerHeight = physicsHeight
    physicsWithDimensions.waterInertia = FLOAT_0_8
    physicsWithDimensions.liquidAcceleration = FLOAT_0_02
    const simulationWorld = hasWorld ? createClimbableWorldView(world, preFlying) : world
    let result: PhysicsStateLike
    try {
      result = this.originalSimulatePlayer.call(this.botPhysics, state, simulationWorld)
    } finally {
      if (hadHalfWidth) {
        physicsWithDimensions.playerHalfWidth = savedHalfWidth
      } else {
        delete physicsWithDimensions.playerHalfWidth
      }
      if (hadHeight) {
        physicsWithDimensions.playerHeight = savedHeight
      } else {
        delete physicsWithDimensions.playerHeight
      }
      if (hadWaterInertia) {
        physicsWithDimensions.waterInertia = savedWaterInertia
      } else {
        delete physicsWithDimensions.waterInertia
      }
      if (hadLiquidAcceleration) {
        physicsWithDimensions.liquidAcceleration = savedLiquidAcceleration
      } else {
        delete physicsWithDimensions.liquidAcceleration
      }
      if (controlChanged && savedControl !== undefined) {
        state.control = savedControl
      }
    }
    const postState = (result ?? state) as PhysicsStateLike
    if (jumpTicksAfter !== null) {
      postState.jumpTicks = jumpTicksAfter
    }
    postState.lavaHeight = lavaScan.height
    const originalInWater = postState.isInWater === true
    const originalInLava = postState.isInLava === true

    // 6. Vanilla water travel corrections vs prismarine-physics 1.11:
    //    - LivingEntity.travel: float32 horizontal drag / acceleration with
    //      water_movement_efficiency (depth strider), movement_speed attribute and sprinting 0.9f,
    //      dolphins grace 0.96f
    //    - getFluidFallingAdjustedMovement: exact gravity subtraction and slow-falling clamp band
    //      (-0.003), skipped while sprinting.
    const waterCorrections = !preFlying && touchingWater && originalInWater
    if (waterCorrections && vanillaWaterParams !== null && prismarineWaterProps !== null) {
      const dragRatio = vanillaWaterParams.drag / prismarineWaterProps.inertia
      postState.vel.x *= dragRatio
      postState.vel.z *= dragRatio
      // prismarine's out-of-liquid impulse sets an exact 0.3 and must not be shifted
      const outOfLiquidImpulse = postState.isCollidedHorizontally === true && postState.vel.y === 0.3
      if (!outOfLiquidImpulse) {
        const slowFalling = (finiteNumber(state.slowFalling) ?? 0) > 0
        const waterInertia = FLOAT_0_8
        const waterGravity = physicsNumber(this.botPhysics, 'waterGravity', 0.005)
        const slowFallingMultiplier = physicsNumber(this.botPhysics, 'slowFalling', 0.125)
        // prismarine zeroes |vel.y| < 0.003 after the fluid push and before moveEntityWithHeading
        const prismarineBranchY = Math.abs(yAtBranchStart) < 0.003 ? 0 : yAtBranchStart
        const prismarineGravityMultiplier = slowFalling && prismarineBranchY <= 0
          ? slowFallingMultiplier
          : 1
        // prismarine-physics 1.11.1 subtracts waterGravity * gravityMultiplier without the
        // vanilla -0.003 clamp band; some patched/reference builds already clamp to -0.003.
        // When the engine reports that clamp for the slow-falling band predicted from the start
        // velocity, use the pre-move velocity directly instead of inverting the clamped result.
        const slowFallingOver16 = waterGravity * slowFallingMultiplier
        const expectedClampInputMotionY = prismarineBranchY * FLOAT_0_8
        const engineReportedClamp = slowFalling &&
          prismarineBranchY <= 0 &&
          postState.vel.y === FALLING_CLAMPED_Y &&
          Math.abs(expectedClampInputMotionY - FALLING_BAND_LEGACY) >= FALLING_BAND_HALF &&
          Math.abs(expectedClampInputMotionY - slowFallingOver16) < FALLING_BAND_HALF
        // LivingEntity.travel water branch: horizontal collision while on a climbable sets
        // delta.y = 0.2 before the 0.8f y drag and getFluidFallingAdjustedMovement.
        const waterClimb = hasWorld && postState.isCollidedHorizontally === true &&
          isClimbableAt(world, postState.pos ?? pos)
        const moveVelocityY = waterClimb
          ? 0.2
          : engineReportedClamp
            ? prismarineBranchY
            : (postState.vel.y + waterGravity * prismarineGravityMultiplier) / waterInertia
        const motionY = moveVelocityY * FLOAT_0_8
        const vanillaFalling = yAtBranchStart <= 0
        const gravityAttribute = resolveGravity(state, bot)
        const gravity = slowFalling && vanillaFalling
          ? Math.min(gravityAttribute, 0.01)
          : gravityAttribute
        let finalY = motionY
        if (postState.isSprinting !== true && gravity !== 0) {
          const gravityOver16 = gravity / 16
          if (vanillaFalling &&
              Math.abs(motionY - FALLING_BAND_LEGACY) >= FALLING_BAND_HALF &&
              Math.abs(motionY - gravityOver16) < FALLING_BAND_HALF) {
            finalY = FALLING_CLAMPED_Y
          } else {
            finalY = motionY - gravityOver16
          }
        }
        postState.vel.y = finalY
      }
    }

    // 6b. Vanilla LivingEntity.travel normal/air branch climbable jump: a() sets delta.y = 0.2
    //     after moveEntity when (horizontalCollision || jumping) && onClimbable(), then l()
    //     applies levitation/gravity and the 0.98f air drag. prismarine's own post-move climb
    //     jump was suppressed with control.jump=false in step 3; its horizontal clamp (±0.15)
    //     and sneak hold (>= 0 / -0.15) come from the wrapped world view above.
    const postPos = postState.pos ?? pos
    const normalTravelBranch = !preFlying && !originalInWater && !originalInLava && !preElytraBranch
    if (normalTravelBranch && hasWorld && isClimbableAt(world, postPos) &&
        (wantsJump || postState.isCollidedHorizontally === true)) {
      let y = 0.2 // LivingEntity a(): new Vec3(dx, 0.2, dz)
      const levitation = finiteNumber(state.levitation) ?? 0
      if (levitation > 0) {
        y += (0.05 * levitation - y) * 0.2
      } else {
        // y = 0.2 > 0 here, so LivingEntity.fn() uses the normal gravity attribute (no slow drop)
        y -= resolveGravity(state, bot)
      }
      y *= physicsNumber(this.botPhysics, 'airdrag', F32(0.98))
      postState.vel.y = y
    }

    // 7. Publish vanilla-derived state on bot.entity (prismarine's apply() does not write yaw/
    //    pitch/isSwimming/pose/eyeHeight/underwater).
    const fallFlying = postState.elytraFlying === true
    const finalPos = postState.pos ?? pos
    const pose = hasWorld
      ? updatePose(world, finalPos, previousPose, swimming, fallFlying, sneaking, preFlying)
      : (swimming ? 'swimming' : fallFlying ? 'fall_flying' : (sneaking && !preFlying) ? 'crouching' : 'standing')
    const dims = dimensionsForPose(pose)

    // Entity.updateWaterState runs at the start of the tick, so these reflect the pre-move box
    // (the same state vanilla's travel branch saw).
    postState.isInWater = touchingWater
    postState.isInLava = lavaScan.touching
    postState.isUnderWater = underwater
    postState.isSwimming = swimming

    entity.isInWater = touchingWater
    entity.isInLava = lavaScan.touching
    entity.isUnderWater = underwater
    entity.isSwimming = swimming
    // prismarine-physics 1.11.1 PlayerState.apply does not copy isSprinting (the reference copy
    // does), so publish the derived value here like the other vanilla state fields.
    entity.isSprinting = postState.isSprinting === true
    entity.waterHeight = waterScan.height
    entity.lavaHeight = lavaScan.height
    entity.fluidHeight = { water: waterScan.height, lava: lavaScan.height }
    entity.pose = pose
    entity.height = dims.height
    entity.width = dims.width
    entity.eyeHeight = dims.eyeHeight

    return postState
  }
}

const installedExtensions = new WeakMap<object, PhysicsExtensionImpl>()

export function installPhysicsExtension (
  bot: PhysicsBotLike,
  lookTargetProvider: LookTargetProvider | null = null
): PhysicsExtension {
  const existing = installedExtensions.get(bot)
  if (existing !== undefined) {
    if (lookTargetProvider !== null) {
      existing.setLookTargetProvider(lookTargetProvider)
    }
    return existing
  }
  const extension = new PhysicsExtensionImpl(bot, lookTargetProvider)
  installedExtensions.set(bot, extension)
  return extension
}

export function getPhysicsExtension (bot: PhysicsBotLike): PhysicsExtension | undefined {
  return installedExtensions.get(bot)
}
