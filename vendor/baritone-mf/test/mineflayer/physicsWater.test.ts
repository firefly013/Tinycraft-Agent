import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import { installPhysicsExtension } from '../../src/mineflayer/physicsExtension'

const require = createRequire(import.meta.url)
const { Physics } = require('prismarine-physics')
const registry = require('prismarine-registry')('1.21.4')
const WATER_TYPE: number = registry.blocksByName.water.id

const F = Math.fround
const FLOAT_0_8 = F(0.8)
const FLOAT_0_9 = F(0.9)
const FLOAT_0_02 = F(0.02)
const FLOAT_0_54600006 = F(0.54600006)
const FLOAT_0_1 = F(0.1)
const FLOAT_0_3 = F(0.3)
const FLOAT_0_2 = F(0.2)
const FLOAT_DEPTH_STRIDER_STEP = F(0.33333334)

function makeWaterWorld () {
  const blocks = new Map<string, any>()
  const blockAt = (x: number, y: number, z: number) => {
    const key = `${x},${y},${z}`
    let block = blocks.get(key)
    if (block !== undefined) return block
    const position = new Vec3(x, y, z)
    if (y >= 40 && y <= 80) {
      block = {
        type: WATER_TYPE,
        metadata: 0,
        name: 'water',
        isWaterlogged: false,
        boundingBox: 'empty',
        shapes: [],
        position
      }
    } else {
      block = {
        type: 0,
        metadata: 0,
        name: 'air',
        isWaterlogged: false,
        boundingBox: 'empty',
        shapes: [],
        position
      }
    }
    blocks.set(key, block)
    return block
  }
  return {
    getBlock (pos: Vec3) {
      return blockAt(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z))
    }
  }
}

interface TickOptions {
  onGround: boolean
  sprinting: boolean
  level: number
  velY?: number
  slowFalling?: number
  speedEffect?: number
  depthStriderState?: number
  boots?: unknown
  attributes?: Record<string, unknown>
}

function makeBotAndState (world: any, opts: TickOptions) {
  const bot = new EventEmitter() as any
  bot.entity = {
    position: new Vec3(0.5, 64, 0.5),
    velocity: new Vec3(0, 0, 0),
    yaw: Math.PI, // mineflayer yaw π -> input forward is +z
    pitch: 0,
    onGround: opts.onGround,
    width: 0.6,
    height: 1.8,
    eyeHeight: 1.62,
    isInWater: false,
    isInLava: false,
    isUnderWater: false,
    isSwimming: false,
    isSprinting: false,
    pose: 'standing',
    effects: {},
    vehicle: null,
    attributes: opts.attributes
  }
  bot.physics = Physics(registry, world)
  bot.getControlState = (control: string) => Boolean(bot.controlState?.[control])
  if (opts.boots !== undefined) {
    bot.inventory = { slots: new Array(46).fill(null) }
    bot.inventory.slots[8] = opts.boots
  }
  installPhysicsExtension(bot, null)
  const state: any = {
    pos: new Vec3(0.5, 64, 0.5),
    vel: new Vec3(0, opts.velY ?? 0, 0),
    onGround: opts.onGround,
    isInWater: false,
    isInLava: false,
    lavaHeight: 0,
    isInWeb: false,
    isCollidedHorizontally: false,
    minorHorizontalCollision: false,
    isCollidedVertically: false,
    isSprinting: false,
    isSwimming: false,
    isUnderWater: false,
    elytraFlying: false,
    jumpTicks: 0,
    jumpQueued: false,
    fireworkRocketDuration: 0,
    flying: false,
    flyingSpeed: 0.05,
    attributes: opts.attributes,
    yaw: Math.PI,
    pitch: 0,
    control: {
      forward: true,
      back: false,
      left: false,
      right: false,
      jump: false,
      sprint: opts.sprinting,
      sneak: false
    },
    jumpBoost: 0,
    speed: opts.speedEffect ?? 0,
    slowness: 0,
    dolphinsGrace: 0,
    slowFalling: opts.slowFalling ?? 0,
    levitation: 0,
    depthStrider: opts.depthStriderState ?? opts.level,
    elytraEquipped: false
  }
  return { bot, state }
}

function simulateOneTick (opts: TickOptions) {
  const world = makeWaterWorld()
  const { bot, state } = makeBotAndState(world, opts)
  bot.physics.simulatePlayer(state, world)
  return { bot, state }
}

function vanillaDepthStriderEfficiency (level: number): number {
  if (level <= 0) return 0
  const amount = F(FLOAT_DEPTH_STRIDER_STEP + F(FLOAT_DEPTH_STRIDER_STEP * F(level - 1)))
  return F(Math.min(1, Math.max(0, amount)))
}

