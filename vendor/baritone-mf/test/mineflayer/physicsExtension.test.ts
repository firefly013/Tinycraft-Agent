import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { Vec3 } from 'vec3'
import registryFactory from 'prismarine-registry'
import { Rotation } from '../../src/api/utils/Rotation'
import {
  installPhysicsExtension,
  getPhysicsExtension,
  rotationToMineflayer,
  mineflayerToRotation
} from '../../src/mineflayer/physicsExtension'

const WATER = 35
const AIR = 0
const STONE = 1

function block (kind: 'water' | 'air' | 'stone') {
  if (kind === 'water') return { type: WATER, metadata: 0, name: 'water', isWaterlogged: false, shapes: [], boundingBox: 'empty' }
  if (kind === 'stone') return { type: STONE, metadata: 0, name: 'stone', shapes: [[0, 0, 0, 1, 1, 1]], boundingBox: 'block' }
  return { type: AIR, metadata: 0, name: 'air', shapes: [], boundingBox: 'empty' }
}

function makeWorld (isWater: (x: number, y: number, z: number) => boolean, hasFloor = false) {
  return {
    getBlock (pos: { x: number; y: number; z: number }) {
      const x = Math.floor(pos.x)
      const y = Math.floor(pos.y)
      const z = Math.floor(pos.z)
      if (isWater(x, y, z)) return block('water')
      if (hasFloor && y <= 63) return block('stone')
      return block('air')
    }
  }
}

function makeBot (position = new Vec3(0.5, 64, 0.5)) {
  const bot = new EventEmitter() as any
  bot.entity = {
    position,
    velocity: new Vec3(0, 0, 0),
    yaw: 0.5,
    pitch: 0.2,
    onGround: false,
    width: 0.6,
    height: 1.8,
    eyeHeight: 1.62,
    isInWater: false,
    isUnderWater: false,
    isSwimming: false,
    isInLava: false,
    isSprinting: false,
    pose: 'standing',
    effects: {},
    vehicle: null
  }
  const lookCalls: [number, number, boolean][] = []
  bot.look = vi.fn((yaw: number, pitch: number, force?: boolean) => {
    lookCalls.push([yaw, pitch, force === true])
    bot.entity.yaw = yaw
    bot.entity.pitch = pitch
  })
  bot.lookCalls = lookCalls
  const simulateCalls: any[] = []
  bot.physics = {
    simulatePlayer: vi.fn((state: any, _world: any) => {
      simulateCalls.push(state)
      simulateCalls[simulateCalls.length - 1].__yaw = state.yaw
      simulateCalls[simulateCalls.length - 1].__pitch = state.pitch
      return state
    })
  }
  bot.simulateCalls = simulateCalls
  bot.getControlState = (control: string) => Boolean(bot.controlState?.[control])
  return bot
}

function makeState (bot: any, controlOverrides: Record<string, boolean> = {}) {
  const control = {
    forward: false,
    back: false,
    left: false,
    right: false,
    jump: false,
    sprint: false,
    sneak: false,
    ...controlOverrides
  }
  return {
    pos: bot.entity.position.clone(),
    vel: bot.entity.velocity.clone(),
    onGround: bot.entity.onGround,
    isInWater: bot.entity.isInWater,
    isInLava: bot.entity.isInLava,
    lavaHeight: 0,
    isInWeb: false,
    isCollidedHorizontally: false,
    minorHorizontalCollision: false,
    isCollidedVertically: false,
    isSprinting: bot.entity.isSprinting ?? false,
    elytraFlying: false,
    jumpTicks: 0,
    jumpQueued: false,
    fireworkRocketDuration: 0,
    flying: false,
    flyingSpeed: 0.05,
    attributes: undefined,
    yaw: bot.entity.yaw,
    pitch: bot.entity.pitch,
    control,
    jumpBoost: 0,
    speed: 0,
    slowness: 0,
    dolphinsGrace: 0,
    slowFalling: 0,
    levitation: 0,
    depthStrider: 0,
    elytraEquipped: false,
    __yaw: undefined as number | undefined,
    __pitch: undefined as number | undefined
  }
}

const tick = () => new Promise<void>(resolve => process.nextTick(resolve))

describe('rotation conversion helpers', () => {
  it('matches mineflayer conversions.js semantics', () => {
    const { yaw, pitch } = rotationToMineflayer(new Rotation(90, -30))
    expect(yaw).toBeCloseTo(Math.PI / 2, 12)
    expect(pitch).toBeCloseTo(Math.PI / 6, 12)
    const back = mineflayerToRotation(yaw, pitch)
    expect(back.getYaw()).toBeCloseTo(90, 10)
    expect(back.getPitch()).toBeCloseTo(-30, 10)

    const south = rotationToMineflayer(new Rotation(0, 0))
    expect(south.yaw).toBeCloseTo(Math.PI, 12)
    expect(south.pitch).toBeCloseTo(0, 12)
  })
})

