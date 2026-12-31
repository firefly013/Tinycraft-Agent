// Ported from Baritone (LGPL-3.0): src/main/java/baritone/behavior/LookBehavior.java
// Includes ForkableRandom from src/main/java/baritone/behavior/look/ForkableRandom.java

import { AbstractGameEventListener } from '../api/event/listener/AbstractGameEventListener'
import { EventState } from '../api/event/events/type/EventState'
import { PlayerUpdateEvent } from '../api/event/events/PlayerUpdateEvent'
import type { RotationMoveEvent } from '../api/event/events/RotationMoveEvent'
import { TickEvent, TickType } from '../api/event/events/TickEvent'
import type { PacketEvent } from '../api/event/events/PacketEvent'
import type { WorldEvent } from '../api/event/events/WorldEvent'
import type { ILookBehavior } from '../api/behavior/ILookBehavior'
import type { IAimProcessor } from '../api/behavior/look/IAimProcessor'
import type { ITickableAimProcessor } from '../api/behavior/look/ITickableAimProcessor'
import type { IPlayerContext } from '../api/utils/IPlayerContext'
import type { PlayerLike } from '../api/utils/PlayerLike'
import { Rotation } from '../api/utils/Rotation'
import { Settings } from '../api/Settings'

export const TargetMode = {
  /**
   * Rotation will be set client-side and is visual to the player
   */
  CLIENT: 'CLIENT',

  /**
   * Rotation will be set server-side and is silent to the player
   */
  SERVER: 'SERVER',

  /**
   * Rotation will remain unaffected on both the client and server
   */
  NONE: 'NONE'
} as const

export type TargetMode = typeof TargetMode[keyof typeof TargetMode]

export class Target {
  readonly rotation: Rotation
  readonly mode: TargetMode

  constructor (rotation: Rotation, mode: TargetMode) {
    this.rotation = rotation
    this.mode = mode
  }

  static resolve (ctx: IPlayerContext, blockInteract: boolean, settings: Settings): TargetMode {
    const antiCheat = settings.antiCheatCompatibility.value
    const blockFreeLook = settings.blockFreeLook.value
    const player = ctx.player()

    if (player.isFallFlying()) {
      // always need to set angles while flying
      return settings.elytraFreeLook.value ? TargetMode.SERVER : TargetMode.CLIENT
    } else if (settings.allowSwimming.value && player.isSwimming()) {
      // same idea as fall flying: pitch is what actually steers you up and down while
      // swimming, so the angles always need to be set. SERVER restores the free look camera
      // afterwards, so the user's view stays put either way.
      // unless we're mining: the crosshair has to actually be on the block or objectMouseOver
      // never sees it and we swim in place clicking at the user's view forever. same rule as
      // the freeLook branch below
      if (blockInteract && !blockFreeLook) {
        return TargetMode.CLIENT
      }
      return settings.freeLook.value ? TargetMode.SERVER : TargetMode.CLIENT
    } else if (settings.freeLook.value) {
      // Regardless of if antiCheatCompatibility is enabled, if a blockInteract is requested then the player
      // rotation needs to be set somehow, otherwise Baritone will halt since objectMouseOver() will just be
      // whatever the player is mousing over visually. Let's just settle for setting it silently.
      if (blockInteract) {
        return blockFreeLook ? TargetMode.SERVER : TargetMode.CLIENT
      }
      return antiCheat ? TargetMode.SERVER : TargetMode.NONE
    }

    // all freeLook settings are disabled so set the angles
    return TargetMode.CLIENT
  }
}

/**
 * Implementation of Xoroshiro256++, extended to produce double-precision floating point numbers,
 * and allow copies to be spawned via fork(), which start from the same state as the source object.
 *
 * @author Brady
 */
export class ForkableRandom {
  private static readonly DOUBLE_UNIT = 2 ** -53
  private static readonly MASK64 = (1n << 64n) - 1n
  private static readonly SIGN64 = 1n << 63n

  private static i64 (value: bigint): bigint {
    const masked = value & ForkableRandom.MASK64
    return masked >= ForkableRandom.SIGN64 ? masked - (1n << 64n) : masked
  }

  private static u64 (value: bigint): bigint {
    return value & ForkableRandom.MASK64
  }

  private static rotl (x: bigint, k: bigint): bigint {
    const ux = ForkableRandom.u64(x)
    return ForkableRandom.i64((ForkableRandom.i64(x) << k) | (ux >> (64n - k)))
  }

  private readonly s: bigint[]