function vanillaMovementSpeed (sprinting: boolean, speedEffect = 0): number {
  let value = FLOAT_0_1
  if (sprinting) value *= 1 + FLOAT_0_3
  if (speedEffect > 0) value *= 1 + FLOAT_0_2 * speedEffect
  return F(value)
}

function vanillaWaterTravel (opts: { level: number, onGround: boolean, sprinting: boolean, speedEffect?: number }) {
  let efficiency = vanillaDepthStriderEfficiency(opts.level)
  if (!opts.onGround) efficiency = F(efficiency * 0.5)
  let drag = opts.sprinting ? FLOAT_0_9 : FLOAT_0_8
  let acceleration = FLOAT_0_02
  if (efficiency > 0) {
    drag = F(drag + F(F(FLOAT_0_54600006 - drag) * efficiency))
    const speed = vanillaMovementSpeed(opts.sprinting, opts.speedEffect ?? 0)
    acceleration = F(acceleration + F(F(speed - acceleration) * efficiency))
  }
  return { drag, acceleration }
}

describe('physics extension water travel golden values (prismarine-physics + vanilla 1.21.4)', () => {
  for (const onGround of [true, false]) {
    for (const sprinting of [false, true]) {
      for (const level of [0, 1, 2, 3]) {
        it(`matches vanilla depth strider ${level}, onGround=${String(onGround)}, sprinting=${String(sprinting)}`, () => {
          const { state } = simulateOneTick({ onGround, sprinting, level })
          const expected = vanillaWaterTravel({ level, onGround, sprinting })
          const expectedPreMoveZ = 0.98 * expected.acceleration
          const expectedZ = expectedPreMoveZ * expected.drag
          expect(state.pos.z - 0.5).toBeCloseTo(expectedPreMoveZ, 10)
          expect(state.vel.z).toBeCloseTo(expectedZ, 10)
          expect(state.vel.x).toBeCloseTo(0, 12)
          // non-sprinting water applies gravity 0.08/16; sprinting skips applyFluidMovingSpeed
          expect(state.vel.y).toBeCloseTo(sprinting ? 0 : -0.005, 12)
          expect(state.pos.y).toBeCloseTo(64, 12)
        })
      }
    }
  }

  it('reads depth strider from 1.21.4 component boots when prismarine depthStrider is 0', () => {
    const boots = {
      type: 1,
      name: 'diamond_boots',
      componentMap: new Map([
        ['enchantments', { type: 'enchantments', data: [{ name: 'depth_strider', lvl: 2 }] }]
      ])
    }
    const { state } = simulateOneTick({ onGround: true, sprinting: false, level: 2, depthStriderState: 0, boots })
    const expected = vanillaWaterTravel({ level: 2, onGround: true, sprinting: false })
    expect(state.vel.z).toBeCloseTo(0.98 * expected.acceleration * expected.drag, 10)
    expect(state.pos.z - 0.5).toBeCloseTo(0.98 * expected.acceleration, 10)
  })

  it('reads numerically-encoded prismarine-item component enchantments', () => {
    const boots = {
      type: 1,
      name: 'diamond_boots',
      // prismarine-item returns the raw protocol component data object for 1.21.4 slots
      enchants: { enchantments: [{ id: 7, level: 3 }], showTooltip: true }
    }
    const { state } = simulateOneTick({ onGround: true, sprinting: true, level: 3, depthStriderState: 0, boots })
    const expected = vanillaWaterTravel({ level: 3, onGround: true, sprinting: true })
    expect(state.vel.z).toBeCloseTo(0.98 * expected.acceleration * expected.drag, 10)
  })

  it('uses movement_speed attribute and Speed effect for water acceleration', () => {
    const attributes = {
      'minecraft:movement_speed': { value: 0.2, modifiers: [{ uuid: 'test', operation: 0, amount: 0.05 }] }
    }
    const { state } = simulateOneTick({
      onGround: true,
      sprinting: false,
      level: 2,
      speedEffect: 1,
      attributes
    })
    // vanilla attribute: base 0.25 + Speed I (0.2f multiply_total) -> cross 1.2
    const speed = F(0.25 * (1 + FLOAT_0_2))
    let efficiency = vanillaDepthStriderEfficiency(2)
    const drag = F(FLOAT_0_8 + F(F(FLOAT_0_54600006 - FLOAT_0_8) * efficiency))
    let acceleration = FLOAT_0_02
    acceleration = F(acceleration + F(F(speed - acceleration) * efficiency))
    expect(state.vel.z).toBeCloseTo(0.98 * acceleration * drag, 9)
    expect(state.pos.z - 0.5).toBeCloseTo(0.98 * acceleration, 9)
  })

  it('applies dolphins grace drag 0.96f after the water-movement-efficiency blend', () => {
    const world = makeWaterWorld()
    const { bot, state } = makeBotAndState(world, { onGround: true, sprinting: true, level: 3 })
    state.dolphinsGrace = 1
    bot.entity.dolphinsGrace = 1
    bot.physics.simulatePlayer(state, world)
    let efficiency = vanillaDepthStriderEfficiency(3)
    let acceleration = FLOAT_0_02
    const speed = vanillaMovementSpeed(true)
    acceleration = F(acceleration + F(F(speed - acceleration) * efficiency))
    expect(state.vel.z).toBeCloseTo(0.98 * acceleration * F(0.96), 9)
    expect(state.pos.z - 0.5).toBeCloseTo(0.98 * acceleration, 9)
  })
})