describe('installPhysicsExtension', () => {
  it('wraps simulatePlayer and sets state yaw/pitch to the target rotation', () => {
    const bot = makeBot()
    const original = bot.physics.simulatePlayer
    const ext = installPhysicsExtension(bot, () => ({
      rotation: new Rotation(90, -30),
      mode: 'CLIENT'
    }))
    expect(bot.physics.simulatePlayer).not.toBe(original)

    const state = makeState(bot)
    const world = makeWorld(() => false)
    const result = bot.physics.simulatePlayer(state, world)
    expect(result).toBe(state)
    expect(original).toHaveBeenCalledTimes(1)
    expect(state.__yaw).toBeCloseTo(Math.PI / 2, 12)
    expect(state.__pitch).toBeCloseTo(Math.PI / 6, 12)
    expect(ext.installed).toBe(true)
    expect(getPhysicsExtension(bot)).toBe(ext)
  })

  it('is idempotent on repeated installs', () => {
    const bot = makeBot()
    const ext = installPhysicsExtension(bot, () => ({ rotation: new Rotation(0, 0), mode: 'CLIENT' }))
    const wrapped = bot.physics.simulatePlayer
    const ext2 = installPhysicsExtension(bot, () => ({ rotation: new Rotation(90, 0), mode: 'CLIENT' }))
    expect(ext2).toBe(ext)
    expect(bot.physics.simulatePlayer).toBe(wrapped)

    const state = makeState(bot)
    bot.physics.simulatePlayer(state, makeWorld(() => false))
    expect(bot.simulateCalls.length).toBe(1)
  })

  it('uses an injected target from LookBehavior and consumes it once', () => {
    const bot = makeBot()
    const ext = installPhysicsExtension(bot, null)
    ext.setMovementTarget(new Rotation(180, 0))
    const state1 = makeState(bot)
    bot.physics.simulatePlayer(state1, makeWorld(() => false))
    // 180 degrees -> mineflayer yaw 0
    expect(state1.__yaw).toBeCloseTo(0, 12)

    const state2 = makeState(bot)
    bot.physics.simulatePlayer(state2, makeWorld(() => false))
    expect(state2.__yaw).toBe(bot.entity.yaw)
  })

  it('NONE mode steers physics state but never touches bot.entity rotation', async () => {
    const bot = makeBot()
    bot.entity.yaw = 0.5
    bot.entity.pitch = 0.2
    const ext = installPhysicsExtension(bot, () => ({
      rotation: new Rotation(90, -30),
      mode: 'NONE'
    }))
    const state = makeState(bot)
    bot.physics.simulatePlayer(state, makeWorld(() => false))
    expect(state.__yaw).toBeCloseTo(Math.PI / 2, 12)

    bot.emit('physicsTick')
    await tick()
    expect(bot.entity.yaw).toBe(0.5)
    expect(bot.entity.pitch).toBe(0.2)
    expect(bot.look).not.toHaveBeenCalled()
  })

  it('CLIENT mode applies the target with force and leaves it there', async () => {
    const bot = makeBot()
    bot.entity.yaw = 0.5
    bot.entity.pitch = 0.2
    installPhysicsExtension(bot, () => ({
      rotation: new Rotation(90, -30),
      mode: 'CLIENT'
    }))
    bot.emit('physicsTick')
    expect(bot.look).toHaveBeenCalledTimes(1)
    expect(bot.lookCalls[0]![0]).toBeCloseTo(Math.PI / 2, 12)
    expect(bot.lookCalls[0]![1]).toBeCloseTo(Math.PI / 6, 12)
    expect(bot.lookCalls[0]![2]).toBe(true)
    expect(bot.entity.yaw).toBeCloseTo(Math.PI / 2, 12)
    await tick()
    expect(bot.entity.yaw).toBeCloseTo(Math.PI / 2, 12)
    expect(bot.look).toHaveBeenCalledTimes(1)
  })

  it('SERVER mode sends the target then restores entity rotation after the packet', async () => {
    const bot = makeBot()
    bot.entity.yaw = 0.5
    bot.entity.pitch = 0.2
    installPhysicsExtension(bot, () => ({
      rotation: new Rotation(90, -30),
      mode: 'SERVER'
    }))

    bot.emit('physicsTick')
    // Mineflayer's updatePosition runs synchronously right after physicsTick, before nextTick
    expect(bot.look).toHaveBeenCalledTimes(1)
    expect(bot.lookCalls[0]![0]).toBeCloseTo(Math.PI / 2, 12)
    expect(bot.lookCalls[0]![1]).toBeCloseTo(Math.PI / 6, 12)
    expect(bot.lookCalls[0]![2]).toBe(true)
    expect(bot.entity.yaw).toBeCloseTo(Math.PI / 2, 12)
    expect(bot.entity.pitch).toBeCloseTo(Math.PI / 6, 12)

    await tick()
    expect(bot.entity.yaw).toBe(0.5)
    expect(bot.entity.pitch).toBe(0.2)
    // restoring the camera must not go through the force path (would mark it as sent)
    expect(bot.look).toHaveBeenCalledTimes(1)
  })

  it('CLIENT mode writes back a postRotation (smoothLook) after the packet', async () => {
    const bot = makeBot()
    bot.entity.yaw = 0.5
    bot.entity.pitch = 0.2
    installPhysicsExtension(bot, () => ({
      rotation: new Rotation(90, -30),
      mode: 'CLIENT',
      postRotation: new Rotation(45, 10)
    }))
    bot.emit('physicsTick')
    expect(bot.entity.yaw).toBeCloseTo(Math.PI / 2, 12)
    await tick()
    const expected = rotationToMineflayer(new Rotation(45, 10))
    expect(bot.entity.yaw).toBeCloseTo(expected.yaw, 12)
    expect(bot.entity.pitch).toBeCloseTo(expected.pitch, 12)
  })

  it('swaps physics.playerHeight/playerHalfWidth for swimming and fall-flying during simulation', () => {
    const bot = makeBot(new Vec3(0.5, 64, 0.5))
    const world = makeWorld((_x, y) => y >= 60 && y <= 66)
    ;(bot.physics as any).playerHeight = 1.8
    ;(bot.physics as any).playerHalfWidth = 0.3
    const seen: { height: number; halfWidth: number }[] = []
    bot.physics.simulatePlayer = vi.fn((state: any) => {
      seen.push({ height: bot.physics.playerHeight, halfWidth: bot.physics.playerHalfWidth })
      return state
    })
    installPhysicsExtension(bot, null)

    // first tick latches swimming -> 0.6 box during the simulation
    bot.physics.simulatePlayer(makeState(bot, { forward: true, sprint: true }), world)
    expect(seen[0]).toEqual({ height: 0.6, halfWidth: 0.3 })
    expect(bot.physics.playerHeight).toBe(1.8)
    expect(bot.physics.playerHalfWidth).toBe(0.3)

    // leaving swimming restores the standing 1.8 box
    bot.physics.simulatePlayer(makeState(bot, { forward: true, sprint: false }), world)
    expect(seen[1]).toEqual({ height: 1.8, halfWidth: 0.3 })

    // fall flying also uses the 0.6 box
    bot.entity.elytraFlying = true
    const fallState = makeState(bot)
    ;(fallState as any).elytraFlying = true
    bot.physics.simulatePlayer(fallState, makeWorld(() => false))
    expect(seen[2]).toEqual({ height: 0.6, halfWidth: 0.3 })
    expect(bot.physics.playerHeight).toBe(1.8)
  })

  it('swaps physics.playerHeight to 1.5 while crouching and restores it in finally', () => {
    const bot = makeBot(new Vec3(0.5, 64, 0.5))
    const world = makeWorld(() => false, true)
    ;(bot.physics as any).playerHeight = 1.8
    ;(bot.physics as any).playerHalfWidth = 0.3
    ;(bot.physics as any).waterInertia = 0.8
    ;(bot.physics as any).liquidAcceleration = 0.02
    const seen: { height: number; halfWidth: number; waterInertia: number; liquidAcceleration: number }[] = []
    bot.physics.simulatePlayer = vi.fn((state: any) => {
      seen.push({
        height: bot.physics.playerHeight,
        halfWidth: bot.physics.playerHalfWidth,
        waterInertia: bot.physics.waterInertia,
        liquidAcceleration: bot.physics.liquidAcceleration
      })
      return state
    })
    installPhysicsExtension(bot, null)

    bot.physics.simulatePlayer(makeState(bot, { sneak: true }), world)
    expect(seen[0]).toEqual({ height: 1.5, halfWidth: 0.3, waterInertia: Math.fround(0.8), liquidAcceleration: Math.fround(0.02) })
    expect(bot.entity.pose).toBe('crouching')
    expect(bot.entity.height).toBe(1.5)
    expect(bot.physics.playerHeight).toBe(1.8)
    expect(bot.physics.playerHalfWidth).toBe(0.3)
    expect(bot.physics.waterInertia).toBe(0.8)
    expect(bot.physics.liquidAcceleration).toBe(0.02)

    bot.physics.simulatePlayer(makeState(bot, { sneak: false }), world)
    expect(seen[1]).toEqual({ height: 1.8, halfWidth: 0.3, waterInertia: Math.fround(0.8), liquidAcceleration: Math.fround(0.02) })
    expect(bot.entity.pose).toBe('standing')
    expect(bot.physics.playerHeight).toBe(1.8)
  })

  it('keeps the resolved crouching hitbox after sneak release under 1.5-1.8 clearance', () => {
    const overheadWorld = {
      getBlock (pos: { x: number; y: number; z: number }) {
        const y = Math.floor(pos.y)
        if (y === 65) {
          return { type: STONE, metadata: 0, name: 'stone', shapes: [[0, 0.5, 0, 1, 1, 1]], boundingBox: 'block' }
        }
        return block('air')
      }
    }
    const bot = makeBot(new Vec3(0.5, 64, 0.5))
    bot.entity.pose = 'crouching'
    bot.entity.height = 1.5
    bot.entity.eyeHeight = 1.27
    ;(bot.physics as any).playerHeight = 1.8
    ;(bot.physics as any).playerHalfWidth = 0.3
    const seen: { height: number; halfWidth: number }[] = []
    bot.physics.simulatePlayer = vi.fn((state: any) => {
      seen.push({ height: bot.physics.playerHeight, halfWidth: bot.physics.playerHalfWidth })
      return state
    })
    installPhysicsExtension(bot, null)
    // sneak input is released, but standing does not fit under the 1.5-height slab overhang
    bot.physics.simulatePlayer(makeState(bot, { sneak: false }), overheadWorld)
    expect(seen[0]).toEqual({ height: 1.5, halfWidth: 0.3 })
    expect(bot.entity.pose).toBe('crouching')
    expect(bot.entity.eyeHeight).toBe(1.27)
  })

  it('uses vanilla ground jump power (jump_strength, honey 0.5 factor, max with upward velocity)', () => {
    const HONEY = (registryFactory('1.21.4') as unknown as {
      blocksByName: Record<string, { id: number } | undefined>
    }).blocksByName.honey_block!.id
    const makeLandWorld = (belowHoney: boolean) => ({
      getBlock (pos: { x: number; y: number; z: number }) {
        const y = Math.floor(pos.y)
        if (belowHoney && y === 63) {
          return { type: HONEY, metadata: 0, name: 'honey_block', shapes: [[0, 0, 0, 1, 1, 1]], boundingBox: 'block' }
        }
        return block('air')
      }
    })
    const runJump = (opts: { belowHoney?: boolean, attributes?: Record<string, unknown>, velY?: number }) => {
      const bot = makeBot(new Vec3(0.5, 64, 0.5))
      const observed: number[] = []
      bot.physics.simulatePlayer = vi.fn((state: any) => {
        observed.push(state.vel.y)
        return state
      })
      installPhysicsExtension(bot, null)
      const state = makeState(bot, { jump: true })
      state.onGround = true
      state.vel.y = opts.velY ?? 0
      ;(state as any).attributes = opts.attributes
      bot.physics.simulatePlayer(state, makeLandWorld(opts.belowHoney === true))
      return { state, observed }
    }

    const ground = runJump({})
    expect(ground.observed[0]).toBeCloseTo(Math.fround(0.42), 12)
    expect(ground.state.jumpTicks).toBe(10)

    const honey = runJump({ belowHoney: true })
    expect(honey.observed[0]).toBeCloseTo(Math.fround(Math.fround(0.42) * Math.fround(0.5)), 12)

    const attr = runJump({ attributes: { 'minecraft:jump_strength': { value: 0.5, modifiers: [] } } })
    expect(attr.observed[0]).toBeCloseTo(0.5, 12)

    const highVelocity = runJump({ velY: 0.6 })
    expect(highVelocity.observed[0]).toBeCloseTo(0.6, 12)

    // Honey block under only the edge of the player box still supports the jump when the center
    // is over adjacent air (vanilla mainSupportingBlockPos / findSupportingBlock).
    const HONEY_ID = HONEY
    const edgeWorld = {
      getBlock (pos: { x: number; y: number; z: number }) {
        const x = Math.floor(pos.x)
        const y = Math.floor(pos.y)
        const z = Math.floor(pos.z)
        if (x === 0 && y === 63 && z === 0) {
          return { type: HONEY_ID, metadata: 0, name: 'honey_block', shapes: [[0, 0, 0, 1, 1, 1]], boundingBox: 'block' }
        }
        return block('air')
      }
    }
    const edgeBot = makeBot(new Vec3(1.0, 64, 0.5))
    const edgeObserved: number[] = []
    edgeBot.physics.simulatePlayer = vi.fn((state: any) => {
      edgeObserved.push(state.vel.y)
      return state
    })
    installPhysicsExtension(edgeBot, null)
    const edgeState = makeState(edgeBot, { jump: true })
    edgeState.onGround = true
    edgeBot.physics.simulatePlayer(edgeState, edgeWorld)
    expect(edgeObserved[0]).toBeCloseTo(Math.fround(Math.fround(0.42) * Math.fround(0.5)), 12)

    // Center over plain air without a supporting honey block uses 1.0 factor.
    const airBot = makeBot(new Vec3(2.0, 64, 0.5))
    const airObserved: number[] = []
    airBot.physics.simulatePlayer = vi.fn((state: any) => {
      airObserved.push(state.vel.y)
      return state
    })
    installPhysicsExtension(airBot, null)
    const airState = makeState(airBot, { jump: true })
    airState.onGround = true
    airBot.physics.simulatePlayer(airState, edgeWorld)
    expect(airObserved[0]).toBeCloseTo(Math.fround(0.42), 12)
  })

  it('syncs crouching pose and eye height when forced control state changes after physics', () => {
    const bot = makeBot(new Vec3(0.5, 64, 0.5))
    bot.controlState = { sneak: false }
    const extension = installPhysicsExtension(bot, null)
    bot.physics.simulatePlayer(makeState(bot), makeWorld(() => false))

    bot.controlState.sneak = true
    extension.syncEntityPoseFromControls()
    expect(bot.entity.pose).toBe('crouching')
    expect(bot.entity.eyeHeight).toBe(1.27)
    expect(bot.entity.height).toBe(1.5)

    bot.controlState.sneak = false
    extension.syncEntityPoseFromControls()
    expect(bot.entity.pose).toBe('standing')
    expect(bot.entity.eyeHeight).toBe(1.62)
    expect(bot.entity.height).toBe(1.8)
  })

  it('uses the sprint-key override during simulation (MixinClientPlayerEntity#isKeyDown)', () => {
    const bot = makeBot(new Vec3(0.5, 64, 0.5))
    const observed: Array<{ sprint: boolean | undefined; isSprinting: boolean }> = []
    bot.physics.simulatePlayer = vi.fn((state: any) => {
      observed.push({ sprint: state.control?.sprint, isSprinting: state.isSprinting })
      return state
    })
    const extension = installPhysicsExtension(bot, null)
    extension.setSprintKeyOverride(() => true)

    const state = makeState(bot, { forward: true, sprint: false })
    const originalControl = state.control
    bot.physics.simulatePlayer(state, makeWorld(() => false))

    // PathingBehavior answered the sprint key query with true: both the pre-simulation sprint
    // state and the control passed to prismarine-physics see the key as held.
    expect(state.isSprinting).toBe(true)
    expect(observed[0]).toEqual({ sprint: true, isSprinting: true })
    expect(state.control).toBe(originalControl)
    expect(bot.entity.isSprinting).toBe(true)

    // Override false turns sprint off even while the real key is held.
    extension.setSprintKeyOverride(() => false)
    const held = makeState(bot, { forward: true, sprint: true })
    bot.physics.simulatePlayer(held, makeWorld(() => false))
    expect(held.isSprinting).toBe(false)
    expect(bot.entity.isSprinting).toBe(false)

    // Override null falls back to the real control state.
    extension.setSprintKeyOverride(() => null)
    const fallback = makeState(bot, { forward: true, sprint: true })
    bot.physics.simulatePlayer(fallback, makeWorld(() => false))
    expect(fallback.isSprinting).toBe(true)
    expect(bot.entity.isSprinting).toBe(true)
  })

  it('falls back to direct entity assignment when bot.look is unavailable', () => {
    const bot = makeBot()
    delete bot.look
    const ext = installPhysicsExtension(bot, () => ({
      rotation: new Rotation(90, -30),
      mode: 'CLIENT'
    }))
    bot.emit('physicsTick')
    expect(bot.entity.yaw).toBeCloseTo(Math.PI / 2, 12)
    expect(bot.entity.pitch).toBeCloseTo(Math.PI / 6, 12)
    ext.uninstall()
  })
})

