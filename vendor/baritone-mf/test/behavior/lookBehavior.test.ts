import { describe, expect, it } from 'vitest'
import { Settings } from '../../src/api/Settings'
import { Rotation } from '../../src/api/utils/Rotation'
import { EventState } from '../../src/api/event/events/type/EventState'
import { PlayerUpdateEvent } from '../../src/api/event/events/PlayerUpdateEvent'
import { RotationMoveEvent, RotationMoveEventType } from '../../src/api/event/events/RotationMoveEvent'
import { PacketEvent } from '../../src/api/event/events/PacketEvent'
import { WorldEvent } from '../../src/api/event/events/WorldEvent'
import { TickEvent, TickType } from '../../src/api/event/events/TickEvent'
import type { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import type { PlayerLike } from '../../src/api/utils/PlayerLike'
import {
  ForkableRandom,
  LookBehavior,
  Target,
  TargetMode
} from '../../src/behavior/LookBehavior'

class FakePlayer {
  xRot = 0
  yRot = 0
  fallFlying = false
  swimming = false

  getYRot(): number { return this.yRot }
  getXRot(): number { return this.xRot }
  setYRot(yaw: number): void { this.yRot = yaw }
  setXRot(pitch: number): void { this.xRot = pitch }
  isFallFlying(): boolean { return this.fallFlying }
  isSwimming(): boolean { return this.swimming }
}

function createHarness () {
  const settings = new Settings()
  // Deterministic unless a test explicitly overrides them.
  settings.randomLooking.value = 0
  settings.randomLooking113.value = 0

  const player = new FakePlayer()
  const ctx = {
    player: () => player as unknown as PlayerLike,
    playerRotations: () => new Rotation(player.yRot, player.xRot),
    settings: () => settings
  } as unknown as IPlayerContext

  const baritone = {
    getPlayerContext: () => ctx,
    settings: () => settings
  }

  const look = new LookBehavior(baritone)
  return { settings, player, ctx, baritone, look }
}

const TICK_IN = new TickEvent(EventState.PRE, TickType.IN, 0)

describe('ForkableRandom', () => {
  it('matches the Java Xoroshiro256++ reference sequence', () => {
    const r = new ForkableRandom(12345n)
    expect(r.next()).toBe(-8244812723117316760n)
    expect(r.nextDouble()).toBe(0.20495565689034478)
    expect(r.next()).toBe(1570246627180645737n)
    expect(r.nextDouble()).toBe(0.17552997631905642)
    expect(r.next()).toBe(4899705286669081817n)
    expect(r.nextDouble()).toBe(0.7256094986680182)
  })

  it('forks independent copies with the same state', () => {
    const a = new ForkableRandom(987654321n)
    expect(a.nextDouble()).toBe(0.7281253860308164)
    const b = a.fork()
    expect(a.nextDouble()).toBe(0.8425509567697756)
    expect(b.nextDouble()).toBe(0.8425509567697756)
    expect(a.nextDouble()).toBe(0.7325358984774151)
    expect(b.nextDouble()).toBe(0.7325358984774151)
  })
})

describe('LookBehavior AimProcessor', () => {
  it('quantizes yaw and pitch onto the 0.15 degree mouse grid', () => {
    const { look, player } = createHarness()
    player.yRot = 0
    player.xRot = 0
    const processor = look.getAimProcessor()
    const actual = processor.peekRotation(new Rotation(0.4, -0.23))
    // With sensitivity 0.5, mouseToAngle(1) === 0.15 degrees (float-precision matching Java).
    expect(actual.getYaw()).toBeCloseTo(0.4500000476837158, 10)
    expect(actual.getPitch()).toBeCloseTo(-0.30000004172325134, 10)
  })

  it('nudges an unchanged pitch toward the level band', () => {
    const { look, player } = createHarness()
    player.yRot = 0
    player.xRot = -30
    const actual = look.getAimProcessor().peekRotation(new Rotation(0, -30))
    // desiredPitch == prevPitch -> nudgeToLevel(-30) = -29, delta 1 -> 7 grid steps
    expect(actual.getPitch()).toBeCloseTo(-28.950000762939453, 10)
    expect(actual.getYaw()).toBe(0)
  })

  it('clamps pitch to [-90, 90]', () => {
    const { look, player } = createHarness()
    player.yRot = 0
    player.xRot = 89
    const actual = look.getAimProcessor().peekRotation(new Rotation(0, 500))
    expect(actual.getPitch()).toBe(90)
  })

  it('is deterministic when randomLooking and randomLooking113 are 0', () => {
    const { look, player } = createHarness()
    player.yRot = 10
    player.xRot = 5
    const processor = look.getAimProcessor()
    const first = processor.peekRotation(new Rotation(45, -20))
    const second = processor.peekRotation(new Rotation(45, -20))
    expect(second.equals(first)).toBe(true)
    processor.tick()
    const afterTick = processor.peekRotation(new Rotation(45, -20))
    expect(afterTick.equals(first)).toBe(true)
  })

  it('applies random offsets when randomLooking is enabled', () => {
    const { look, settings, player } = createHarness()
    settings.randomLooking.value = 10
    settings.randomLooking113.value = 0
    player.yRot = 0
    player.xRot = 0
    const processor = look.getAimProcessor()
    processor.tick()
    const actual = processor.peekRotation(new Rotation(0, 0))
    // offset in (-5, 5) degrees plus mouse grid
    expect(Math.abs(actual.getYaw())).toBeLessThan(5.2)
  })

  it('advances independent state on forked processors', () => {
    const { look, player } = createHarness()
    player.yRot = 0
    player.xRot = 0
    const processor = look.getAimProcessor()
    const forked = processor.fork()

    const first = forked.nextRotation(new Rotation(0.4, 0))
    expect(first.getYaw()).toBeCloseTo(0.4500000476837158, 10)
    const second = forked.nextRotation(new Rotation(0.86, 0))
    expect(second.getYaw()).toBeCloseTo(0.9000000953674316, 10)

    // main processor still starts from the player's untouched rotation
    const main = processor.peekRotation(new Rotation(0.4, 0))
    expect(main.getYaw()).toBeCloseTo(0.4500000476837158, 10)
    forked.advance(2)
  })
})

describe('Target.Mode.resolve', () => {
  function resolve (
    settings: Settings,
    player: FakePlayer,
    blockInteract: boolean
  ): TargetMode {
    const ctx = {
      player: () => player as unknown as PlayerLike
    } as unknown as IPlayerContext
    return Target.resolve(ctx, blockInteract, settings)
  }

  it('resolves elytra modes from elytraFreeLook', () => {
    const settings = new Settings()
    const player = new FakePlayer()
    player.fallFlying = true

    settings.elytraFreeLook.value = true
    expect(resolve(settings, player, false)).toBe(TargetMode.SERVER)
    expect(resolve(settings, player, true)).toBe(TargetMode.SERVER)

    settings.elytraFreeLook.value = false
    expect(resolve(settings, player, false)).toBe(TargetMode.CLIENT)
    expect(resolve(settings, player, true)).toBe(TargetMode.CLIENT)
  })

  it('resolves swimming modes from allowSwimming, freeLook and blockFreeLook', () => {
    const settings = new Settings()
    const player = new FakePlayer()
    player.swimming = true
    settings.allowSwimming.value = true

    settings.freeLook.value = true
    settings.blockFreeLook.value = false
    expect(resolve(settings, player, false)).toBe(TargetMode.SERVER)
    expect(resolve(settings, player, true)).toBe(TargetMode.CLIENT)

    settings.blockFreeLook.value = true
    expect(resolve(settings, player, true)).toBe(TargetMode.SERVER)

    settings.freeLook.value = false
    expect(resolve(settings, player, false)).toBe(TargetMode.CLIENT)

    // allowSwimming off falls through to the ordinary freeLook branch
    settings.allowSwimming.value = false
    settings.freeLook.value = true
    settings.blockFreeLook.value = false
    settings.antiCheatCompatibility.value = true
    expect(resolve(settings, player, false)).toBe(TargetMode.SERVER)
    settings.antiCheatCompatibility.value = false
    expect(resolve(settings, player, false)).toBe(TargetMode.NONE)
    expect(resolve(settings, player, true)).toBe(TargetMode.CLIENT)
  })

  it('resolves freeLook / blockInteract / antiCheatCompatibility combinations', () => {
    const settings = new Settings()
    const player = new FakePlayer()

    settings.freeLook.value = true
    settings.antiCheatCompatibility.value = false
    expect(resolve(settings, player, false)).toBe(TargetMode.NONE)

    settings.antiCheatCompatibility.value = true
    expect(resolve(settings, player, false)).toBe(TargetMode.SERVER)

    settings.blockFreeLook.value = false
    expect(resolve(settings, player, true)).toBe(TargetMode.CLIENT)
    settings.blockFreeLook.value = true
    expect(resolve(settings, player, true)).toBe(TargetMode.SERVER)

    settings.freeLook.value = false
    settings.antiCheatCompatibility.value = false
    expect(resolve(settings, player, false)).toBe(TargetMode.CLIENT)
    expect(resolve(settings, player, true)).toBe(TargetMode.CLIENT)
  })
})

describe('LookBehavior rotation output', () => {
  it('CLIENT mode sets the player rotation and keeps it after POST', () => {
    const { look, settings, player } = createHarness()
    settings.freeLook.value = false
    look.updateTarget(new Rotation(0.4, 0), false)
    expect(look.getTarget()?.mode).toBe(TargetMode.CLIENT)

    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.PRE))
    expect(player.yRot).toBeCloseTo(0.4500000476837158, 10)
    expect(player.xRot).toBe(0)

    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.POST))
    expect(look.getTarget()).toBeNull()
    expect(player.yRot).toBeCloseTo(0.4500000476837158, 10)
    expect(look.getEffectiveRotation()).toBeNull()
  })

  it('SERVER mode applies the target, restores the previous rotation and tracks the sent packet', () => {
    const { look, player } = createHarness()
    // defaults: freeLook=true, antiCheatCompatibility=true, not blockInteract -> SERVER
    player.yRot = 12
    player.xRot = -5
    look.updateTarget(new Rotation(0.4, 0), false)
    expect(look.getTarget()?.mode).toBe(TargetMode.SERVER)

    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.PRE))
    // target is absolute yaw 0.4; from 12 the 0.15-degree grid lands at ~0.45
    expect(player.yRot).toBeCloseTo(0.4499988555908203, 10)
    // serverRotation is not guessed from the target; it comes from the outgoing packet.
    expect(look.getEffectiveRotation()).toBeNull()
    const packet = {
      name: 'position_look',
      x: 0,
      y: 0,
      z: 0,
      yaw: 0.4499988555908203,
      pitch: -0.000000059604644775390625
    }
    look.onSendPacket(new PacketEvent({}, EventState.PRE, packet))
    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.POST))
    expect(player.yRot).toBe(12)
    expect(player.xRot).toBe(-5)
    expect(look.getTarget()).toBeNull()

    const effective = look.getEffectiveRotation()
    expect(effective).not.toBeNull()
    expect(effective!.getYaw()).toBe(packet.yaw)
    expect(effective!.getPitch()).toBe(packet.pitch)
  })

  it('tracks the exact yaw and pitch of outgoing look and position_look packets', () => {
    const { look } = createHarness()

    look.onSendPacket(new PacketEvent({}, EventState.PRE, { name: 'look', yaw: 12.5, pitch: -3.25 }))
    expect(look.getEffectiveRotation()!.getYaw()).toBe(12.5)
    expect(look.getEffectiveRotation()!.getPitch()).toBe(-3.25)

    const posRot = { name: 'position_look', x: 1.25, y: 64, z: -9, yaw: -170.125, pitch: 89.5 }
    look.onSendPacket(new PacketEvent({}, EventState.POST, posRot))
    expect(look.getEffectiveRotation()!.getYaw()).toBe(-170.125)
    expect(look.getEffectiveRotation()!.getPitch()).toBe(89.5)

    // ServerboundMovePlayerPacket.Pos carries no rotation and must not alter serverRotation.
    look.onSendPacket(new PacketEvent({}, EventState.PRE, { name: 'position', x: 4, y: 65, z: 6 }))
    expect(look.getEffectiveRotation()!.getYaw()).toBe(-170.125)
    expect(look.getEffectiveRotation()!.getPitch()).toBe(89.5)

    // Other packets are ignored even if they happen to carry yaw/pitch fields.
    look.onSendPacket(new PacketEvent({}, EventState.PRE, { name: 'use_item_on', yaw: 99, pitch: 99 }))
    expect(look.getEffectiveRotation()!.getYaw()).toBe(-170.125)
    // Malformed rotation packets (missing or non-finite fields) are ignored rather than
    // producing NaN/Infinity rotations or throwing during the write dispatch.
    look.onSendPacket(new PacketEvent({}, EventState.PRE, { name: 'look' }))
    expect(look.getEffectiveRotation()!.getYaw()).toBe(-170.125)
    look.onSendPacket(new PacketEvent({}, EventState.PRE, { name: 'look', yaw: Number.NaN, pitch: 0 }))
    look.onSendPacket(new PacketEvent({}, EventState.PRE, { name: 'position_look', yaw: 0, pitch: Number.POSITIVE_INFINITY }))
    expect(look.getEffectiveRotation()!.getYaw()).toBe(-170.125)
    look.onSendPacket(new PacketEvent({}, EventState.PRE, null))
    expect(look.getEffectiveRotation()!.getYaw()).toBe(-170.125)
  })

  it('NONE mode never touches the player rotation but still exposes the target', () => {
    const { look, settings, player } = createHarness()
    settings.antiCheatCompatibility.value = false
    look.updateTarget(new Rotation(0.4, 0), false)
    expect(look.getTarget()?.mode).toBe(TargetMode.NONE)

    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.PRE))
    expect(player.yRot).toBe(0)
    expect(player.xRot).toBe(0)
    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.POST))
    expect(look.getTarget()).toBeNull()
    expect(player.yRot).toBe(0)
  })

  it('tracks camera movement between targets from the packets mineflayer sends', () => {
    const { look, settings, player } = createHarness()
    player.yRot = 0
    player.xRot = 0
    look.updateTarget(new Rotation(0.4, 0), false)
    expect(look.getTarget()?.mode).toBe(TargetMode.SERVER)
    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.PRE))
    look.onSendPacket(new PacketEvent({}, EventState.PRE, {
      name: 'position_look',
      x: 0,
      y: 0,
      z: 0,
      yaw: 0.4499988555908203,
      pitch: 0
    }))
    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.POST))
    const sent = look.getEffectiveRotation()
    expect(sent!.getYaw()).toBe(0.4499988555908203)

    // Between targets the camera moves and mineflayer sends a plain look packet; the
    // server rotation follows the packet, so freeLook stays aligned with the server.
    player.yRot = 25
    player.xRot = -10
    look.onSendPacket(new PacketEvent({}, EventState.PRE, { name: 'look', yaw: 25, pitch: -10 }))
    expect(look.getEffectiveRotation()!.getYaw()).toBe(25)
    expect(look.getEffectiveRotation()!.getPitch()).toBe(-10)

    // A NONE target neither changes the player rotation nor invents a serverRotation.
    settings.antiCheatCompatibility.value = false
    player.yRot = 40
    player.xRot = 5
    look.updateTarget(new Rotation(90, 0), false)
    expect(look.getTarget()?.mode).toBe(TargetMode.NONE)
    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.PRE))
    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.POST))
    expect(player.yRot).toBe(40)
    expect(look.getEffectiveRotation()!.getYaw()).toBe(25)
    expect(look.getEffectiveRotation()!.getPitch()).toBe(-10)

    // Once the camera's next packet goes out, that packet is the known server rotation.
    look.onSendPacket(new PacketEvent({}, EventState.PRE, { name: 'position_look', yaw: 40, pitch: 5 }))
    expect(look.getEffectiveRotation()!.getYaw()).toBe(40)
    expect(look.getEffectiveRotation()!.getPitch()).toBe(5)
  })

  it('getEffectiveRotation defers to the player when freeLook is off', () => {
    const { look, settings } = createHarness()
    look.onSendPacket(new PacketEvent({}, EventState.PRE, { name: 'look', yaw: 12.5, pitch: -3.25 }))
    expect(look.getEffectiveRotation()).not.toBeNull()
    settings.freeLook.value = false
    expect(look.getEffectiveRotation()).toBeNull()
  })

  it('onWorldEvent resets the tracked server rotation and target', () => {
    const { look } = createHarness()
    look.onSendPacket(new PacketEvent({}, EventState.PRE, { name: 'look', yaw: 12.5, pitch: -3.25 }))
    look.updateTarget(new Rotation(0.4, 0), false)
    expect(look.getEffectiveRotation()).not.toBeNull()
    expect(look.getTarget()).not.toBeNull()

    look.onWorldEvent(new WorldEvent(null, EventState.POST))
    expect(look.getEffectiveRotation()).toBeNull()
    expect(look.getTarget()).toBeNull()
  })

  it('rotates movement through onPlayerRotationMove', () => {
    const { look, player } = createHarness()
    player.yRot = 0
    player.xRot = 0
    look.updateTarget(new Rotation(0.4, -0.23), false)
    const event = new RotationMoveEvent(RotationMoveEventType.MOTION_UPDATE, 0, 0)
    look.onPlayerRotationMove(event)
    expect(event.getYaw()).toBeCloseTo(0.4500000476837158, 10)
    expect(event.getPitch()).toBeCloseTo(-0.30000004172325134, 10)
  })

  it('smooths the client-side yaw using the last smoothLookTicks targets', () => {
    const { look, settings, player } = createHarness()
    settings.freeLook.value = false
    settings.smoothLook.value = true
    settings.smoothLookTicks.value = 2

    look.updateTarget(new Rotation(0.3, 0), false)
    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.PRE))
    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.POST))
    expect(player.yRot).toBeCloseTo(0.3, 6)

    look.updateTarget(new Rotation(0.6, 0), false)
    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.PRE))
    expect(player.yRot).toBeCloseTo(0.6, 6)
    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.POST))
    expect(player.yRot).toBeCloseTo(0.45, 6)

    // third tick: buffer is [0.6, 0.9], average 0.75 (oldest dropped)
    look.updateTarget(new Rotation(0.9, 0), false)
    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.PRE))
    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.POST))
    expect(player.yRot).toBeCloseTo(0.75, 6)
  })

  it('uses elytraSmoothLook and smooths pitch while fall flying', () => {
    const { look, settings, player } = createHarness()
    settings.elytraFreeLook.value = false
    settings.elytraSmoothLook.value = true
    settings.smoothLook.value = false
    settings.smoothLookTicks.value = 3
    player.fallFlying = true
    player.yRot = 0
    player.xRot = 0

    look.updateTarget(new Rotation(0.3, 0.2), false)
    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.PRE))
    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.POST))
    expect(player.yRot).toBeCloseTo(0.3, 6)
    expect(player.xRot).toBeCloseTo(0.2, 6)
  })

  it('ticks the aim processor on TickEvent IN', () => {
    const { look, settings, player } = createHarness()
    settings.randomLooking.value = 10
    settings.randomLooking113.value = 0
    player.yRot = 0
    player.xRot = 0
    const processor = look.getAimProcessor()
    const before = processor.peekRotation(new Rotation(0, 0))
    look.onTick(TICK_IN)
    const after = processor.peekRotation(new Rotation(0, 0))
    // tick() drew a new random offset
    expect(after.getYaw()).not.toBe(before.getYaw())
  })

  it('delegates entity rotation and movement target to an attached physics extension', () => {
    const { look, settings, player } = createHarness()
    settings.freeLook.value = false
    settings.smoothLook.value = true
    settings.smoothLookTicks.value = 1
    const calls: string[] = []
    const setEntityRotation: [number, number][] = []
    const direct: [number, number][] = []
    const movement: (Rotation | null)[] = []
    look.attachPhysicsExtension({
      setEntityRotation: (yaw, pitch) => { calls.push('apply'); setEntityRotation.push([yaw, pitch]) },
      setEntityRotationDirect: (yaw, pitch) => { calls.push('direct'); direct.push([yaw, pitch]) },
      setMovementTarget: (rotation) => { movement.push(rotation) }
    })

    look.updateTarget(new Rotation(0.3, 0), false)
    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.PRE))
    expect(setEntityRotation.length).toBe(1)
    expect(setEntityRotation[0]![0]).toBeCloseTo(0.30000004172325134, 10)
    expect(movement.length).toBe(1)
    expect(movement[0]!.getYaw()).toBeCloseTo(0.30000004172325134, 10)
    expect(player.yRot).toBe(0) // player setters not used when extension attached

    look.onPlayerUpdate(new PlayerUpdateEvent(EventState.POST))
    expect(direct.length).toBe(1)
    expect(direct[0]![0]).toBeCloseTo(0.3, 6)
  })
})