  constructor (seedIn?: bigint | number) {
    let seed: bigint
    if (seedIn === undefined) {
      const now = BigInt(Date.now())
      const nano = BigInt(Math.floor(performance.now() * 1e6))
      seed = ForkableRandom.i64(now ^ (nano << 32n))
    } else {
      seed = ForkableRandom.i64(BigInt(seedIn))
    }
    const splitmix64 = (): bigint => {
      seed = ForkableRandom.i64(seed + 0x9e3779b97f4a7c15n)
      let z = seed
      z = ForkableRandom.i64((z ^ (ForkableRandom.u64(z) >> 30n)) * 0xbf58476d1ce4e5b9n)
      z = ForkableRandom.i64((z ^ (ForkableRandom.u64(z) >> 27n)) * 0x94d049bb133111ebn)
      return ForkableRandom.i64(z ^ (ForkableRandom.u64(z) >> 31n))
    }
    this.s = [splitmix64(), splitmix64(), splitmix64(), splitmix64()]
  }

  private static fromState (s: bigint[]): ForkableRandom {
    const rand = Object.create(ForkableRandom.prototype) as ForkableRandom
    // Readonly array slot is assigned only here, mirroring the private long[] copy constructor.
    ;(rand as unknown as { s: bigint[] }).s = s
    return rand
  }

  nextDouble (): number {
    return Number(ForkableRandom.u64(this.next()) >> 11n) * ForkableRandom.DOUBLE_UNIT
  }

  next (): bigint {
    const s = this.s
    const s0 = s[0]!
    const s1 = s[1]!
    const s2 = s[2]!
    const s3 = s[3]!
    const result = ForkableRandom.i64(ForkableRandom.rotl(ForkableRandom.i64(s0 + s3), 23n) + s0)
    const t = ForkableRandom.i64(s1 << 17n)
    s[2] = ForkableRandom.i64(s2 ^ s0)
    s[3] = ForkableRandom.i64(s3 ^ s1)
    s[1] = ForkableRandom.i64(s1 ^ s[2]!)
    s[0] = ForkableRandom.i64(s0 ^ s[3]!)
    s[2] = ForkableRandom.i64(s[2]! ^ t)
    s[3] = ForkableRandom.rotl(s[3]!, 45n)
    return result
  }

  fork (): ForkableRandom {
    return ForkableRandom.fromState([...this.s])
  }
}

let fallbackAimSettings: Settings | null = null

function settingsFromContext (ctx: IPlayerContext): () => Settings {
  return () => {
    const ctxSettings = ctx.settings?.()
    if (ctxSettings !== undefined) {
      return ctxSettings
    }
    if (fallbackAimSettings === null) {
      fallbackAimSettings = new Settings()
    }
    return fallbackAimSettings
  }
}

const DEFAULT_SENSITIVITY = 0.5

export abstract class AbstractAimProcessor implements ITickableAimProcessor {
  protected readonly ctx: IPlayerContext
  protected readonly settingsProvider: () => Settings
  protected readonly rand: ForkableRandom
  protected randomYawOffset: number
  protected randomPitchOffset: number

  protected constructor (
    ctx: IPlayerContext,
    settingsProvider: () => Settings,
    rand: ForkableRandom,
    randomYawOffset: number,
    randomPitchOffset: number
  ) {
    this.ctx = ctx
    this.settingsProvider = settingsProvider
    this.rand = rand
    this.randomYawOffset = randomYawOffset
    this.randomPitchOffset = randomPitchOffset
  }

  peekRotation (rotation: Rotation): Rotation {
    const prev = this.getPrevRotation()

    let desiredYaw = rotation.getYaw()
    let desiredPitch = rotation.getPitch()

    // In other words, the target doesn't care about the pitch, so it used playerRotations().getPitch()
    // and it's safe to adjust it to a normal level
    if (desiredPitch === prev.getPitch()) {
      desiredPitch = this.nudgeToLevel(desiredPitch)
    }

    desiredYaw = Math.fround(desiredYaw + this.randomYawOffset)
    desiredPitch = Math.fround(desiredPitch + this.randomPitchOffset)

    return new Rotation(
      this.calculateMouseMove(prev.getYaw(), desiredYaw),
      this.calculateMouseMove(prev.getPitch(), desiredPitch)
    ).clamp()
  }

  tick (): void {
    // randomLooking
    const settings = this.settingsProvider()
    this.randomYawOffset = (this.rand.nextDouble() - 0.5) * settings.randomLooking.value
    this.randomPitchOffset = (this.rand.nextDouble() - 0.5) * settings.randomLooking.value

    // randomLooking113
    let random = this.rand.nextDouble() - 0.5
    if (Math.abs(random) < 0.1) {
      random *= 4
    }
    this.randomYawOffset += random * settings.randomLooking113.value
  }

  advance (ticks: number): void {
    for (let i = 0; i < ticks; i++) {
      this.tick()
    }
  }

  nextRotation (rotation: Rotation): Rotation {
    const actual = this.peekRotation(rotation)
    this.tick()
    return actual
  }

