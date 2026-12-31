// Adapter: mineflayer bot events -> Baritone GameEventHandler, plus world descriptor helper.

import type { Bot } from 'mineflayer'
import { EventState } from '../api/event/events/type/EventState'
import { ChunkEvent, ChunkEventType } from '../api/event/events/ChunkEvent'
import { WorldEvent } from '../api/event/events/WorldEvent'
import { PacketEvent } from '../api/event/events/PacketEvent'
import { captureChunk, chunkCoordsFromCorner, invalidateChunkCaptureCache, toBlockChangeEvent } from './worldBridge'
import { ChatEvent } from '../api/event/events/ChatEvent'
import type { InitWorldOptions } from '../cache/WorldProvider'
import type { GameEventHandler } from '../event/GameEventHandler'
import type { ChunkSnapshot } from '../utils/WorldView'

/** Vanilla 1.21.4 dimension_type logical_height values (dir suffix: overworld_384, the_nether_128, the_end_256). */
const LOGICAL_HEIGHTS: Record<string, number> = {
  overworld: 384,
  the_nether: 128,
  the_end: 256
}

interface ServerEndpointOptions {
  host?: unknown
  port?: unknown
}

function endpointKey (options: ServerEndpointOptions | null | undefined): string | null {
  if (options === null || options === undefined || typeof options !== 'object') {
    return null
  }
  const host = typeof options.host === 'string' && options.host.length > 0 ? options.host : null
  const port = typeof options.port === 'number' && Number.isFinite(options.port)
    ? options.port
    : typeof options.port === 'string' && options.port.length > 0
      ? options.port
      : null
  if (host === null && port === null) {
    return null
  }
  return `${host ?? 'localhost'}:${port ?? 25565}`
}

/**
 * Resolves the per-server data directory key: explicit hook serverKey (from plugin loadPlugin
 * botOptions), then bot.options, then client options/socket remote address+port, then the
 * createBot defaults localhost:25565. Real mineflayer bots do not expose bot.options, so the
 * plugin forwards botOptions and this falls back to the connected TCP socket.
 */
export function resolveServerKey (bot: Bot, serverKeyOverride?: string): string {
  if (typeof serverKeyOverride === 'string' && serverKeyOverride.length > 0) {
    return serverKeyOverride
  }
  const rawBot = bot as unknown as {
    options?: ServerEndpointOptions
    _client?: {
      options?: ServerEndpointOptions
      socket?: { remoteAddress?: unknown; remotePort?: unknown }
    }
  }
  const fromBotOptions = endpointKey(rawBot.options)
  if (fromBotOptions !== null) {
    return fromBotOptions
  }
  const fromClientOptions = endpointKey(rawBot._client?.options)
  if (fromClientOptions !== null) {
    return fromClientOptions
  }
  const socket = rawBot._client?.socket
  const fromSocket = socket === undefined
    ? null
    : endpointKey({ host: socket.remoteAddress, port: socket.remotePort })
  if (fromSocket !== null) {
    return fromSocket
  }
  return 'localhost:25565'
}

export function worldDescriptorFor (bot: Bot, dataDir: string, serverKeyOverride?: string): InitWorldOptions {
  const serverKey = resolveServerKey(bot, serverKeyOverride)
  const game = bot.game as unknown as { dimension?: string; minY?: number; height?: number }
  const rawDimension = game.dimension ?? 'overworld'
  const cleanDimension = rawDimension.replace(/^minecraft:/, '')
  const height = game.height ?? 384
  const minY = game.minY ?? -64
  return {
    serverKey,
    dimensionName: `minecraft:${cleanDimension}`,
    dimensionHeight: LOGICAL_HEIGHTS[cleanDimension] ?? height,
    minY,
    dataDir
  }
}

export interface BotEventSource {
  on(event: string, listener: (...args: any[]) => void): void
  removeListener(event: string, listener: (...args: any[]) => void): void
}

