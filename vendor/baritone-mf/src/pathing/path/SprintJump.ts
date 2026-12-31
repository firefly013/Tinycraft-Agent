// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/path/SprintJump.java

import { Vec3 } from 'vec3'
import type { IPath } from '../../api/pathing/calc/IPath'
import type { IPlayerContext } from '../../api/utils/IPlayerContext'
import { Rotation } from '../../api/utils/Rotation'
import { BlockPos } from '../../api/utils/BlockPos'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import { Attributes } from '../../api/utils/Attributes'
import { MobEffects } from '../../api/utils/MobEffects'
import { Settings } from '../../api/Settings'
import { Blocks } from '../../utils/Blocks'
import { isCollisionShapeFullBlock } from '../../utils/BlockSemantics'
import { Movement } from '../movement/Movement'
import { MovementHelper } from '../movement/MovementHelper'
import { MovementAscend } from '../movement/movements/MovementAscend'
import { MovementDescend } from '../movement/movements/MovementDescend'
import { MovementDiagonal } from '../movement/movements/MovementDiagonal'
import { MovementTraverse } from '../movement/movements/MovementTraverse'

let fallbackSettings: Settings | null = null

function settingsFor (ctx: IPlayerContext): Settings {
  const fromCtx = ctx.settings?.()
  if (fromCtx !== undefined) {
    return fromCtx
  }
  if (fallbackSettings === null) {
    fallbackSettings = new Settings()
  }
  return fallbackSettings
}

// Vanilla 1.21.4 BlockBehaviour.Properties defaults: friction 0.6F, speedFactor 1.0F, jumpFactor 1.0F.
// Only these blocks override them in Blocks.java.
const FRICTION_OVERRIDES: ReadonlyMap<string, number> = new Map([
  ['slime_block', 0.8],
  ['ice', 0.98],
  ['packed_ice', 0.98],
  ['frosted_ice', 0.98],
  ['blue_ice', 0.989]
])

const SPEED_FACTOR_OVERRIDES: ReadonlyMap<string, number> = new Map([
  ['soul_sand', 0.4],
  ['honey_block', 0.4],
  ['farmland', 0.6]
])

const JUMP_FACTOR_OVERRIDES: ReadonlyMap<string, number> = new Map([
  ['honey_block', 0.5]
])

class SprintJumpLanding {
  constructor (
    private readonly valueS: number,
    private readonly valueY: number,
    private readonly valueApex: number,
    private readonly valueV: number,
    private readonly valueTicks: number
  ) {}

  s (): number { return this.valueS }

  y (): number { return this.valueY }

  apex (): number { return this.valueApex }

  v (): number { return this.valueV }

  ticks (): number { return this.valueTicks }
}

/**
 * One sprint jump along a straight run of path, simulated tick by tick the same way LivingEntity does it
 */
export class SprintJump {
  // straight out of 1.21.4 LivingEntity.travelInAir / jumpFromGround / Player.getFlyingSpeed, aiStep scales move input by 0.98
  static readonly GROUND_FRICTION = 0.6 * 0.91
  static readonly AIR_FRICTION = 0.91
  static readonly AIR_ACCEL = 0.026 * 0.98
  static readonly JUMP_BOOST = 0.2
  private static readonly JUMP = 0.42
  private static readonly GRAVITY = 0.08
  private static readonly SAFE_FALL = 3
  private static readonly EPS = 1e-6
  // a braked hop that lands short is a slow way to walk. ground sprint is ~0.28 a tick, going down steps or bonking one is way worse
  private static readonly FLAT_PACE = 0.28
  private static readonly SLOW_PACE = 0.15
  // ~4 blocks a jump, plus enough past that to see whether the next hop can pop a step
  static readonly MAX_RUNWAY = 10
  static readonly MAX_TICKS = 40
  private static readonly MARGINS: readonly number[] = [0.85, 1, 1.15] // we're exact about vanilla, not about what the server does with our yaw
  private static readonly BRAKE_THEN_PUSH = Number.NEGATIVE_INFINITY // not a spot on the line, a throttle policy

  readonly floors: number[] // relative to the takeoff floor, cell 0 is the one we take off from
  private readonly spacing: number
  private readonly halfWidth: number
  private readonly groundAccel: number
  private originX = 0
  private originZ = 0
  private takeoffY = 0
  private ux = 0
  private uz = 0
  private target = NaN
  private apex = 0
  private pushing = false
  ticks = 0

  constructor (floors: number[], spacing: number, groundAccel: number) {
    this.floors = floors
    this.spacing = spacing
    this.halfWidth = 0.3 * spacing // an axis aligned box projected onto a diagonal reaches sqrt 2 times further
    this.groundAccel = groundAccel
  }