  fork (): ITickableAimProcessor {
    const initialPrev = this.getPrevRotation()
    const ctx = this.ctx
    const settingsProvider = this.settingsProvider
    const rand = this.rand.fork()
    const randomYawOffset = this.randomYawOffset
    const randomPitchOffset = this.randomPitchOffset
    class ForkedAimProcessor extends AbstractAimProcessor {
      private prev: Rotation

      constructor () {
        super(ctx, settingsProvider, rand, randomYawOffset, randomPitchOffset)
        this.prev = initialPrev
      }

      override nextRotation (rotation: Rotation): Rotation {
        const actual = super.nextRotation(rotation)
        this.prev = actual
        return actual
      }

      protected override getPrevRotation (): Rotation {
        return this.prev
      }
    }
    return new ForkedAimProcessor()
  }

  protected abstract getPrevRotation(): Rotation

  /**
   * Nudges the player's pitch to a regular level. (Between -20 and 10, increments are by 1)
   */
  private nudgeToLevel (pitch: number): number {
    if (pitch < -20) {
      return pitch + 1
    } else if (pitch > 10) {
      return pitch - 1
    }
    return pitch
  }

  private calculateMouseMove (current: number, target: number): number {
    const delta = Math.fround(target - current)
    const deltaPx = this.angleToMouse(delta) // yes, even the mouse movements use double
    return Math.fround(current + this.mouseToAngle(deltaPx))
  }

  private angleToMouse (angleDelta: number): number {
    const minAngleChange = this.mouseToAngle(1)
    return Math.round(angleDelta / minAngleChange)
  }

  private mouseToAngle (mouseDelta: number): number {
    // casting float literals to double gets us the precise values used by mc
    const f = this.sensitivity() * Math.fround(0.6) + Math.fround(0.2)
    return Math.fround(Math.fround(mouseDelta * f * f * f * 8.0) * Math.fround(0.15)) // yes, one double and one float scaling factor
  }

  private sensitivity (): number {
    const maybeSensitivity = this.ctx as unknown as { sensitivity?: () => number }
    if (typeof maybeSensitivity.sensitivity === 'function') {
      return maybeSensitivity.sensitivity()
    }
    return DEFAULT_SENSITIVITY
  }
}

export class AimProcessor extends AbstractAimProcessor {
  constructor (ctx: IPlayerContext, settingsProvider?: () => Settings) {
    super(ctx, settingsProvider ?? settingsFromContext(ctx), new ForkableRandom(), 0, 0)
  }

  protected override getPrevRotation (): Rotation {
    // Implementation will use LookBehavior.serverRotation
    return this.ctx.playerRotations()
  }
}

/**
 * Entity-rotation sink implemented by the mineflayer physics extension. Keeps LookBehavior
 * independent from mineflayer while allowing force-sent rotations and the single-channel restore.
 */
export interface LookEntityOutput {
  /** Set the entity rotation that will go out with this tick's packet (bypassing mineflayer's yaw clamp). */
  setEntityRotation(yaw: number, pitch: number): void
  /** Set the entity rotation after the packet was sent (SERVER restore / smoothLook write-back). */
  setEntityRotationDirect(yaw: number, pitch: number): void
  /** Rotation used to steer the next physics simulation (equivalent to RotationMoveEvent). */
  setMovementTarget(rotation: Rotation | null): void
}

export interface LookBaritoneLike {
  getPlayerContext(): IPlayerContext
  settings(): Settings
}

function average (buffer: readonly number[], fallback: number): number {
  if (buffer.length === 0) {
    return fallback
  }
  let sum = 0
  for (const value of buffer) {
    sum += value
  }
  return sum / buffer.length
}

export class LookBehavior extends AbstractGameEventListener implements ILookBehavior {
  readonly baritone: LookBaritoneLike
  readonly ctx: IPlayerContext

  /**
   * The current look target, may be null.
   */
  private target: Target | null = null

  /**
   * The rotation known to the server. Returned by getEffectiveRotation() for use in IPlayerContext.
   */
  private serverRotation: Rotation | null = null

  /**
   * The last player rotation. Used to restore the player's angle when using free look.
   */
  private prevRotation: Rotation | null = null

  private readonly processor: AimProcessor

  private readonly smoothYawBuffer: number[] = []
  private readonly smoothPitchBuffer: number[] = []

  private output: LookEntityOutput | null = null

  constructor (baritone: LookBaritoneLike) {
    super()
    this.baritone = baritone
    this.ctx = baritone.getPlayerContext()
    this.processor = new AimProcessor(this.ctx, () => this.baritone.settings())
  }

  /** Wire the mineflayer physics extension so rotations bypass mineflayer's clamp and steer physics. */
  attachPhysicsExtension (output: LookEntityOutput | null): void {
    this.output = output
  }

