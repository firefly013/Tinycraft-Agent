import { describe, expect, it } from 'vitest'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import { MineflayerPlayer } from '../../src/mineflayer/player'
import { captureChunk, MineflayerLoadedChunkSource, toChunkEvent, toBlockChangeEvent, chunkCoordsFromCorner } from '../../src/mineflayer/worldBridge'
import { wireBotEvents } from '../../src/mineflayer/events'
import { BlockState } from '../../src/utils/BlockState'
import { ChunkEventType } from '../../src/api/event/events/ChunkEvent'
import { EventState } from '../../src/api/event/events/type/EventState'

const STONE_ID = BlockState.fromName('stone').stateId
const LADDER_ID = BlockState.fromName('ladder').stateId

function makeColumn (special: { x: number; y: number; z: number; stateId: number } | null = null) {
  return {
    minY: -64,
    worldHeight: 384,
    // ChunkColumn expects chunk-local x/z (0..15) and absolute y, like prismarine-world posInChunk.
    getBlockStateId (pos: Vec3): number {
      if (pos.x < 0 || pos.x > 15 || pos.z < 0 || pos.z > 15) {
        throw new Error(`ChunkColumn.getBlockStateId expects local x/z, got ${pos.x},${pos.z}`)
      }
      if (special !== null && pos.x === special.x && pos.y === special.y && pos.z === special.z) {
        return special.stateId
      }
      return 0
    }
  }
}

function makeBot (opts: { entity?: Record<string, any>; column?: ReturnType<typeof makeColumn> | null; slots?: any[] } = {}): Bot {
  const entity = {
    position: new Vec3(5.5, 64, 5.5),
    velocity: new Vec3(0, 0, 0),
    onGround: true,
    yaw: Math.PI,
    pitch: 0,
    height: 1.8,
    effects: {},
    attributes: {},
    isSprinting: false,
    isCollidedHorizontally: false,
    ...opts.entity
  }
  const slots = opts.slots ?? new Array(46).fill(null)
  return {
    entity,
    game: { minY: -64, height: 384, gameMode: 'survival' },
    world: {
      getColumn: (cx: number, cz: number) => (cx === 0 && cz === 0 ? (opts.column ?? makeColumn()) : null)
    },
    registry: { effectsByName: { Speed: { id: 0 }, Slowness: { id: 1 }, Haste: { id: 3 }, JumpBoost: { id: 7 } } },
    inventory: { slots },
    quickBarSlot: 0,
    food: 20,
    oxygenLevel: 20,
    blockAt: (pos: Vec3) => {
      if (pos.x === 5 && pos.y === 64 && pos.z === 5) return { stateId: LADDER_ID, position: pos }
      return { stateId: 0, position: pos }
    },
    getControlState: () => false,
    swingArm: () => {},
    setQuickBarSlot: function (this: any, slot: number) { (this as any).quickBarSlot = slot }
  } as unknown as Bot
}