describe('physics extension swimming state', () => {
  const WATER_WORLD = () => makeWorld((_x, y) => y >= 60 && y <= 66)

  it('enters swimming state with sprint + forward while eye is underwater', () => {
    const bot = makeBot(new Vec3(0.5, 64, 0.5))
    installPhysicsExtension(bot, null)
    const state = makeState(bot, { forward: true, sprint: true })

    bot.physics.simulatePlayer(state, WATER_WORLD())
    expect(bot.entity.isSwimming).toBe(true)
    expect(bot.entity.isUnderWater).toBe(true)
    expect(bot.entity.pose).toBe('swimming')
    expect(bot.entity.eyeHeight).toBe(0.4)
    expect(bot.entity.height).toBe(0.6)
    expect(bot.entity.waterHeight).toBeGreaterThan(0)
  })

  it('leaves swimming state when sprint stops, restoring standing pose and eye height', () => {
    const bot = makeBot(new Vec3(0.5, 64, 0.5))
    installPhysicsExtension(bot, null)
    const swimState = makeState(bot, { forward: true, sprint: true })
    bot.physics.simulatePlayer(swimState, WATER_WORLD())
    expect(bot.entity.isSwimming).toBe(true)

    // keep bot swimming state on bot.entity between mineflayer ticks (apply() doesn't copy it)
    bot.entity.isSwimming = true
    const standState = makeState(bot, { forward: true, sprint: false })
    bot.physics.simulatePlayer(standState, WATER_WORLD())
    expect(bot.entity.isSwimming).toBe(false)
    expect(bot.entity.pose).toBe('standing')
    expect(bot.entity.eyeHeight).toBe(1.62)
    expect(bot.entity.height).toBe(1.8)
  })

  it('requires the eye underwater for vanilla swim start; allowSwimStart override latches at the surface', () => {
    // Water blocks up to y=64, surface at 64 + 8/9. Feet 0.15 below surface = 64.738888...
    const feet = 64 + 8 / 9 - 0.15
    const bot = makeBot(new Vec3(0.5, feet, 0.5))
    const ext = installPhysicsExtension(bot, null)
    const world = makeWorld((_x, y) => y >= 60 && y <= 64)

    const state1 = makeState(bot, { forward: true, sprint: true })
    bot.physics.simulatePlayer(state1, world)
    expect(bot.entity.isSwimming).toBe(false)

    bot.entity.isSwimming = false
    ext.setAllowSwimStart(() => true)
    const state2 = makeState(bot, { forward: true, sprint: true })
    bot.physics.simulatePlayer(state2, world)
    expect(bot.entity.isSwimming).toBe(true)
    expect(bot.entity.pose).toBe('swimming')
    expect(bot.entity.eyeHeight).toBe(0.4)
  })

  it('detects the eye as underwater at depth 0.30 in the 0.4-eye swim pose (1/9 eye offset)', () => {
    // Water surface at 64 + 8/9; feet 0.30 below it, swim pose eye height 0.4.
    const bot = makeBot(new Vec3(0.5, 64 + 8 / 9 - 0.30, 0.5))
    bot.entity.pose = 'swimming'
    bot.entity.height = 0.6
    bot.entity.eyeHeight = 0.4
    bot.entity.isSwimming = true
    installPhysicsExtension(bot, null)
    const world = makeWorld((_x, y) => y >= 60 && y <= 64)
    const state = makeState(bot, { forward: true, sprint: true })

    bot.physics.simulatePlayer(state, world)
    // eyeY - 1/9 = feet + 0.2889 is below the 8/9 surface, so the eye counts as submerged
    expect(bot.entity.isUnderWater).toBe(true)
    expect(bot.entity.isSwimming).toBe(true)
  })

  it('does not treat the same 0.30 depth as underwater with the standing 1.62 eye height', () => {
    const bot = makeBot(new Vec3(0.5, 64 + 8 / 9 - 0.30, 0.5))
    installPhysicsExtension(bot, null)
    const world = makeWorld((_x, y) => y >= 60 && y <= 64)
    const state = makeState(bot)

    bot.physics.simulatePlayer(state, world)
    expect(bot.entity.isUnderWater).toBe(false)
  })

  it('crouching pose uses 1.27 eye height on land', () => {
    const bot = makeBot(new Vec3(0.5, 64, 0.5))
    bot.entity.onGround = true
    installPhysicsExtension(bot, null)
    const state = makeState(bot, { sneak: true })
    bot.physics.simulatePlayer(state, makeWorld(() => false, true))
    expect(bot.entity.pose).toBe('crouching')
    expect(bot.entity.eyeHeight).toBe(1.27)
    expect(bot.entity.height).toBe(1.5)

    const state2 = makeState(bot, { sneak: false })
    bot.physics.simulatePlayer(state2, makeWorld(() => false, true))
    expect(bot.entity.pose).toBe('standing')
    expect(bot.entity.eyeHeight).toBe(1.62)
  })

  it('falls back to the pose eye height for mineflayer players without isSwimming fields', () => {
    const bot = makeBot(new Vec3(0.5, 64, 0.5))
    installPhysicsExtension(bot, null)
    const state = makeState(bot, { forward: true, sprint: true })
    bot.physics.simulatePlayer(state, WATER_WORLD())
    expect(bot.entity.isUnderWater).toBe(true)
    expect(bot.entity.isSwimming).toBe(true)
  })
})