  updateTarget (rotation: Rotation, blockInteract: boolean): void {
    this.target = new Target(rotation, Target.resolve(this.ctx, blockInteract, this.baritone.settings()))
  }

  getAimProcessor (): AimProcessor {
    return this.processor
  }

  getTarget (): Target | null {
    return this.target
  }

  onTick (event: TickEvent): void {
    if (event.getType() === TickType.IN) {
      this.processor.tick()
    }
  }

  onPlayerUpdate (event: PlayerUpdateEvent): void {
    if (this.target === null) {
      return
    }

    const player = this.ctx.player()
    const settings = this.baritone.settings()

    switch (event.getState()) {
      case EventState.PRE: {
        const actual = this.processor.peekRotation(this.target.rotation)
        // Equivalent to upstream RotationMoveEvent: steer movement toward the same processed rotation
        this.output?.setMovementTarget(actual)
        if (this.target.mode === TargetMode.NONE) {
          // Just return for PRE, we still want to set target to null on POST.
          return
        }

        this.prevRotation = new Rotation(player.getYRot(), player.getXRot())
        this.setEntityRotation(actual.getYaw(), actual.getPitch())
        break
      }
      case EventState.POST: {
        // Reset the player's rotations back to their original values
        if (this.prevRotation !== null) {
          const targetRotation = this.target.rotation
          this.smoothYawBuffer.push(targetRotation.getYaw())
          while (this.smoothYawBuffer.length > settings.smoothLookTicks.value) {
            this.smoothYawBuffer.shift()
          }
          this.smoothPitchBuffer.push(targetRotation.getPitch())
          while (this.smoothPitchBuffer.length > settings.smoothLookTicks.value) {
            this.smoothPitchBuffer.shift()
          }
          if (this.target.mode === TargetMode.SERVER) {
            this.setEntityRotationDirect(this.prevRotation.getYaw(), this.prevRotation.getPitch())
          } else if (player.isFallFlying() ? settings.elytraSmoothLook.value : settings.smoothLook.value) {
            const yaw = average(this.smoothYawBuffer, this.prevRotation.getYaw())
            if (player.isFallFlying()) {
              const pitch = average(this.smoothPitchBuffer, this.prevRotation.getPitch())
              this.setEntityRotationDirect(yaw, pitch)
            } else {
              this.setEntityRotationDirect(yaw, player.getXRot())
            }
          }
          //ctx.player().xRotO = prevRotation.getPitch();
          //ctx.player().yRotO = prevRotation.getYaw();
          this.prevRotation = null
        }
        // The target is done being used for this game tick, so it can be invalidated
        this.target = null
        break
      }
      default:
        break
    }
  }

  onSendPacket (event: PacketEvent): void {
    const packet = event.getPacket() as { name?: unknown; yaw?: unknown; pitch?: unknown } | null
    if (packet === null || typeof packet !== 'object') {
      return
    }
    // ServerboundMovePlayerPacket.Rot / PosRot in minecraft-protocol 1.21.4: look / position_look.
    if (packet.name !== 'look' && packet.name !== 'position_look') {
      return
    }
    if (typeof packet.yaw !== 'number' || typeof packet.pitch !== 'number' ||
      !Number.isFinite(packet.yaw) || !Number.isFinite(packet.pitch)) {
      return
    }
    this.serverRotation = new Rotation(packet.yaw, packet.pitch)
  }

  onWorldEvent (_event: WorldEvent): void {
    this.serverRotation = null
    this.target = null
  }

  pig (): void {
    if (this.target !== null) {
      const actual = this.processor.peekRotation(this.target.rotation)
      this.ctx.player().setYRot(actual.getYaw())
    }
  }

  getEffectiveRotation (): Rotation | null {
    if (this.baritone.settings().freeLook.value) {
      return this.serverRotation
    }
    // If freeLook isn't on, just defer to the player's actual rotations
    return null
  }

  onPlayerRotationMove (event: RotationMoveEvent): void {
    if (this.target !== null) {
      const actual = this.processor.peekRotation(this.target.rotation)
      event.setYaw(actual.getYaw())
      event.setPitch(actual.getPitch())
    }
  }

  private setEntityRotation (yaw: number, pitch: number): void {
    if (this.output !== null) {
      this.output.setEntityRotation(yaw, pitch)
    } else {
      const player: PlayerLike = this.ctx.player()
      player.setYRot(yaw)
      player.setXRot(pitch)
    }
  }

  private setEntityRotationDirect (yaw: number, pitch: number): void {
    if (this.output !== null) {
      this.output.setEntityRotationDirect(yaw, pitch)
    } else {
      const player: PlayerLike = this.ctx.player()
      player.setYRot(yaw)
      player.setXRot(pitch)
    }
  }
}