  static plan (ctx: IPlayerContext, path: IPath, pathPosition: number): SprintJump | null {
    const player = ctx.player()
    const settings = settingsFor(ctx)
    const start = path.positions()[pathPosition]!
    const dir = path.movements()[pathPosition]!.getDirection()
    const diagonal = dir.getX() !== 0 && dir.getZ() !== 0
    // the sim knows nothing about potions or modded physics, and jump boost off a hill is how you break your legs.
    // the head tops out at y + 3.05, so y + 3 has to be clear. a ceiling at y + 2 is a head hitter, not ours
    if (!player.onGround() || !player.isSprinting() || player.isInWater() || player.isInLava() || player.onClimbable()
      || !ctx.playerFeet().equals(start) || Math.abs(player.getY() - start.y) > 1e-3
      || (diagonal && !settings.sprintJumpingDiagonals.value)
      || player.hasEffect(MobEffects.JUMP) || player.hasEffect(MobEffects.SLOW_FALLING) || player.hasEffect(MobEffects.LEVITATION)
      || Math.abs(player.getAttributeValue(Attributes.JUMP_STRENGTH) - SprintJump.JUMP) > SprintJump.EPS
      || player.getAttributeValue(Attributes.GRAVITY) !== SprintJump.GRAVITY
      || player.getAttributeValue(Attributes.SAFE_FALL_DISTANCE) < SprintJump.SAFE_FALL
      || !SprintJump.solidFloor(ctx, start.below())
      || !SprintJump.clear(ctx, start.x, start.y, start.z, start.y + 3)) {
      return null
    }
    const floors = new Array<number>(SprintJump.MAX_RUNWAY + 1).fill(0)
    let n = 1
    const movements = path.movements()
    for (let i = pathPosition; i < movements.length && n <= SprintJump.MAX_RUNWAY; i++, n++) {
      const m = movements[i] as Movement
      const src = m.getSrc()
      const dest = m.getDest()
      const top = Math.max(dest.y + 2, start.y + 3) // we fly over lower cells at takeoff height
      const walking = diagonal
        ? m instanceof MovementDiagonal && dest.y === src.y
        : m instanceof MovementTraverse || m instanceof MovementAscend || m instanceof MovementDescend
      // breaking is like 5x slower when you're jumping, and momentum doesn't wait for a block to be placed.
      // on a diagonal the hitbox corners sweep through both side cells, and drift can land us in one
      if (!walking || dest.x - src.x !== dir.getX() || dest.z - src.z !== dir.getZ()
        || m.toBreakCached === null || m.toBreakCached.length !== 0
        || m.toPlaceCached === null || m.toPlaceCached.length !== 0
        || !SprintJump.solidFloor(ctx, dest.below()) || !SprintJump.clear(ctx, dest.x, dest.y, dest.z, top)
        || (diagonal && !(SprintJump.side(ctx, src.x + dir.getX(), src.y, src.z, top)
          && SprintJump.side(ctx, src.x, src.y, src.z + dir.getZ(), top)))) {
        break
      }
      floors[n] = dest.y - start.y
    }
    const spacing = diagonal ? Math.sqrt(2) : 1
    // solidFloor pins friction to 0.6, so the 0.216 / f^3 in the ground acceleration is 1
    const jump = new SprintJump(floors.slice(0, n), spacing, player.getSpeed() * 0.98)
    jump.originX = start.x + 0.5
    jump.originZ = start.z + 0.5
    jump.takeoffY = start.y
    jump.ux = dir.getX() / spacing
    jump.uz = dir.getZ() / spacing
    const playerPos = player.position()
    const pos = new Vec3(playerPos.x - jump.originX, playerPos.y, playerPos.z - jump.originZ)
    const vel = player.getDeltaMovement()
    // drifting sideways is how you clip a corner
    if (n < 3 || Math.abs(jump.across(pos)) > 0.2 || Math.abs(jump.across(vel)) > 0.08) {
      return null
    }
    const target = jump.plan(jump.along(pos), jump.along(vel))
    if (target === null) {
      return null
    }
    jump.target = target
    return jump
  }

  private static solidFloor (ctx: IPlayerContext, pos: BlockPos): boolean {
    const state = ctx.world().getBlockState(pos)
    const name = state.getBlock().name
    // ice/slime change friction, soul sand/honey/farmland aren't full height, and hopping on magma without sneaking hurts
    return (FRICTION_OVERRIDES.get(name) ?? 0.6) === 0.6 &&
      (SPEED_FACTOR_OVERRIDES.get(name) ?? 1.0) === 1.0 &&
      (JUMP_FACTOR_OVERRIDES.get(name) ?? 1.0) === 1.0 &&
      !state.is(Blocks.MAGMA_BLOCK) &&
      isCollisionShapeFullBlock(state)
  }

