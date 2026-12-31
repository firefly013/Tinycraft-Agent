import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import { wireBotEvents, wireChatControl, worldDescriptorFor } from '../../src/mineflayer/events'
import type { ChatEvent } from '../../src/api/event/events/ChatEvent'
import { EventState } from '../../src/api/event/events/type/EventState'
import { ChunkEventType } from '../../src/api/event/events/ChunkEvent'
import { BlockState } from '../../src/utils/BlockState'
import type { BlockChangeEvent } from '../../src/api/event/events/BlockChangeEvent'
import type { ChunkEvent } from '../../src/api/event/events/ChunkEvent'
import type { WorldEvent } from '../../src/api/event/events/WorldEvent'
import type { PacketEvent } from '../../src/api/event/events/PacketEvent'

const STONE = BlockState.fromName('stone')

function setup (game: Record<string, any> = { dimension: 'overworld', minY: -64, height: 384 }) {
  const handlers = new Map<string, (...args: any[]) => void>()
  const client = new EventEmitter() as EventEmitter & { write: (name: string, params?: unknown) => void }
  client.write = () => {}
  const bot = {
    options: { host: 'example.org', port: 25565 },
    game,
    _client: client,
    on: (event: string, fn: (...args: any[]) => void) => handlers.set(event, fn),
    removeListener: (event: string) => handlers.delete(event)
  } as unknown as Bot
  const calls = {
    blocks: [] as BlockChangeEvent[],
    chunks: [] as ChunkEvent[],
    worlds: [] as WorldEvent[],
    deaths: 0,
    changed: 0,
    received: [] as PacketEvent[],
    sent: [] as PacketEvent[]
  }
  const events = {
    onBlockChange: (e: BlockChangeEvent) => calls.blocks.push(e),
    onChunkEvent: (e: ChunkEvent) => calls.chunks.push(e),
    onWorldEvent: (e: WorldEvent) => calls.worlds.push(e),
    onPlayerDeath: () => { calls.deaths++ },
    onReceivePacket: (e: PacketEvent) => calls.received.push(e),
    onSendPacket: (e: PacketEvent) => calls.sent.push(e)
  }
  const off = wireBotEvents(bot, events, { dataDir: '/data', onWorldChanged: () => { calls.changed++ } })
  return { bot, handlers, calls, off, client }
}

describe('worldDescriptorFor', () => {
  it('builds the per-server/dimension descriptor with logical heights', () => {
    const overworld = setup().bot
    expect(worldDescriptorFor(overworld, '/data')).toEqual({
      serverKey: 'example.org:25565',
      dimensionName: 'minecraft:overworld',
      dimensionHeight: 384,
      minY: -64,
      dataDir: '/data'
    })
    const nether = setup({ dimension: 'the_nether', minY: 0, height: 256 }).bot
    const desc = worldDescriptorFor(nether, '/data')
    expect(desc.dimensionName).toBe('minecraft:the_nether')
    expect(desc.dimensionHeight).toBe(128)
    expect(desc.minY).toBe(0)
  })

  it('falls back to the connected client socket for real mineflayer bots without bot.options', () => {
    const bot = {
      game: { dimension: 'overworld', minY: -64, height: 384 },
      _client: { socket: { remoteAddress: '127.0.0.1', remotePort: 43127 } }
    } as unknown as Bot
    expect(worldDescriptorFor(bot, '/data')).toEqual({
      serverKey: '127.0.0.1:43127',
      dimensionName: 'minecraft:overworld',
      dimensionHeight: 384,
      minY: -64,
      dataDir: '/data'
    })
    // Explicit hook server key (forwarded from plugin botOptions) wins over the socket.
    expect(worldDescriptorFor(bot, '/data', 'play.example:25599').serverKey).toBe('play.example:25599')
    // With no options and no socket, keep the createBot defaults.
    const bare = { game: { dimension: 'overworld', minY: -64, height: 384 } } as unknown as Bot
    expect(worldDescriptorFor(bare, '/data').serverKey).toBe('localhost:25565')
  })
})

