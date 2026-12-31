import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import { installPhysicsExtension } from '../../src/mineflayer/physicsExtension'

const require = createRequire(import.meta.url)
const { Physics } = require('prismarine-physics')
const registry = require('prismarine-registry')('1.21.4')
const LADDER_ID: number = registry.blocksByName.ladder.id

const F = Math.fround
const AIRDRAG = F(0.98)
const GRAVITY = 0.08

interface BlockSpec {
  name: string
  trapdoor?: boolean
}

function makeClimbWorld (spec: BlockSpec) {
  const blocks = new Map<string, any>()
  const blockAt = (x: number, y: number, z: number) => {
    const key = `${x},${y},${z}`
    const cached = blocks.get(key)
    if (cached !== undefined) return cached
    const position = new Vec3(x, y, z)
    let block: any
    if (spec.trapdoor) {
      if (x === 0 && y === 64 && z === 0) {
        block = {
          type: 0,
          metadata: 0,
          name: 'oak_trapdoor',
          isWaterlogged: false,
          boundingBox: 'empty',
          shapes: [],
          position,
          getProperties: () => ({ open: true, waterlogged: false })
        }
      } else if (x === 0 && y === 63 && z === 0) {
        block = {
          type: LADDER_ID,
          metadata: 0,
          name: 'ladder',
          isWaterlogged: false,
          boundingBox: 'empty',
          shapes: [],
          position,
          getProperties: () => ({ waterlogged: false })
        }
      } else {
        block = { type: 0, metadata: 0, name: 'air', isWaterlogged: false, boundingBox: 'empty', shapes: [], position }
      }
    } else if (x === 0 && z === 0 && y >= 55 && y <= 75) {
      block = {
        type: LADDER_ID,
        metadata: 0,
        name: spec.name,
        isWaterlogged: false,
        boundingBox: 'empty',
        shapes: [],
        position,
        getProperties: () => ({})
      }
    } else {
      block = { type: 0, metadata: 0, name: 'air', isWaterlogged: false, boundingBox: 'empty', shapes: [], position }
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

interface ClimbTickOptions {
  world: ReturnType<typeof makeClimbWorld>
  pos?: Vec3
  vel?: Vec3
  jump?: boolean
  sneak?: boolean
  onGround?: boolean
  slowFalling?: number
  levitation?: number
}

function makeClimbBotAndState (opts: ClimbTickOptions) {
  const bot = new EventEmitter() as any
  bot.game = { gameMode: 'survival' }
  bot.entity = {
    position: (opts.pos ?? new Vec3(0.5, 64, 0.5)).clone(),
    velocity: new Vec3(0, 0, 0),
    yaw: Math.PI,
    pitch: 0,
    onGround: opts.onGround ?? false,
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
    attributes: {}
  }
  bot.physics = Physics(registry, opts.world)
  bot.getControlState = (control: string) => Boolean(bot.controlState?.[control])
  installPhysicsExtension(bot, null)
  const state: any = {
    pos: (opts.pos ?? new Vec3(0.5, 64, 0.5)).clone(),
    vel: (opts.vel ?? new Vec3(0, 0, 0)).clone(),
    onGround: opts.onGround ?? false,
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
    attributes: {},
    yaw: Math.PI,
    pitch: 0,
    control: {
      forward: false,
      back: false,
      left: false,
      right: false,
      jump: opts.jump === true,
      sprint: false,
      sneak: opts.sneak === true
    },
    jumpBoost: 0,
    speed: 0,
    slowness: 0,
    dolphinsGrace: 0,
    slowFalling: opts.slowFalling ?? 0,
    levitation: opts.levitation ?? 0,
    depthStrider: 0,
    elytraEquipped: false
  }
  return { bot, state }
}

const CLIMB_BLOCKS: { label: string, spec: BlockSpec }[] = [
  { label: 'ladder', spec: { name: 'ladder' } },
  { label: 'vine', spec: { name: 'vine' } },
  { label: 'weeping vines', spec: { name: 'weeping_vines' } },
  { label: 'weeping vines plant', spec: { name: 'weeping_vines_plant' } },
  { label: 'twisting vines', spec: { name: 'twisting_vines' } },
  { label: 'cave vines', spec: { name: 'cave_vines' } },
  { label: 'cave vines plant', spec: { name: 'cave_vines_plant' } },
  { label: 'open trapdoor above ladder', spec: { name: 'oak_trapdoor', trapdoor: true } }
]

describe('physics extension climbable travel (vanilla 1.21.4 order)', () => {
  for (const { label, spec } of CLIMB_BLOCKS) {
    it(`climbs ${label} with jump held: 0.2 set after move, then 0.08 gravity and 0.98f air drag`, () => {
      const world = makeClimbWorld(spec)
      const { bot, state } = makeClimbBotAndState({ world, jump: true })
      bot.physics.simulatePlayer(state, world)
      const expectedY = (0.2 - GRAVITY) * AIRDRAG
      expect(state.vel.y).toBeCloseTo(expectedY, 12)
      expect(state.pos.y).toBeCloseTo(64, 12) // move used the pre-move velocity

      // Steady climbing: the pre-move velocity is the previous tick's 0.1176, so the player rises
      // 0.1176 blocks per tick; the post-move climb set keeps it at 0.1176 after gravity/drag.
      bot.physics.simulatePlayer(state, world)
      expect(state.pos.y).toBeCloseTo(64 + expectedY, 10)
      expect(state.vel.y).toBeCloseTo(expectedY, 12)
    })
  }

  it('clamps horizontal velocity to ±0.15 while on a climbable before moving', () => {
    const world = makeClimbWorld({ name: 'vine' })
    const { bot, state } = makeClimbBotAndState({
      world,
      jump: true,
      vel: new Vec3(0.5, 0, -0.5)
    })
    bot.physics.simulatePlayer(state, world)
    expect(state.pos.x - 0.5).toBeCloseTo(0.15, 12)
    expect(state.pos.z - 0.5).toBeCloseTo(-0.15, 12)
    expect(state.vel.x).toBeCloseTo(0.15 * 0.91, 12) // airborne friction after move
    expect(state.vel.z).toBeCloseTo(-0.15 * 0.91, 12)
    expect(state.vel.y).toBeCloseTo((0.2 - GRAVITY) * AIRDRAG, 12)
  })

  it('holds sneak on a climbable: no downward clamp to -0.15, only post-tick gravity', () => {
    const world = makeClimbWorld({ name: 'ladder' })
    const { bot, state } = makeClimbBotAndState({
      world,
      sneak: true,
      vel: new Vec3(0, -0.5, 0)
    })
    bot.physics.simulatePlayer(state, world)
    // o() raised y to 0 before move, so the player did not descend this tick; l() gravity then
    // leaves the usual -0.08 * 0.98 residual velocity.
    expect(state.pos.y).toBeCloseTo(64, 12)
    expect(state.vel.y).toBeCloseTo((0 - GRAVITY) * AIRDRAG, 12)

    const noSneak = makeClimbBotAndState({ world, vel: new Vec3(0, -0.5, 0) })
    noSneak.bot.physics.simulatePlayer(noSneak.state, world)
    expect(noSneak.state.pos.y - 64).toBeCloseTo(-0.15, 12)
    expect(noSneak.state.vel.y).toBeCloseTo((-0.15 - GRAVITY) * AIRDRAG, 12)
  })

  it('uses slow-falling gravity 0.01 when not jumping on a climbable', () => {
    const world = makeClimbWorld({ name: 'vine' })
    const { bot, state } = makeClimbBotAndState({ world, vel: new Vec3(0, 0, 0), slowFalling: 1 })
    bot.physics.simulatePlayer(state, world)
    expect(state.pos.y).toBeCloseTo(64, 12)
    expect(state.vel.y).toBeCloseTo((0 - 0.01) * AIRDRAG, 12)
  })

  it('climbing jump ignores slow falling (delta.y set to 0.2 is positive when fn() runs)', () => {
    const world = makeClimbWorld({ name: 'ladder' })
    const { bot, state } = makeClimbBotAndState({ world, jump: true, slowFalling: 1 })
    bot.physics.simulatePlayer(state, world)
    expect(state.vel.y).toBeCloseTo((0.2 - GRAVITY) * AIRDRAG, 12)
  })

  it('does not climb while flying (Player.onClimbable is false)', () => {
    const world = makeClimbWorld({ name: 'ladder' })
    const { bot, state } = makeClimbBotAndState({ world, jump: true })
    state.flying = true
    bot.entity.flying = true
    bot.physics.simulatePlayer(state, world)
    // control.jump suppressed; prismarine's normal branch sees no climbable, so only gravity acts
    expect(state.vel.y).toBeCloseTo((0 - GRAVITY) * AIRDRAG, 12)
    expect(state.pos.y).toBeCloseTo(64, 12)
  })
})