describe('physics extension slow falling / applyFluidMovingSpeed clamp', () => {
  it('clamps a slow-falling floating player to -0.003 (vanilla clamp band)', () => {
    const { state } = simulateOneTick({ onGround: false, sprinting: false, level: 0, velY: 0, slowFalling: 1 })
    expect(state.vel.y).toBe(-0.003)
    expect(state.pos.y).toBeCloseTo(64, 12)
  })

  it('subtracts slow-falling gravity 0.01/16 outside the clamp band', () => {
    const { state } = simulateOneTick({ onGround: false, sprinting: false, level: 0, velY: -0.05, slowFalling: 1 })
    const motionY = -0.05 * FLOAT_0_8
    expect(state.vel.y).toBeCloseTo(motionY - 0.01 / 16, 12)
    expect(state.pos.y - 64).toBeCloseTo(-0.05, 12)
  })

  it('sprinting swimming skips applyFluidMovingSpeed gravity and the clamp band', () => {
    const { bot, state } = simulateOneTick({ onGround: false, sprinting: true, level: 2, velY: 0, slowFalling: 1 })
    expect(bot.entity.isSwimming).toBe(true)
    expect(state.vel.y).toBe(0)
    expect(state.vel.y).not.toBe(-0.003)
    expect(state.pos.y).toBeCloseTo(64, 12)
  })

  it('sprinting swimming keeps the full 0.8f y multiply without slow-falling gravity', () => {
    const { state } = simulateOneTick({ onGround: false, sprinting: true, level: 2, velY: -0.01, slowFalling: 1 })
    // Player.travel swim pull toward lookY=0 by 0.06, then getFluidFallingAdjustedMovement is a
    // plain 0.8f y multiply while sprinting (no gravity, no clamp band).
    const yAfterSwimPull = -0.01 + (0 - -0.01) * 0.06
    expect(state.vel.y).toBeCloseTo(yAfterSwimPull * FLOAT_0_8, 12)
    expect(state.pos.y - 64).toBeCloseTo(yAfterSwimPull, 12)
  })

  it('corrects a prismarine build that already clamps the slow-falling band to -0.003', () => {
    const world = makeWaterWorld()
    const { bot, state } = makeBotAndState(world, { onGround: false, sprinting: true, level: 0 })
    // Replace simulatePlayer with a clamping-water-branch stub before installing the extension.
    installPhysicsExtension(bot, null).uninstall()
    bot.physics.simulatePlayer = (entity: any) => {
      entity.isInWater = true
      if (Math.abs(entity.vel.y) < 0.003) entity.vel.y = 0
      const gravityMultiplier = entity.vel.y <= 0 && entity.slowFalling > 0 ? 0.125 : 1
      const isFalling = entity.vel.y <= 0
      entity.vel.y *= 0.8
      const gravity = 0.08 * gravityMultiplier
      entity.vel.y = isFalling &&
        Math.abs(entity.vel.y - 0.005) >= 0.003 &&
        Math.abs(entity.vel.y - gravity / 16) < 0.003
        ? -0.003
        : entity.vel.y - gravity / 16
      return entity
    }
    installPhysicsExtension(bot, null)
    state.slowFalling = 1
    bot.physics.simulatePlayer(state, world)
    // vanilla sprinting skips applyFluidMovingSpeed's gravity and clamp band
    expect(state.vel.y).toBeCloseTo(0, 12)
  })

  it('uses upward gravity 0.08/16 when slow falling is active but motionY > 0', () => {
    const { state } = simulateOneTick({ onGround: false, sprinting: false, level: 0, velY: 0.05, slowFalling: 1 })
    expect(state.vel.y).toBeCloseTo(0.05 * FLOAT_0_8 - 0.08 / 16, 12)
  })
})