describe('physics extension fluid surface heights', () => {
  function simulateWithBlockAt64 (fluidBlock: any) {
    const bot = makeBot(new Vec3(0.5, 64, 0.5))
    installPhysicsExtension(bot, null)
    const world = {
      getBlock (pos: Vec3) {
        const y = Math.floor(pos.y)
        return y === 64 ? fluidBlock : block('air')
      }
    }
    bot.physics.simulatePlayer(makeState(bot), world)
    return bot.entity.waterHeight
  }

  it('treats kelp (age 5 metadata) as 8/9 water, not a fluid level', () => {
    const kelp = {
      type: 706,
      name: 'kelp',
      metadata: 5,
      getProperties: () => ({ age: '5' }),
      shapes: []
    }
    expect(simulateWithBlockAt64(kelp)).toBeCloseTo(8 / 9 - 0.001, 6)
  })

  it('treats waterlogged stairs (state index metadata 2) as 8/9 water', () => {
    const stairs = {
      type: 184,
      name: 'oak_stairs',
      metadata: 2,
      isWaterlogged: true,
      shapes: []
    }
    expect(simulateWithBlockAt64(stairs)).toBeCloseTo(8 / 9 - 0.001, 6)
  })

  it('uses the level property for actual water blocks', () => {
    const waterLevel3 = {
      type: 35,
      name: 'water',
      metadata: 3,
      getProperties: () => ({ level: '3' }),
      shapes: []
    }
    expect(simulateWithBlockAt64(waterLevel3)).toBeCloseTo(5 / 9 - 0.001, 6)
  })

  it('derives the water level from stateId - minStateId when properties are absent', () => {
    const waterLevel2 = {
      type: 35,
      name: 'water',
      stateId: 86 + 2, // water minStateId 86 + level 2
      shapes: []
    }
    expect(simulateWithBlockAt64(waterLevel2)).toBeCloseTo(6 / 9 - 0.001, 6)
  })
})