describe('wireBotEvents', () => {
  it('forwards block updates, chunk events, deaths and deduplicates world events', () => {
    const { handlers, calls, off, bot } = setup()
    handlers.get('blockUpdate')!(
      { position: new Vec3(5, 64, 5), stateId: 0 },
      { position: new Vec3(5, 64, 5), stateId: STONE.stateId }
    )
    expect(calls.blocks).toHaveLength(1)
    expect(calls.blocks[0]!.getBlocks()[0]!.second().getBlock().name).toBe('stone')

    handlers.get('chunkColumnLoad')!({ x: 16, z: -16 })
    expect(calls.chunks).toHaveLength(1)
    expect(calls.chunks[0]!.getType()).toBe(ChunkEventType.POPULATE_FULL)
    expect(calls.chunks[0]!.getState()).toBe(EventState.POST)
    expect(calls.chunks[0]!.getX()).toBe(1)

    handlers.get('chunkColumnUnload')!({ x: 0, z: 0 })
    expect(calls.chunks[1]!.getType()).toBe(ChunkEventType.UNLOAD)
    expect(calls.chunks[1]!.getState()).toBe(EventState.PRE)

    handlers.get('death')!()
    expect(calls.deaths).toBe(1)

    handlers.get('game')!()
    handlers.get('game')!()
    expect(calls.worlds).toHaveLength(1)
    expect(calls.changed).toBe(1)
    expect(calls.worlds[0]!.getState()).toBe(EventState.POST)
    expect((calls.worlds[0]!.getWorld() as any).dimensionName).toBe('minecraft:overworld')

    ;(bot.game as any).dimension = 'the_nether'
    handlers.get('game')!()
    expect(calls.worlds).toHaveLength(2)
    expect((calls.worlds[1]!.getWorld() as any).dimensionName).toBe('minecraft:the_nether')

    off()
    expect(handlers.size).toBe(0)
  })

  it('dispatches receive/send packet events with protocol packet names', async () => {
    const { client, calls, off } = setup()
    client.emit('packet',
      { teleportId: 1, x: 10, y: 60, z: -3, yaw: 0, pitch: 0 },
      { name: 'position', state: 'play' }
    )
    expect(calls.received).toHaveLength(1)
    expect(calls.received[0]!.getState()).toBe(EventState.PRE)
    expect((calls.received[0]!.getPacket() as any).name).toBe('position')
    expect((calls.received[0]!.getPacket() as any).teleportId).toBe(1)
    await Promise.resolve()
    expect(calls.received).toHaveLength(2)
    expect(calls.received[1]!.getState()).toBe(EventState.POST)

    client.write('position', { teleportId: 2, x: 1, y: 2, z: 3 })
    expect(calls.sent).toHaveLength(2)
    expect(calls.sent[0]!.getState()).toBe(EventState.PRE)
    expect(calls.sent[1]!.getState()).toBe(EventState.POST)
    expect((calls.sent[0]!.getPacket() as any).name).toBe('position')

    off()
    expect(client.listenerCount('packet')).toBe(0)
  })
})

describe('wireChatControl', () => {
  it('dispatches ChatEvent for bot.chat, skips cancelled sends, and restores bot.chat on unwire', () => {
    const sent: string[] = []
    const bot = {
      chat: (message: string) => {
        sent.push(message)
      }
    } as unknown as Bot
    const seen: ChatEvent[] = []
    let cancelNext = true
    const off = wireChatControl(bot, {
      onSendChatMessage: (event) => {
        seen.push(event)
        if (cancelNext) event.cancel()
      }
    })

    bot.chat('#goto 1 2 3')
    expect(seen).toHaveLength(1)
    expect(seen[0]!.getMessage()).toBe('#goto 1 2 3')
    expect(sent).toEqual([])

    cancelNext = false
    bot.chat('hello')
    expect(seen).toHaveLength(2)
    expect(sent).toEqual(['hello'])

    off()
    cancelNext = true
    bot.chat('after')
    expect(seen).toHaveLength(2)
    expect(sent).toEqual(['hello', 'after'])
  })
})