describe('MineflayerPlayer', () => {
  it('converts between mineflayer radians and Minecraft degree rotations', () => {
    const bot = makeBot()
    const player = new MineflayerPlayer(bot)
    expect(player.getYRot()).toBeCloseTo(0) // yaw π => MC 0
    expect(player.getXRot()).toBeCloseTo(0)
    player.setYRot(90)
    expect(player.getYRot()).toBeCloseTo(90)
    player.setYRot(-45)
    expect(player.getYRot()).toBeCloseTo(-45)
    player.setXRot(30)
    expect(player.getXRot()).toBeCloseTo(30)
    player.setXRot(-60)
    expect(player.getXRot()).toBeCloseTo(-60)
  })

  it('reports eye height for standing, crouching and swimming poses', () => {
    const bot = makeBot()
    const player = new MineflayerPlayer(bot)
    expect(player.getEyeHeight()).toBeCloseTo(1.62)
    expect(player.getEyeHeight('crouching')).toBeCloseTo(1.27)
    expect(player.getEyeHeight('swimming')).toBeCloseTo(0.4)
    ;(bot.entity as any).isSwimming = true
    expect(player.getEyeHeight()).toBeCloseTo(0.4)
    expect(player.isSwimming()).toBe(true)
  })

  it('prefers physics-extension pose/fluid fields when present', () => {
    const bot = makeBot({ entity: { eyeHeight: 1.27, width: 0.6, height: 1.5, fluidHeight: { water: 0.75, lava: 0 } } })
    const player = new MineflayerPlayer(bot)
    expect(player.getEyeHeight()).toBeCloseTo(1.27)
    expect(player.getEyeHeight('crouching')).toBeCloseTo(1.27)
    expect(player.getBoundingBox().maxY - player.getBoundingBox().minY).toBeCloseTo(1.5)
    expect(player.getFluidHeight('water')).toBeCloseTo(0.75)
    expect(player.getFluidHeight('lava')).toBe(0)
  })

  it('maps air supply from mineflayer oxygenLevel units back to ticks', () => {
    const bot = makeBot()
    const player = new MineflayerPlayer(bot)
    expect(player.getMaxAirSupply()).toBe(300)
    expect(player.getAirSupply()).toBe(300)
    ;(bot as any).oxygenLevel = 10
    expect(player.getAirSupply()).toBe(150)
  })

  it('maps inventory slots (hotbar 0-8, main 9-35, offhand 45)', () => {
    const slots = new Array(46).fill(null)
    slots[36] = { type: 1, name: 'diamond_pickaxe', count: 1, enchants: [{ name: 'efficiency', lvl: 5 }] }
    slots[9] = { type: 2, name: 'dirt', count: 10 }
    slots[45] = { type: 3, name: 'shield', count: 1 }
    const bot = makeBot({ slots })
    const player = new MineflayerPlayer(bot)
    const inv = player.getInventory()
    expect(inv.items[0]!.name).toBe('diamond_pickaxe')
    expect(inv.items[0]!.enchantments).toEqual([{ name: 'efficiency', level: 5 }])
    expect(inv.items[9]!.name).toBe('dirt')
    expect(inv.offhand[0]!.name).toBe('shield')
    expect(inv.selected).toBe(0)
    expect(inv.getItem(1).isEmpty()).toBe(true)
    inv.selected = 3
    expect((bot as any).quickBarSlot).toBe(3)
    expect(player.getItemInHand().isEmpty()).toBe(true)
  })

  it('maps equipment slots through getItemBySlot', () => {
    const slots = new Array(46).fill(null)
    slots[5] = { type: 10, name: 'diamond_helmet', count: 1 }
    slots[6] = { type: 11, name: 'iron_chestplate', count: 1 }
    slots[7] = { type: 12, name: 'leather_leggings', count: 1 }
    slots[8] = { type: 13, name: 'golden_boots', count: 1, enchants: [{ name: 'frost_walker', lvl: 2 }] }
    slots[36] = { type: 14, name: 'dirt', count: 5 }
    slots[38] = { type: 15, name: 'diamond_sword', count: 1 }
    slots[45] = { type: 16, name: 'shield', count: 1 }
    const bot = makeBot({ slots })
    ;(bot as any).quickBarSlot = 2
    const player = new MineflayerPlayer(bot)
    expect(player.getItemBySlot('head').name).toBe('diamond_helmet')
    expect(player.getItemBySlot('chest').name).toBe('iron_chestplate')
    expect(player.getItemBySlot('legs').name).toBe('leather_leggings')
    expect(player.getItemBySlot('feet').name).toBe('golden_boots')
    expect(player.getItemBySlot('feet').enchantments).toEqual([{ name: 'frost_walker', level: 2 }])
    expect(player.getItemBySlot('mainhand').name).toBe('diamond_sword')
    expect(player.getItemBySlot('offhand').name).toBe('shield')
    const emptyPlayer = new MineflayerPlayer(makeBot())
    expect(emptyPlayer.getItemBySlot('head').isEmpty()).toBe(true)
    expect(emptyPlayer.getItemBySlot('mainhand').isEmpty()).toBe(true)
    expect(emptyPlayer.getItemBySlot('offhand').isEmpty()).toBe(true)
  })

  it('reads effects and attribute values', () => {
    const bot = makeBot({ entity: { effects: { 3: { amplifier: 1 } }, attributes: { 'minecraft:movement_speed': { value: 0.1, modifiers: [{ operation: 0, amount: 0.02 }] } } } })
    const player = new MineflayerPlayer(bot)
    expect(player.hasEffect('Haste')).toBe(true)
    expect(player.hasEffect('JumpBoost')).toBe(false)
    expect(player.getEffect('Haste')!.getAmplifier()).toBe(1)
    expect(player.getEffect('JumpBoost')).toBeNull()
    expect(player.getAttributeValue('minecraft:movement_speed')).toBeCloseTo(0.12)
  })

  it('resolves protocol attribute keys (generic.*) alongside resource names', () => {
    const bot = makeBot({
      entity: {
        attributes: {
          'generic.movement_speed': { value: 0.1, modifiers: [{ operation: 0, amount: 0.02 }] },
          'generic.gravity': { value: 0.08, modifiers: [] },
          'water_movement_efficiency': { value: 0, modifiers: [{ operation: 0, amount: 0.33333334 }] }
        }
      }
    })
    const player = new MineflayerPlayer(bot)
    expect(player.getAttributeValue('minecraft:movement_speed')).toBeCloseTo(0.12)
    expect(player.getAttributeValue('minecraft:gravity')).toBeCloseTo(0.08)
    expect(player.getAttributeValue('minecraft:water_movement_efficiency')).toBeCloseTo(0.33333334)
    expect(player.getSpeed()).toBeCloseTo(0.12)
  })

  it('reads movement speed with the client-side sprinting modifier', () => {
    const bot = makeBot({ entity: { attributes: { 'minecraft:movement_speed': { value: 0.1, modifiers: [] } } } })
    const player = new MineflayerPlayer(bot)
    expect(player.getSpeed()).toBeCloseTo(0.1)
    ;(bot.entity as any).isSprinting = true
    expect(player.getSpeed()).toBeCloseTo(0.13)
    ;(bot.entity as any).attributes['minecraft:movement_speed'].modifiers.push({
      uuid: '662a6b8d-da3e-4c1c-8813-96ea6097278d',
      operation: 2,
      amount: 0.3
    })
    expect(player.getSpeed()).toBeCloseTo(0.13)
    ;(bot.entity as any).attributes = undefined
    expect(player.getSpeed()).toBeCloseTo(0.13) // default player speed with sprinting
    ;(bot.entity as any).isSprinting = false
    expect(player.getSpeed()).toBeCloseTo(0.1)
  })

  it('uses vanilla attribute defaults when mineflayer has no server-synced attribute', () => {
    const bot = makeBot({ entity: { attributes: undefined } })
    const player = new MineflayerPlayer(bot)
    expect(player.getAttributeValue('minecraft:movement_speed')).toBeCloseTo(0.1)
    expect(player.getAttributeValue('minecraft:jump_strength')).toBeCloseTo(0.42)
    expect(player.getAttributeValue('minecraft:gravity')).toBeCloseTo(0.08)
    expect(player.getAttributeValue('minecraft:safe_fall_distance')).toBeCloseTo(3.0)
    expect(player.getAttributeValue('minecraft:water_movement_efficiency')).toBeCloseTo(0)
    expect(player.getAttributeValue('minecraft:mining_efficiency')).toBeCloseTo(0)
    expect(player.getSpeed()).toBeCloseTo(0.1)
    ;(bot.entity as any).isSprinting = true
    expect(player.getSpeed()).toBeCloseTo(0.13)
  })

  it('applies server-synced modifiers and local effects on top of attribute defaults', () => {
    const bot = makeBot({
      entity: {
        attributes: {
          'generic.jump_strength': { value: 0.42, modifiers: [{ uuid: 'test', operation: 0, amount: 0.08 }] },
          'generic.safe_fall_distance': { value: 3.0, modifiers: [] },
          'generic.movement_speed': {
            value: 0.1,
            modifiers: [{ uuid: 'minecraft:effect.speed', operation: 2, amount: 0.2 }]
          }
        },
        effects: {
          0: { amplifier: 0 }, // Speed I: local 0.2f replaces the server copy, no double count
          7: { amplifier: 1 } // Jump Boost II: +2 safe_fall_distance
        }
      }
    })
    const player = new MineflayerPlayer(bot)
    expect(player.getAttributeValue('minecraft:jump_strength')).toBeCloseTo(0.5)
    expect(player.getAttributeValue('minecraft:safe_fall_distance')).toBeCloseTo(5)
    expect(player.getAttributeValue('minecraft:movement_speed')).toBeCloseTo(0.12)
    expect(player.getSpeed()).toBeCloseTo(0.12)

    // Server-synced effect modifier is kept if the local effect state is absent.
    ;(bot.entity as any).effects = {}
    ;(bot.entity as any).attributes['generic.movement_speed'].modifiers = [
      { uuid: 'minecraft:effect.speed', operation: 2, amount: 0.2 }
    ]
    expect(player.getAttributeValue('minecraft:movement_speed')).toBeCloseTo(0.12)

    ;(bot.entity as any).effects = { 0: { amplifier: 0 }, 1: { amplifier: 0 } } // Speed I + Slowness I
    expect(player.getAttributeValue('minecraft:movement_speed')).toBeCloseTo(0.1 * 1.2 * 0.85)
  })

  it('deduplicates the server 1.21.4 sprinting modifier id (minecraft:sprinting)', () => {
    const bot = makeBot({
      entity: {
        attributes: {
          'generic.movement_speed': {
            value: 0.1,
            modifiers: [{ uuid: 'minecraft:sprinting', operation: 2, amount: 0.3 }]
          }
        }
      }
    })
    const player = new MineflayerPlayer(bot)
    // non-sprinting: the local sprinting flag owns the modifier, so the server copy is removed
    expect(player.getSpeed()).toBeCloseTo(0.1)
    ;(bot.entity as any).isSprinting = true
    expect(player.getSpeed()).toBeCloseTo(0.13) // not 0.1 * 1.3 * 1.3 = 0.169
    expect(player.getAttributeValue('minecraft:movement_speed')).toBeCloseTo(0.13)
    ;(bot.entity as any).attributes['generic.movement_speed'].modifiers = [
      { uuid: 'sprinting', operation: 2, amount: 0.3 }
    ]
    expect(player.getSpeed()).toBeCloseTo(0.13)
    ;(bot.entity as any).isSprinting = false
    expect(player.getSpeed()).toBeCloseTo(0.1)
  })

  it('detects climbable blocks and a non-colliding bounding box', () => {
    const bot = makeBot()
    const player = new MineflayerPlayer(bot)
    expect(player.onClimbable()).toBe(true)
    expect(player.isInWall()).toBe(false)
    const box = player.getBoundingBox()
    expect(box.minX).toBeCloseTo(5.2)
    expect(box.maxY).toBeCloseTo(65.8)
  })
})