describe('physics extension swim velocity corrections', () => {
  function makeWaterStub (observed: { velY: number; controlJump: boolean; jumpQueued: boolean }[]) {
    return (state: any) => {
      observed.push({ velY: state.vel.y, controlJump: state.control.jump, jumpQueued: state.jumpQueued })
      if (state.control.jump || state.jumpQueued) state.vel.y += 0.04
      // prismarine-physics 1.21.4 water branch: horizontal inertia 0.8, vertical 0.8, gravity/16
      state.vel.x *= 0.8
      state.vel.y *= 0.8
      state.vel.z *= 0.8
      state.vel.y -= 0.005
      return state
    }
  }

  it('applies vanilla sprint drag (0.9), skips water gravity, and applies pitch swim pull', () => {
    // Water column so the eye is submerged with standing eye height initially too
    const bot = makeBot(new Vec3(0.5, 64, 0.5))
    const world = makeWorld((_x, y) => y >= 60 && y <= 66)
    const observed: { velY: number; controlJump: boolean; jumpQueued: boolean }[] = []
    bot.physics.simulatePlayer = vi.fn(makeWaterStub(observed))
    const ext = installPhysicsExtension(bot, null)
    // first tick latches swimming state
    bot.physics.simulatePlayer(makeState(bot, { forward: true, sprint: true }), world)
    expect(bot.entity.isSwimming).toBe(true)

    observed.length = 0
    const state = makeState(bot, { forward: true, sprint: true })
    // yaw/pitch in mineflayer radians: pitch -0.5 looks down -> lookY = sin(-0.5) = -0.4794 < -0.2
    state.pitch = -0.5
    state.vel.set(0.2, 0, 0.1)

    bot.physics.simulatePlayer(state, world)
    // Pre-move velocity gets jump-free swim pull: lookY -0.4794 < -0.2 -> pull 0.085
    const lookY = Math.sin(-0.5)
    const expectedPullY = lookY * 0.085
    expect(observed[0]!.velY).toBeCloseTo(expectedPullY, 5)
    // sprinting in water uses horizontal drag 0.9 instead of prismarine's 0.8
    expect(state.vel.x).toBeCloseTo(0.2 * 0.9, 6)
    expect(state.vel.z).toBeCloseTo(0.1 * 0.9, 6)
    // sprinting in water skips applyFluidMovingSpeed's gravity
    expect(state.vel.y).toBeCloseTo(expectedPullY * 0.8, 5)
    expect(ext.installed).toBe(true)
  })

  it('uses a normal 0.42 ground jump on the bottom of shallow water (vanilla jumpInLiquid)', () => {
    // Water only up to y=64 (surface 64 + 8/9); feet 0.3 below the surface -> fluidHeight < 0.4
    const bot = makeBot(new Vec3(0.5, 64 + 8 / 9 - 0.3, 0.5))
    bot.entity.onGround = true
    const world = makeWorld((_x, y) => y >= 60 && y <= 64, true)
    const observed: { velY: number; controlJump: boolean; jumpQueued: boolean }[] = []
    const stub = makeWaterStub(observed)
    bot.physics.simulatePlayer = vi.fn(stub)
    installPhysicsExtension(bot, null)

    const state = makeState(bot, { jump: true })
    state.onGround = true
    state.pitch = 0
    bot.physics.simulatePlayer(state, world)
    // vanilla: bl && onGround && !(g > 0.4) -> jump() (0.42), not swimUpward (0.04)
    expect(observed[0]!.velY).toBeCloseTo(0.42, 6)
    expect(observed[0]!.controlJump).toBe(false)
  })

  it('adds jump boost before the swim pull and suppresses prismarine double boost', () => {
    const bot = makeBot(new Vec3(0.5, 64, 0.5))
    const world = makeWorld((_x, y) => y >= 60 && y <= 66)
    const observed: { velY: number; controlJump: boolean; jumpQueued: boolean }[] = []
    const stub = makeWaterStub(observed)
    bot.physics.simulatePlayer = vi.fn(stub)
    installPhysicsExtension(bot, null)
    bot.physics.simulatePlayer(makeState(bot, { forward: true, sprint: true }), world)
    expect(bot.entity.isSwimming).toBe(true)

    observed.length = 0
    const state = makeState(bot, { forward: true, sprint: true, jump: true })
    state.pitch = 0 // lookY = 0
    bot.physics.simulatePlayer(state, world)
    // jump boost 0.04 then pull toward 0 by 0.06: 0.04 * 0.94 = 0.0376
    expect(observed[0]!.velY).toBeCloseTo(0.04 * 0.94, 6)
    expect(observed[0]!.controlJump).toBe(false)
    expect(observed[0]!.jumpQueued).toBe(false)
    // final: 0.0376 * 0.8 (sprint skips gravity)
    expect(state.vel.y).toBeCloseTo(0.04 * 0.94 * 0.8, 6)
  })
})