  private static side (ctx: IPlayerContext, x: number, y: number, z: number, top: number): boolean {
    return SprintJump.solidFloor(ctx, new BlockPos(x, y - 1, z)) &&
      SprintJump.clear(ctx, x, y, z, top)
  }

  private static clear (ctx: IPlayerContext, x: number, y: number, z: number, top: number): boolean {
    for (let yy = y; yy <= top; yy++) {
      if (!MovementHelper.fullyPassable(ctx, new BlockPos(x, yy, z))) {
        return false
      }
    }
    return true
  }

  private along (vec: Vec3): number {
    return vec.x * this.ux + vec.z * this.uz
  }

  private across (vec: Vec3): number {
    return vec.z * this.ux - vec.x * this.uz
  }

  /**
   * Full send (NaN), brake to land around a distance along the line, or don't jump (null)
   */
  plan (s: number, v: number): number | null {
    // a hop that lands right in front of a step leaves the next one nothing to do but bonk the face, lose sprint,
    // and hand it to MovementAscend. so with a step ahead, pick a hop the next one can pop it from, or sprint
    // a tick or two more if that sets one up
    const climb = this.stepUpAhead(0)
    const chained = climb ? this.choose(s, v, SprintJump.MARGINS, true) : null
    return (chained !== null || (climb && this.canHop(s, v, SprintJump.MARGINS, true, 1)))
      ? chained
      : this.choose(s, v, SprintJump.MARGINS, false)
  }

  private choose (s: number, v: number, margins: readonly number[], chain: boolean): number | null {
    if (this.works(s, v, margins, NaN, chain)) {
      return NaN
    }
    // full send flies too far (over the first step of a hill and down the second) or sets up a bonk. braking only
    // ever shortens a hop, so nothing past where full send lands
    const full = this.jump(s, v, NaN)
    for (let k = this.floors.length - 1; k >= 1; k--) {
      if ((full === null || k * this.spacing <= full.s() + this.spacing / 2) && this.works(s, v, margins, k * this.spacing, chain)) {
        return k * this.spacing
      }
    }
    return null
  }

  private works (s: number, v: number, margins: readonly number[], target: number, chain: boolean): boolean {
    for (const margin of margins) {
      const l = this.jump(s, v * margin, target)
      if (l === null || !this.safe(l)) {
        return false
      }
      if (!Number.isNaN(target) && l.s() - s < (l.y() < -SprintJump.EPS || chain ? SprintJump.SLOW_PACE : SprintJump.FLAT_PACE) * l.ticks()) {
        return false
      }
    }
    return !chain || this.chains(this.jump(s, v, target)!)
  }

  private chains (l: SprintJumpLanding): boolean {
    const cell = Math.round(l.s() / this.spacing)
    if (!this.stepUpAhead(cell)) {
      return true
    }
    const next = new Array<number>(this.floors.length - cell)
    for (let i = 0; i < next.length; i++) {
      next[i] = this.floors[cell + i]! - l.y()
    }
    return new SprintJump(next, this.spacing, this.groundAccel)
      .canHop(l.s() - cell * this.spacing, l.v(), [1], false, 0)
  }

  private canHop (s: number, v: number, margins: readonly number[], chain: boolean, from: number): boolean {
    for (let wait = 0; wait <= 2 && this.highest(s) <= SprintJump.EPS; wait++) {
      if (wait >= from && this.choose(s, v, margins, chain) !== null) {
        return true
      }
      s += v + this.groundAccel
      v = (v + this.groundAccel) * SprintJump.GROUND_FRICTION
    }
    return false
  }

  private stepUpAhead (cell: number): boolean {
    for (let k = cell + 1; k < this.floors.length; k++) {
      if (this.floors[k]! > this.floors[cell]! + SprintJump.EPS) {
        return true
      }
    }
    return false
  }

  /**
   * @return null if we hit a wall, leave the runway, or never come down
   */
  jump (s: number, v: number, target: number): SprintJumpLanding | null {
    return this.fly(s, v + SprintJump.JUMP_BOOST, 0, SprintJump.JUMP, 0, true, target)
  }

