import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import { MineflayerPlayer } from '../../../src/mineflayer/player'
import { MineflayerPlayerContext } from '../../../src/mineflayer/MineflayerPlayerContext'
import { captureChunk } from '../../../src/mineflayer/worldBridge'
import type { IBaritone } from '../../../src/api/IBaritone'
import type { IWorldData } from '../../../src/api/cache/IWorldData'
import { ElytraBehavior } from '../../../src/process/elytra/ElytraBehavior'

function makeBot (): Bot {
  const slots = new Array(46).fill(null)
  slots[36] = {
    type: 1163,
    name: 'firework_rocket',
    count: 3,
    componentMap: new Map([
      ['fireworks', { type: 'fireworks', data: { flightDuration: 2, explosions: [] } }]
    ])
  }
  slots[6] = { type: 802, name: 'elytra', count: 1, maxDurability: 432, durabilityUsed: 10 }
  return {
    entity: {
      id: 77,
      position: new Vec3(0, 64, 0),
      velocity: new Vec3(0, 0, 0),
      yaw: 0,
      pitch: 0,
      isCollidedVertically: true,
      isCollidedHorizontally: false,
      width: 0.6,
      height: 1.8
    },
    game: { minY: 0, height: 256, dimension: 'the_nether' },
    world: { getColumn: () => null },
    registry: {
      effectsByName: {},
      entitiesByName: {
        firework_rocket: {
          metadataKeys: [
            'shared_flags', 'air_supply', 'custom_name', 'custom_name_visible', 'silent',
            'no_gravity', 'pose', 'ticks_frozen', 'fireworks_item', 'attached_to_target', 'shot_at_angle'
          ]
        }
      }
    },
    entities: {
      77: { id: 77, username: 'bot', position: new Vec3(0, 64, 0) },
      5: {
        id: 5,
        name: 'firework_rocket',
        position: new Vec3(0, 65, 0),
        metadata: { 9: 78, 8: {} }
      },
      6: {
        id: 6,
        name: 'firework_rocket',
        position: new Vec3(0, 65, 0),
        metadata: { 9: 123, 8: {} }
      }
    },
    options: { host: '2b2t.org', port: 25565 },
    inventory: { slots },
    quickBarSlot: 0
  } as unknown as Bot
}

describe('Elytra adapter hooks', () => {
  it('exposes firework components, entity id and vertical collision from MineflayerPlayer', () => {
    const bot = makeBot()
    const player = new MineflayerPlayer(bot)
    const stack = player.getInventory().items[0]!
    expect(stack.name).toBe('firework_rocket')
    expect(stack.getComponent?.('fireworks')).toEqual({ flightDuration: 2, explosions: [] })
    expect(stack.getComponent?.('missing')).toBeUndefined()
    expect(ElytraBehavior.isFireworks(stack)).toBe(true)
    expect(ElytraBehavior.getFireworkBoost(stack)).toBe(2)
    expect(player.getId()).toBe(77)
    expect(player.verticalCollision).toBe(true)
    expect(player.horizontalCollision).toBe(false)
    expect(player.getItemBySlot('chest').name).toBe('elytra')
    expect(player.getItemBySlot('chest').getMaxDamage?.()).toBe(432)
  })

  it('maps firework attachment metadata and server address in MineflayerPlayerContext', () => {
    const bot = makeBot()
    const baritone = {
      settings: () => ({ pathThroughCachedOnly: { value: false } }),
      getLookBehavior: () => ({ getEffectiveRotation: () => null }),
      getWorldProvider: () => ({ getCurrentWorld: () => ({} as IWorldData) })
    } as unknown as IBaritone
    const ctx = new MineflayerPlayerContext(baritone, bot)
    expect(ctx.currentServerIp()).toBe('2b2t.org:25565')
    const entities = [...ctx.entities()]
    const rocket = entities.find(e => e.getId?.() === 5)!
    expect(rocket.getName()).toBe('firework_rocket')
    expect(rocket.getAttachedToTargetId?.()).toBe(77)
    expect(rocket.getTickCount?.()).toBeNull()
    const other = entities.find(e => e.getId?.() === 6)!
    expect(other.getAttachedToTargetId?.()).toBe(122)
    const playerEntity = entities.find(e => e.getId?.() === 77)!
    expect(playerEntity.getName()).toBe('bot')
  })

  it('reuses one same-turn chunk capture and refreshes after the turn', async () => {
    let getBlockStateIdCalls = 0
    const column = {
      minY: 0,
      worldHeight: 16,
      getBlockStateId: () => {
        getBlockStateIdCalls++
        return 0
      }
    }
    const bot = {
      game: { minY: 0, height: 16 },
      world: { getColumn: (cx: number, cz: number) => (cx === 0 && cz === 0 ? column : null) }
    } as unknown as Bot
    const first = captureChunk(bot, 0, 0)!
    const second = captureChunk(bot, 0, 0)!
    expect(second).toBe(first)
    expect(getBlockStateIdCalls).toBe(16 * 256)
    await Promise.resolve()
    const fresh = captureChunk(bot, 0, 0)!
    expect(fresh).not.toBe(first)
    expect(getBlockStateIdCalls).toBe(2 * 16 * 256)
    expect(captureChunk(bot, 1, 0)).toBeNull()
  })
})