describe('physics extension start_fall_flying bridge (vanilla LocalPlayer.aiStep 1.21.4)', () => {
  const AIR_WORLD = () => makeWorld(() => false)

  function makeElytraBot (options: {
    onGround?: boolean
    chest?: unknown
    position?: Vec3
  } = {}) {
    const bot = makeBot(options.position ?? new Vec3(0.5, 64, 0.5))
    bot.entity.id = 42
    bot.entity.onGround = options.onGround ?? false
    bot.entity.effects = {}
    bot.inventory = { slots: new Array(46).fill(null) }
    bot.inventory.slots[6] = options.chest === undefined ? { name: 'elytra' } : options.chest
    const writes: Array<{ name: string; params: any }> = []
    bot.writes = writes
    bot._client = {
      write: vi.fn((name: string, params: any) => {
        writes.push({ name, params })
      })
    }
    installPhysicsExtension(bot, null)
    return bot
  }

  function makeElytraState (bot: any, controlOverrides: Record<string, boolean> = {}) {
    const state = makeState(bot, controlOverrides)
    state.elytraFlying = bot.entity.elytraFlying === true
    state.flying = bot.entity.flying === true
    state.levitation = 0
    return state
  }

  it('does not send while grounded or when jump was already held from the ground', () => {
    const bot = makeElytraBot({ onGround: true })
    const world = AIR_WORLD()
    const state = makeElytraState(bot, { jump: true })
    bot.physics.simulatePlayer(state, world)
    expect(bot.writes).toEqual([])
    expect(state.elytraFlying).toBe(false)

    // Jump key still held on the next airborne tick: vanilla requires a fresh press.
    bot.entity.onGround = false
    const airborne = makeElytraState(bot, { jump: true })
    bot.physics.simulatePlayer(airborne, world)
    expect(bot.writes).toEqual([])
    expect(bot.entity.elytraFlying).not.toBe(true)
  })

  it('sends one start_fall_flying action on an airborne fresh jump with elytra and starts fall flying', () => {
    const bot = makeElytraBot({ onGround: false })
    const world = AIR_WORLD()
    const state = makeElytraState(bot, { jump: true })
    bot.physics.simulatePlayer(state, world)

    expect(bot.writes).toEqual([{
      name: 'entity_action',
      params: { entityId: 42, actionId: 'start_fall_flying', jumpBoost: 0 }
    }])
    expect(state.elytraFlying).toBe(true)
    expect(state.elytraEquipped).toBe(true)
    expect(bot.entity.elytraFlying).toBe(true)
    expect(bot.entity.pose).toBe('fall_flying')
    expect(bot.entity.height).toBe(0.6)
    expect(bot.entity.eyeHeight).toBe(0.4)

    // Held jump on later ticks while fall-flying must not duplicate the packet.
    for (let i = 0; i < 3; i++) {
      const next = makeElytraState(bot, { jump: true })
      bot.physics.simulatePlayer(next, world)
    }
    expect(bot.writes).toHaveLength(1)
  })

  it('requires releasing and pressing jump again after landing, and never sends from the ground', () => {
    const bot = makeElytraBot({ onGround: false })
    const world = AIR_WORLD()
    bot.physics.simulatePlayer(makeElytraState(bot, { jump: true }), world)
    expect(bot.writes).toHaveLength(1)

    // Land while jump is still held: landing clears fall flying server-side.
    bot.entity.onGround = true
    bot.entity.elytraFlying = false
    bot.physics.simulatePlayer(makeElytraState(bot, { jump: true }), world)
    expect(bot.writes).toHaveLength(1)

    // Walk off a ledge with jump still held: still no fresh press.
    bot.entity.onGround = false
    bot.physics.simulatePlayer(makeElytraState(bot, { jump: true }), world)
    expect(bot.writes).toHaveLength(1)

    // Release, then press jump while airborne -> sends again.
    bot.physics.simulatePlayer(makeElytraState(bot, { jump: false }), world)
    bot.physics.simulatePlayer(makeElytraState(bot, { jump: true }), world)
    expect(bot.writes).toHaveLength(2)
    expect(bot.writes[1]!.params.actionId).toBe('start_fall_flying')
  })

  it('does not send a grounded jump even with an elytra equipped; pressing again midair sends once', () => {
    const bot = makeElytraBot({ onGround: true })
    const world = AIR_WORLD()
    bot.physics.simulatePlayer(makeElytraState(bot, { jump: true }), world)
    expect(bot.writes).toHaveLength(0)

    // Release on the ground, then press after jumping/falling.
    bot.physics.simulatePlayer(makeElytraState(bot, { jump: false }), world)
    bot.entity.onGround = false
    bot.physics.simulatePlayer(makeElytraState(bot, { jump: true }), world)
    expect(bot.writes).toHaveLength(1)
  })

  it('requires an elytra in the chest slot (not boots/other items) and more than 1 durability', () => {
    const run = (chest: unknown, extra?: (bot: any) => void) => {
      const bot = makeElytraBot({ onGround: false, chest })
      if (extra !== undefined) extra(bot)
      bot.physics.simulatePlayer(makeElytraState(bot, { jump: true }), AIR_WORLD())
      return bot.writes.length
    }
    expect(run(null)).toBe(0)
    expect(run({ name: 'diamond_chestplate' })).toBe(0)
    expect(run(null, bot => { bot.inventory.slots[8] = { name: 'elytra' } })).toBe(0)
    // Vanilla canGlideUsing rejects nextDamageWillBreak (damage >= maxDurability - 1).
    expect(run({ name: 'elytra', maxDurability: 432, durabilityUsed: 431 })).toBe(0)
    expect(run({ name: 'elytra', maxDurability: 432, durabilityUsed: 430 })).toBe(1)
    expect(run({ name: 'elytra' })).toBe(1)
  })

  it('does not send in water', () => {
    const waterBot = makeElytraBot({ onGround: false, position: new Vec3(0.5, 64, 0.5) })
    const waterWorld = makeWorld((_x, y) => y >= 60 && y <= 66)
    waterBot.physics.simulatePlayer(makeElytraState(waterBot, { jump: true }), waterWorld)
    expect(waterBot.writes).toHaveLength(0)

    // Vanilla refreshes isInWater earlier in the same tick before aiStep: stale prior-tick
    // entity/state flags do not block a fresh jump on the tick the bot leaves the water.
    const exitedBot = makeElytraBot({ onGround: false })
    exitedBot.entity.isInWater = true
    const exitedState = makeElytraState(exitedBot, { jump: true })
    exitedState.isInWater = true
    exitedBot.physics.simulatePlayer(exitedState, AIR_WORLD())
    expect(exitedBot.writes).toHaveLength(1)
  })

  it('matches vanilla 1.21.4: lava alone does not block start_fall_flying', () => {
    // Player.tryToStartFallFlying checks !isFallFlying && canGlide && !isInWater; there is no
    // isInLava condition in the 1.21.4 client or server code.
    const bot = makeElytraBot({ onGround: false, position: new Vec3(0.5, 64, 0.5) })
    bot.entity.isInLava = true
    const state = makeElytraState(bot, { jump: true })
    state.isInLava = true
    bot.physics.simulatePlayer(state, AIR_WORLD())
    expect(bot.writes).toHaveLength(1)
  })

  it('does not send with the Levitation effect (state or entity effects map)', () => {
    const stateBot = makeElytraBot({ onGround: false })
    const state = makeElytraState(stateBot, { jump: true })
    state.levitation = 1
    stateBot.physics.simulatePlayer(state, AIR_WORLD())
    expect(stateBot.writes).toHaveLength(0)

    const effectBot = makeElytraBot({ onGround: false })
    effectBot.entity.effects = { 24: { id: 24, amplifier: 0, duration: 100 } }
    effectBot.physics.simulatePlayer(makeElytraState(effectBot, { jump: true }), AIR_WORLD())
    expect(effectBot.writes).toHaveLength(0)
  })

  it('does not send while flying (state, entity, abilities) or in spectator mode', () => {
    const cases: Array<(bot: any) => void> = [
      bot => { bot.entity.flying = true },
      bot => { bot.abilities = { flying: true } },
      bot => { bot.game = { gameMode: 'spectator' } }
    ]
    for (const setup of cases) {
      const bot = makeElytraBot({ onGround: false })
      setup(bot)
      const state = makeElytraState(bot, { jump: true })
      if (bot.entity.flying === true) state.flying = true
      bot.physics.simulatePlayer(state, AIR_WORLD())
      expect(bot.writes).toHaveLength(0)
    }

    // PlayerState.flying alone (entity.flying not set) also suppresses start_fall_flying.
    const stateFlyingBot = makeElytraBot({ onGround: false })
    const stateFlying = makeElytraState(stateFlyingBot, { jump: true })
    stateFlying.flying = true
    stateFlyingBot.physics.simulatePlayer(stateFlying, AIR_WORLD())
    expect(stateFlyingBot.writes).toHaveLength(0)

    // Creative without active flight (abilities.mayfly, flying=false) can still start gliding.
    const creative = makeElytraBot({ onGround: false })
    creative.abilities = { flying: false, mayFly: true }
    creative.physics.simulatePlayer(makeElytraState(creative, { jump: true }), AIR_WORLD())
    expect(creative.writes).toHaveLength(1)
  })

  it('does not send while riding a vehicle or on a climbable block (vanilla onClimbable)', () => {
    const vehicleBot = makeElytraBot({ onGround: false })
    vehicleBot.entity.vehicle = {}
    vehicleBot.physics.simulatePlayer(makeElytraState(vehicleBot, { jump: true }), AIR_WORLD())
    expect(vehicleBot.writes).toHaveLength(0)

    const botVehicle = makeElytraBot({ onGround: false })
    botVehicle.vehicle = {}
    botVehicle.physics.simulatePlayer(makeElytraState(botVehicle, { jump: true }), AIR_WORLD())
    expect(botVehicle.writes).toHaveLength(0)

    const ladderWorld = {
      getBlock (pos: Vec3) {
        const y = Math.floor(pos.y)
        if (y === 64) return { name: 'ladder', metadata: 0, shapes: [], boundingBox: 'empty' }
        return block('air')
      }
    }
    const ladderBot = makeElytraBot({ onGround: false })
    ladderBot.physics.simulatePlayer(makeElytraState(ladderBot, { jump: true }), ladderWorld)
    expect(ladderBot.writes).toHaveLength(0)

    // Open trapdoor with a ladder directly below is climbable too.
    const trapdoorWorld = {
      getBlock (pos: Vec3) {
        const y = Math.floor(pos.y)
        if (y === 64) {
          return {
            name: 'oak_trapdoor',
            metadata: 0,
            isWaterlogged: false,
            getProperties: () => ({ open: 'true', waterlogged: 'false' }),
            shapes: [],
            boundingBox: 'block'
          }
        }
        if (y === 63) {
          return {
            name: 'ladder',
            metadata: 0,
            isWaterlogged: false,
            getProperties: () => ({ waterlogged: 'false' }),
            shapes: [],
            boundingBox: 'empty'
          }
        }
        return block('air')
      }
    }
    const trapdoorBot = makeElytraBot({ onGround: false })
    trapdoorBot.physics.simulatePlayer(makeElytraState(trapdoorBot, { jump: true }), trapdoorWorld)
    expect(trapdoorBot.writes).toHaveLength(0)
  })

  it('prefers bot.elytraFly and does not double-send through _client', async () => {
    const bot = makeElytraBot({ onGround: false })
    bot.elytraFly = vi.fn(() => Promise.resolve())
    bot.physics.simulatePlayer(makeElytraState(bot, { jump: true }), AIR_WORLD())
    expect(bot.elytraFly).toHaveBeenCalledTimes(1)
    expect(bot._client.write).not.toHaveBeenCalled()
    expect(bot.entity.elytraFlying).toBe(true)
    await Promise.resolve()
    expect(bot._client.write).not.toHaveBeenCalled()
  })

  it('falls back to the raw entity_action packet when elytraFly rejects or is unavailable', async () => {
    const rejecting = makeElytraBot({ onGround: false })
    rejecting.elytraFly = vi.fn(() => Promise.reject(new Error('stale flags')))
    rejecting.physics.simulatePlayer(makeElytraState(rejecting, { jump: true }), AIR_WORLD())
    await Promise.resolve()
    expect(rejecting.writes).toEqual([{
      name: 'entity_action',
      params: { entityId: 42, actionId: 'start_fall_flying', jumpBoost: 0 }
    }])

    const throwing = makeElytraBot({ onGround: false })
    throwing.elytraFly = vi.fn(() => { throw new Error('no elytra') })
    throwing.physics.simulatePlayer(makeElytraState(throwing, { jump: true }), AIR_WORLD())
    expect(throwing.writes).toHaveLength(1)

    const bare = makeElytraBot({ onGround: false })
    delete bare._client
    expect(() => bare.physics.simulatePlayer(makeElytraState(bare, { jump: true }), AIR_WORLD())).not.toThrow()
    expect(bare.entity.elytraFlying).toBe(true)
  })

  it('uses the effective control state after the sprint-key override', () => {
    const bot = makeElytraBot({ onGround: false })
    const ext = getPhysicsExtension(bot)!
    ext.setSprintKeyOverride(() => true)
    const state = makeElytraState(bot, { forward: true, jump: true, sprint: false })
    bot.physics.simulatePlayer(state, AIR_WORLD())
    expect(state.isSprinting).toBe(true)
    expect(bot.writes).toHaveLength(1)
  })
})