export interface BotEventHooks {
  dataDir: string
  /** Optional server key forwarded from plugin loadPlugin botOptions (host:port). */
  serverKey?: string
  /** Called once per distinct world (server + dimension), after WorldEvent POST is dispatched. */
  onWorldChanged?: (descriptor: InitWorldOptions) => void
  /**
   * Called before the chunkColumnLoad ChunkEvent is dispatched, with the snapshot captured once
   * for the event (null when the column is already gone from the world).
   */
  onChunkColumnLoad?: (snapshot: ChunkSnapshot | null, chunkX: number, chunkZ: number) => void
  /** Called after the chunkColumnUnload ChunkEvent is dispatched. */
  onChunkColumnUnload?: (chunkX: number, chunkZ: number) => void
  /** Called after the blockUpdate BlockChangeEvent is dispatched. */
  onBlockUpdate?: (position: { x: number; y: number; z: number }, stateId: number) => void
}

export type BaritoneEventTarget = Pick<
  GameEventHandler,
  'onBlockChange' | 'onChunkEvent' | 'onWorldEvent' | 'onPlayerDeath' | 'onReceivePacket' | 'onSendPacket'
>

interface PacketClientLike {
  on?(event: string, listener: (...args: any[]) => void): void
  removeListener?(event: string, listener: (...args: any[]) => void): void
  write?(name: string, params?: unknown): unknown
}

function packetEventPayload (data: unknown, packetName?: string): unknown {
  if (data !== null && typeof data === 'object' && !Array.isArray(data)) {
    return {
      ...(data as Record<string, unknown>),
      ...(packetName === undefined ? {} : { name: packetName })
    }
  }
  return packetName === undefined ? data : { name: packetName, data }
}

interface BotWorldLike {
  getColumn?(chunkX: number, chunkZ: number): unknown
  getColumns?(): Array<{ chunkX: string | number; chunkZ: string | number }>
  columns?: Record<string, unknown>
}

function botWorld (bot: Bot): BotWorldLike | null {
  const world = (bot as unknown as { world?: BotWorldLike | null }).world
  return world === undefined || world === null ? null : world
}

function loadedChunkCoords (bot: Bot): Array<{ chunkX: number; chunkZ: number }> {
  const world = botWorld(bot)
  if (world === null) {
    return []
  }
  if (typeof world.getColumns === 'function') {
    return world.getColumns()
      .map(entry => ({ chunkX: Number(entry.chunkX), chunkZ: Number(entry.chunkZ) }))
      .filter(entry => Number.isFinite(entry.chunkX) && Number.isFinite(entry.chunkZ))
  }
  if (world.columns !== undefined && world.columns !== null) {
    return Object.keys(world.columns).map(key => {
      const [x, z] = key.split(',')
      return { chunkX: Number(x), chunkZ: Number(z) }
    }).filter(entry => Number.isFinite(entry.chunkX) && Number.isFinite(entry.chunkZ))
  }
  return []
}

function snapshotKey (chunkX: number, chunkZ: number): string {
  return `${chunkX},${chunkZ}`
}

export type ChatControlEventTarget = Pick<GameEventHandler, 'onSendChatMessage'>

/**
 * Optional chat command wiring (plugin option chatControl): intercepts bot.chat before the
 * message is sent, dispatches ChatEvent, and skips the send when the event is cancelled
 * (ExampleBaritoneControl cancels messages that were handled as Baritone commands). This is the
 * headless equivalent of upstream's MixinClientPlayNetHandler chat-send hook.
 */
export function wireChatControl (bot: Bot, events: ChatControlEventTarget): () => void {
  const target = bot as unknown as { chat?: (message: string) => unknown }
  const original = typeof target.chat === 'function' ? target.chat : null
  if (original === null) {
    return () => {}
  }
  const wrapped = (message: string): unknown => {
    const event = new ChatEvent(String(message))
    events.onSendChatMessage(event)
    if (event.isCancelled()) {
      return undefined
    }
    return original.call(bot, message)
  }
  target.chat = wrapped
  return () => {
    if (target.chat === wrapped) {
      target.chat = original
    }
  }
}