  private fly (
    s: number,
    v: number,
    y: number,
    vy: number,
    apex: number,
    jumping: boolean,
    target: number
  ): SprintJumpLanding | null {
    let committed = false
    for (let tick = 0; tick < SprintJump.MAX_TICKS; tick++) {
      // onGround is still true on the jump tick, so it gets ground acceleration and ground friction
      const jumpTick = jumping && tick === 0
      const throttleInput: number = jumpTick
        ? 0
        : target === SprintJump.BRAKE_THEN_PUSH
          ? (tick === 0 ? -1 : 1)
          : this.throttle(s, v, y, vy, apex, target, committed)
      committed = throttleInput > 0
      const disp = v + (jumpTick ? this.groundAccel : SprintJump.AIR_ACCEL * throttleInput)
      // vanilla collides y before x/z, so we're already as high as we're going to get this tick when we move forward
      y += vy
      apex = Math.max(apex, y)
      const landed = vy < 0 && y <= this.highest(s) + SprintJump.EPS
      y = landed ? this.highest(s) : y
      s += disp
      if (this.highest(s) > y + SprintJump.EPS) {
        return null // face first into a step, sprint gets cancelled and we just fall back down
      }
      if (landed) {
        return new SprintJumpLanding(s, y, apex, disp * SprintJump.AIR_FRICTION, tick + 1)
      }
      v = disp * (jumpTick ? SprintJump.GROUND_FRICTION : SprintJump.AIR_FRICTION)
      vy = (vy - SprintJump.GRAVITY) * 0.98
    }
    return null
  }

  /**
   * Hold W facing forward (1) or backward (-1, brakes without losing sprint)
   */
  private throttle (
    s: number,
    v: number,
    y: number,
    vy: number,
    apex: number,
    target: number,
    committed: boolean
  ): number {
    if (Number.isNaN(target) || committed) {
      return 1
    }
    // brake first, push last. same landing spot, but we come down moving, which is what the next hop needs to pop a
    // step. brake while braking now and pushing after still gets there, then push for good: one flip, no chatter
    const late = this.fly(s, v, y, vy, apex, false, SprintJump.BRAKE_THEN_PUSH)
    return late === null || late.s() >= target ? -1 : 1
  }

  safe (l: SprintJumpLanding | null): boolean {
    if (l === null || l.apex() - l.y() >= SprintJump.SAFE_FALL) {
      return false // small hills only
    }
    const cell = Math.round(l.s() / this.spacing)
    // the lip of a step puts our feet in a block that isn't on the path. and we slide after landing (v / (1 - 0.546)
    // with W let go), which has to end over the runway too in case the path turns right after it
    return cell >= 0 && cell < this.floors.length && Math.abs(this.floors[cell]! - l.y()) < SprintJump.EPS &&
      this.highest(l.s() + Math.max(0, l.v()) / (1 - SprintJump.GROUND_FRICTION)) !== Number.POSITIVE_INFINITY
  }

  /**
   * Tallest floor under a hitbox centered at s. Past the runway is a wall so the whole flight stays over checked cells,
   * behind it is where we came from (a hard braked prediction can drift back there)
   */
  private highest (s: number): number {
    let top = Number.NEGATIVE_INFINITY
    for (let k = Math.floor((s - this.halfWidth) / this.spacing - 0.5) + 1;
      k <= Math.ceil((s + this.halfWidth) / this.spacing + 0.5) - 1;
      k++) {
      if (k >= this.floors.length) {
        return Number.POSITIVE_INFINITY
      }
      top = Math.max(top, this.floors[Math.max(k, 0)]!)
    }
    return top
  }

  /**
   * Which way to face this tick: forward on takeoff so the jump boost goes down the line, then push or brake,
   * tilted to kill sideways drift
   */
  steer (ctx: IPlayerContext): Rotation {
    const playerPos = ctx.player().position()
    const pos = new Vec3(playerPos.x - this.originX, playerPos.y, playerPos.z - this.originZ)
    const vel = ctx.player().getDeltaMovement()
    let throttle = 1
    let accel = SprintJump.JUMP_BOOST + this.groundAccel
    if (this.ticks++ > 0) {
      this.apex = Math.max(this.apex, pos.y - this.takeoffY)
      throttle = this.throttle(this.along(pos), this.along(vel), pos.y - this.takeoffY, vel.y, this.apex, this.target, this.pushing)
      this.pushing = throttle > 0
      accel = SprintJump.AIR_ACCEL
    }
    // aiming at a point on the line ignores how fast we're already drifting toward it, so we'd sail past and swing
    // back forever (the diagonal wiggle). ask for a sideways speed that shrinks with the offset instead
    const side = Math.max(-0.5, Math.min(0.5, (-this.across(pos) * 0.3 - this.across(vel)) / accel))
    const forward = throttle * Math.sqrt(1 - side * side)
    const yaw = Math.atan2(this.uz * forward + this.ux * side, this.ux * forward - this.uz * side) * (180 / Math.PI) - 90
    return new Rotation(yaw, ctx.playerRotations().getPitch())
  }
}

export namespace SprintJump {
  export type Landing = SprintJumpLanding
  export const Landing = SprintJumpLanding
}

export { SprintJumpLanding }