describe('worldBridge', () => {
  it('captures a chunk snapshot with the ((y-minY)*256)+(z*16)+x layout, including negative chunks', () => {
    const bot = makeBot({ column: makeColumn({ x: 5, y: 64, z: 5, stateId: STONE_ID }) })
    const snapshot = captureChunk(bot, 0, 0)!
    expect(snapshot.chunkX).toBe(0)
    expect(snapshot.minY).toBe(-64)
    expect(snapshot.height).toBe(384)
    const index = ((64 - -64) * 256) + (5 * 16) + 5
    expect(snapshot.states[index]).toBe(STONE_ID)
    expect(snapshot.states.length).toBe(256 * 384)

    const negBot = makeBot({ column: makeColumn({ x: 5, y: 0, z: 0, stateId: STONE_ID }) })
    ;(negBot.world as any).getColumn = (cx: number, cz: number) => (cx === -1 && cz === -1 ? makeColumn({ x: 5, y: 0, z: 0, stateId: STONE_ID }) : null)
    const neg = captureChunk(negBot, -1, -1)!
    expect(neg.chunkX).toBe(-1)
    expect(neg.states[((0 - -64) * 256) + (0 * 16) + 5]).toBe(STONE_ID)
    expect(captureChunk(negBot, 5, 5)).toBeNull()
  })

  it('captures and reads nonzero/negative chunks from a real prismarine ChunkColumn fast path', () => {
    const require = createRequire(import.meta.url)
    const Chunk = require('prismarine-chunk')('1.21.4')
    const positive = new Chunk({ minY: -64, worldHeight: 384 })
    positive.setBlockStateId({ x: 5, y: 70, z: 5 }, STONE_ID)
    const negative = new Chunk({ minY: -64, worldHeight: 384 })
    negative.setBlockStateId({ x: 5, y: 64, z: 0 }, STONE_ID)
    const bot = makeBot()
    ;(bot.world as any).getColumn = (cx: number, cz: number) => {
      if (cx === 1 && cz === 2) return positive
      if (cx === -1 && cz === -1) return negative
      return null
    }

    const posSnap = captureChunk(bot, 1, 2)!
    expect(posSnap.states[((70 - -64) * 256) + (5 * 16) + 5]).toBe(STONE_ID)
    expect(posSnap.states[((69 - -64) * 256) + (5 * 16) + 5]).toBe(0)

    const negSnap = captureChunk(bot, -1, -1)!
    expect(negSnap.states[((64 - -64) * 256) + (0 * 16) + 5]).toBe(STONE_ID)

    const source = new MineflayerLoadedChunkSource(bot)
    expect(source.getState(21, 70, 37)!.stateId).toBe(STONE_ID)
    expect(source.getState(21, 69, 37)!.isAir()).toBe(true)
    expect(source.getState(-11, 64, -16)!.stateId).toBe(STONE_ID)
    expect(source.getState(-12, 64, -16)!.isAir()).toBe(true)

    // Non-empty single-value section (all 4096 blocks the same state): fills the snapshot section.
    const full = new Chunk({ minY: -64, worldHeight: 384 })
    for (let ly = 0; ly < 16; ly++) {
      for (let z = 0; z < 16; z++) {
        for (let x = 0; x < 16; x++) {
          full.setBlockStateId({ x, y: -48 + ly, z }, STONE_ID)
        }
      }
    }
    ;(bot.world as any).getColumn = (cx: number, cz: number) => {
      if (cx === 2 && cz === -2) return full
      return null
    }
    const fullSnap = captureChunk(bot, 2, -2)!
    expect(fullSnap.states[(( -48 - -64) * 256) + (3 * 16) + 5]).toBe(STONE_ID)
    expect(fullSnap.states[(( -49 - -64) * 256) + (3 * 16) + 5]).toBe(0)
    expect(source.getState(37, -48, -29)!.stateId).toBe(STONE_ID)
    expect(source.getState(37, -49, -29)!.isAir()).toBe(true)
  })

  it('invalidates the capture cache on each blockUpdate so a synchronous burst sees fresh state', () => {
    const cells = new Map<string, number>()
    const column = {
      minY: -64,
      worldHeight: 384,
      getBlockStateId (pos: Vec3): number {
        if (pos.x < 0 || pos.x > 15 || pos.z < 0 || pos.z > 15) {
          throw new Error(`expected chunk-local x/z, got ${pos.x},${pos.z}`)
        }
        return cells.get(`${pos.x},${pos.y},${pos.z}`) ?? 0
      }
    }
    const handlers = new Map<string, (...args: any[]) => void>()
    const client = new EventEmitter() as EventEmitter & { write: () => void }
    client.write = () => {}
    const bot = makeBot({ column })
    ;(bot as any)._client = client
    ;(bot as any).options = { host: 'example.org', port: 25565 }
    ;(bot as any).on = (event: string, fn: (...args: any[]) => void) => handlers.set(event, fn)
    ;(bot as any).removeListener = (event: string) => handlers.delete(event)

    const seen: number[] = []
    const off = wireBotEvents(bot, {
      onBlockChange: () => {
        const snapshot = captureChunk(bot, 0, 0)!
        seen.push(snapshot.states[((64 - -64) * 256) + (1 * 16) + 1]!)
      },
      onChunkEvent: () => {},
      onWorldEvent: () => {},
      onPlayerDeath: () => {},
      onReceivePacket: () => {},
      onSendPacket: () => {}
    }, { dataDir: '/data' })

    // Two block updates arriving in the same synchronous turn (e.g. one multi_block_change
    // packet) must each repack a snapshot that includes the latest world state.
    cells.set('1,64,1', STONE_ID)
    handlers.get('blockUpdate')!(
      { position: new Vec3(1, 64, 1), stateId: 0 },
      { position: new Vec3(1, 64, 1), stateId: STONE_ID }
    )
    const ladderId = BlockState.fromName('ladder').stateId
    cells.set('1,64,1', ladderId)
    cells.set('2,64,1', STONE_ID)
    handlers.get('blockUpdate')!(
      { position: new Vec3(1, 64, 1), stateId: STONE_ID },
      { position: new Vec3(1, 64, 1), stateId: ladderId }
    )
    expect(seen).toEqual([STONE_ID, ladderId])
    const finalSnapshot = captureChunk(bot, 0, 0)!
    expect(finalSnapshot.states[((64 - -64) * 256) + (1 * 16) + 2]).toBe(STONE_ID)
    off()
  })

  it('provides LoadedChunkSource over mineflayer columns', () => {
    const bot = makeBot({ column: makeColumn({ x: 5, y: 64, z: 5, stateId: STONE_ID }) })
    const source = new MineflayerLoadedChunkSource(bot)
    expect(source.hasChunk(0, 0)).toBe(true)
    expect(source.hasChunk(1, 0)).toBe(false)
    expect(source.getState(5, 64, 5)!.stateId).toBe(STONE_ID)
    expect(source.getState(6, 64, 5)!.isAir()).toBe(true)
    expect(source.getState(5, 64, 21)).toBeNull()
    expect(source.getState(5, -65, 5)).toBeNull()
  })

  it('converts chunk corners and block updates to Baritone events', () => {
    expect(chunkCoordsFromCorner({ x: -16, z: 32 })).toEqual({ chunkX: -1, chunkZ: 2 })
    const event = toChunkEvent({ x: 16, z: -16 }, EventState.POST, ChunkEventType.POPULATE_FULL)
    expect(event.getX()).toBe(1)
    expect(event.getZ()).toBe(-1)
    expect(event.getState()).toBe(EventState.POST)
    const change = toBlockChangeEvent(
      { position: new Vec3(5, 64, 5), stateId: 0 },
      { position: new Vec3(5, 64, 5), stateId: STONE_ID }
    )!
    expect(change.getChunkPos()).toEqual({ x: 0, z: 0 })
    expect(change.getBlocks()[0]!.first().x).toBe(5)
    expect(change.getBlocks()[0]!.second().getBlock().name).toBe('stone')
  })
})