/**
 * Wire mineflayer events to the Baritone event bus. Returns an unsubscribe function.
 * World events fire only when the server+dimension descriptor changes (deduplicated).
 *
 * If the bot is already spawned/world-loaded when the plugin is installed (the `game` event has
 * already fired), the world is initialized immediately and all currently loaded chunk columns are
 * seeded into the world cache/path worker.
 */
export function wireBotEvents (bot: Bot, events: BaritoneEventTarget, hooks: BotEventHooks): () => void {
  const source = bot as unknown as BotEventSource
  let currentWorldKey = ''
  // Last captured state of each loaded chunk column, so chunkColumnUnload can still be packed
  // after prismarine-world has already deleted the column (its unload event fires post-delete).
  const chunkSnapshots = new Map<string, ChunkSnapshot>()

  const safeCaptureChunk = (chunkX: number, chunkZ: number): ChunkSnapshot | null => {
    const world = botWorld(bot)
    if (world === null || typeof world.getColumn !== 'function') {
      return null
    }
    return captureChunk(bot, chunkX, chunkZ)
  }

  const handleChunkLoad = (chunkX: number, chunkZ: number): void => {
    const snapshot = safeCaptureChunk(chunkX, chunkZ)
    if (snapshot !== null) {
      chunkSnapshots.set(snapshotKey(chunkX, chunkZ), snapshot)
    }
    // 1. Post the loaded column to the path worker (hook).
    hooks.onChunkColumnLoad?.(snapshot, chunkX, chunkZ)
    // 2. Pack the same pre-captured snapshot into the cached world; the CachedWorld chunk
    //    listener then mirrors the packed chunk into the path worker.
    events.onChunkEvent(new ChunkEvent(EventState.POST, ChunkEventType.POPULATE_FULL, chunkX, chunkZ), snapshot)
  }

  const handleChunkUnload = (chunkX: number, chunkZ: number): void => {
    const key = snapshotKey(chunkX, chunkZ)
    const snapshot = chunkSnapshots.get(key) ?? null
    chunkSnapshots.delete(key)
    // Pack the last tracked state (column already deleted by prismarine-world at this point).
    events.onChunkEvent(new ChunkEvent(EventState.PRE, ChunkEventType.UNLOAD, chunkX, chunkZ), snapshot)
    hooks.onChunkColumnUnload?.(chunkX, chunkZ)
  }

  const seedLoadedChunks = (): void => {
    for (const { chunkX, chunkZ } of loadedChunkCoords(bot)) {
      handleChunkLoad(chunkX, chunkZ)
    }
  }

  const onBlockUpdate = (oldBlock: unknown, newBlock: unknown): void => {
    // Block updates can arrive in bursts within one synchronous turn; invalidate the capture
    // cache first so GameEventHandler's repack snapshot sees every update in the burst.
    invalidateChunkCaptureCache(bot)
    const event = toBlockChangeEvent(oldBlock as never, newBlock as never)
    if (event === null) {
      return
    }
    const block = newBlock as { position: { x: number; y: number; z: number }; stateId: number }
    const pos = {
      x: Math.floor(block.position.x),
      y: Math.floor(block.position.y),
      z: Math.floor(block.position.z)
    }
    // Update the tracked chunk snapshot so a later unload packs the latest state.
    const tracked = chunkSnapshots.get(snapshotKey(pos.x >> 4, pos.z >> 4))
    if (tracked !== undefined) {
      const ly = pos.y - tracked.minY
      if (ly >= 0 && ly < tracked.height) {
        tracked.states[(ly * 256) + ((pos.z & 15) * 16) + (pos.x & 15)] = block.stateId & 0xffff
      }
    }
    events.onBlockChange(event)
    hooks.onBlockUpdate?.(pos, block.stateId)
  }
  const onChunkLoad = (corner: { x: number; z: number }): void => {
    const { chunkX, chunkZ } = chunkCoordsFromCorner(corner)
    handleChunkLoad(chunkX, chunkZ)
  }
  const onChunkUnload = (corner: { x: number; z: number }): void => {
    const { chunkX, chunkZ } = chunkCoordsFromCorner(corner)
    handleChunkUnload(chunkX, chunkZ)
  }
  const onDeath = (): void => {
    events.onPlayerDeath()
  }

  const initWorldFromGame = (): void => {
    if ((bot.game as unknown as { dimension?: string }).dimension === undefined) {
      return
    }
    const descriptor = worldDescriptorFor(bot, hooks.dataDir, hooks.serverKey)
    const key = `${descriptor.serverKey}|${descriptor.dimensionName}|${descriptor.dimensionHeight}|${descriptor.minY}`
    if (key === currentWorldKey) {
      return
    }
    currentWorldKey = key
    chunkSnapshots.clear()
    events.onWorldEvent(new WorldEvent(descriptor, EventState.POST))
    hooks.onWorldChanged?.(descriptor)
    seedLoadedChunks()
  }
  const onGame = (): void => {
    initWorldFromGame()
  }

  source.on('blockUpdate', onBlockUpdate)
  source.on('chunkColumnLoad', onChunkLoad)
  source.on('chunkColumnUnload', onChunkUnload)
  source.on('death', onDeath)
  source.on('game', onGame)

  // Packet events for ElytraBehavior (position packet setback delay) and other packet listeners.
  // minecraft-protocol emits inbound 'packet' with (data, metadata) before the named packet
  // handlers; PRE is dispatched synchronously and POST in a microtask after those handlers run.
  // Outbound packets have no protocol event, so wrap _client.write (writeBundle delegates to it).
  const client = (bot as unknown as { _client?: PacketClientLike })._client
  let unwired = false
  const onPacket = (data: unknown, meta: unknown): void => {
    const name = meta !== null && typeof meta === 'object' && typeof (meta as { name?: unknown }).name === 'string'
      ? (meta as { name: string }).name
      : undefined
    const packet = packetEventPayload(data, name)
    events.onReceivePacket?.(new PacketEvent(client, EventState.PRE, packet))
    queueMicrotask(() => {
      if (!unwired) {
        events.onReceivePacket?.(new PacketEvent(client, EventState.POST, packet))
      }
    })
  }
  if (client !== undefined && typeof client.on === 'function') {
    client.on('packet', onPacket)
  }
  let originalWrite: ((name: string, params?: unknown) => unknown) | null = null
  let boundOriginalWrite: ((name: string, params?: unknown) => unknown) | null = null
  if (client !== undefined && typeof client.write === 'function') {
    const writable = client as PacketClientLike & { write: (name: string, params?: unknown) => unknown }
    const rawWrite = writable.write
    originalWrite = rawWrite
    boundOriginalWrite = rawWrite.bind(client)
    writable.write = function (name: string, params?: unknown): unknown {
      const packet = packetEventPayload(params, name)
      events.onSendPacket?.(new PacketEvent(client, EventState.PRE, packet))
      try {
        return boundOriginalWrite!(name, params)
      } finally {
        events.onSendPacket?.(new PacketEvent(client, EventState.POST, packet))
      }
    }
  }

  // Already-spawned bot: the mineflayer `game` event fired before this plugin was loaded.
  const game = bot.game as unknown as { dimension?: string } | undefined
  if (game?.dimension !== undefined && botWorld(bot) !== null) {
    initWorldFromGame()
  }

  return () => {
    unwired = true
    source.removeListener('blockUpdate', onBlockUpdate)
    source.removeListener('chunkColumnLoad', onChunkLoad)
    source.removeListener('chunkColumnUnload', onChunkUnload)
    source.removeListener('death', onDeath)
    source.removeListener('game', onGame)
    if (client !== undefined && typeof client.removeListener === 'function') {
      client.removeListener('packet', onPacket)
    }
    if (client !== undefined && originalWrite !== null) {
      ;(client as PacketClientLike & { write: (name: string, params?: unknown) => unknown }).write = originalWrite
    }
    chunkSnapshots.clear()
  }
}
