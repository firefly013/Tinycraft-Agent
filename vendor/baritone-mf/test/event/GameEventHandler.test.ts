import { describe, expect, it, vi } from 'vitest'
import { GameEventHandler, type LevelChunkAccess } from '../../src/event/GameEventHandler'
import type { IBaritone } from '../../src/api/IBaritone'
import type { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import type { IWorldData } from '../../src/api/cache/IWorldData'
import type { ICachedWorld } from '../../src/api/cache/ICachedWorld'
import type { IWaypointCollection } from '../../src/api/cache/IWaypointCollection'
import type { IWorldProvider } from '../../src/api/cache/IWorldProvider'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { Pair } from '../../src/api/utils/Pair'
import { EventState } from '../../src/api/event/events/type/EventState'
import { TickEvent, TickType } from '../../src/api/event/events/TickEvent'
import { PlayerUpdateEvent } from '../../src/api/event/events/PlayerUpdateEvent'
import { ChunkEvent } from '../../src/api/event/events/ChunkEvent'
import { BlockChangeEvent } from '../../src/api/event/events/BlockChangeEvent'
import { WorldEvent } from '../../src/api/event/events/WorldEvent'
import { ChatEvent } from '../../src/api/event/events/ChatEvent'
import { PathEvent } from '../../src/api/event/events/PathEvent'
import { BlockInteractEvent } from '../../src/api/event/events/BlockInteractEvent'
import { RotationMoveEvent } from '../../src/api/event/events/RotationMoveEvent'
import { SprintStateEvent } from '../../src/api/event/events/SprintStateEvent'
import { PacketEvent } from '../../src/api/event/events/PacketEvent'
import { AbstractGameEventListener } from '../../src/api/event/listener/AbstractGameEventListener'
import { Rotation } from '../../src/api/utils/Rotation'
import { BlockState } from '../../src/utils/BlockState'
import { BlockStateInterface } from '../../src/utils/BlockStateInterface'
import { Settings } from '../../src/api/Settings'
import type { ChunkSnapshot } from '../../src/utils/WorldView'

function makeBlockState (name: string): BlockState {
  return BlockState.fromName(name)
}

function makeSnapshot (chunkX: number, chunkZ: number): ChunkSnapshot {
  return { chunkX, chunkZ, minY: -64, height: 384, states: new Uint16Array(256 * 384) }
}

function makeHost (
  options: { chunkLoaded?: boolean; worldLoaded?: boolean; repackOnAnyBlockChange?: boolean } = {}
) {
  const calls: string[] = []
  const chunkSourceArgs: Array<[number, number, null, false]> = []
  const queued: ChunkSnapshot[] = []
  const initWorldArgs: unknown[] = []
  const chunk = makeSnapshot(1, 2)
  const loadedChunk = makeSnapshot(1, 2)

  const world: LevelChunkAccess & Record<string, unknown> = {
    minY: -64,
    height: 384,
    getState: () => BlockState.fromName('air'),
    hasChunk: () => options.chunkLoaded !== false,
    getBlockState: () => BlockState.fromName('air'),
    getMinY: () => -64,
    getMaxY: () => 319,
    getHeight: () => 384,
    isLoaded: () => options.chunkLoaded !== false,
    clip: () => null,
    getChunkSource: () => ({
      getChunk: (x: number, z: number, unused: null, load: false) => {
        chunkSourceArgs.push([x, z, unused, load])
        return options.chunkLoaded === false ? null : loadedChunk
      }
    }),
    getChunk: (x: number, z: number) => {
      calls.push(`getChunk(${x},${z})`)
      return chunk
    }
  }

  const cachedWorld: ICachedWorld = {
    getRegion: () => null,
    queueForPacking: (queuedChunk: ChunkSnapshot) => {
      queued.push(queuedChunk)
    },
    isCached: () => false,
    getLocationsOf: () => [],
    reloadAllFromDisk: () => {},
    save: () => {}
  }
  const worldData: IWorldData = {
    getCachedWorld: () => cachedWorld,
    getWaypoints: () => ({} as IWaypointCollection)
  }
  const provider: IWorldProvider & { closeWorld(): void; initWorld(world: unknown): void } = {
    getCurrentWorld: () => worldData,
    ifWorldLoaded: (callback) => {
      if (options.worldLoaded !== false) {
        callback(worldData)
      }
    },
    closeWorld: () => {
      calls.push('closeWorld')
    },
    initWorld: (worldArg: unknown) => {
      calls.push('initWorld')
      initWorldArgs.push(worldArg)
    }
  }
  const settings = new Settings()
  if (options.repackOnAnyBlockChange !== undefined) {
    settings.repackOnAnyBlockChange.value = options.repackOnAnyBlockChange
  }
  const playerContext = {
    world: () => world,
    worldData: () => worldData
  } as unknown as IPlayerContext
  const baritone = {
    bsi: 'initial' as unknown as BlockStateInterface | null,
    getPlayerContext: () => playerContext,
    getWorldProvider: () => provider,
    settings: () => settings
  } as unknown as IBaritone
  return { baritone, calls, chunkSourceArgs, queued, initWorldArgs, chunk, world, settings, provider }
}

function collectAllEvents (handler: GameEventHandler): void {
  handler.onTick(new TickEvent(EventState.PRE, TickType.IN, 0))
  handler.onPostTick(new TickEvent(EventState.POST, TickType.OUT, 0))
  handler.onPlayerUpdate(new PlayerUpdateEvent(EventState.POST))
  handler.onSendChatMessage(new ChatEvent('hello'))
  handler.onChunkEvent(new ChunkEvent(EventState.PRE, ChunkEvent.Type.LOAD, 0, 0))
  handler.onBlockChange(new BlockChangeEvent({ x: 0, z: 0 }, []))
  handler.onWorldEvent(new WorldEvent(null, EventState.PRE))
  handler.onSendPacket(new PacketEvent({}, EventState.PRE, {}))
  handler.onReceivePacket(new PacketEvent({}, EventState.POST, {}))
  handler.onPlayerRotationMove(new RotationMoveEvent(RotationMoveEvent.Type.MOTION_UPDATE, 0, 0))
  handler.onPlayerSprintState(new SprintStateEvent())
  handler.onBlockInteract(new BlockInteractEvent(new BlockPos(0, 0, 0), BlockInteractEvent.Type.USE))
  handler.onPlayerDeath()
  handler.onPathEvent(PathEvent.AT_GOAL)
}

describe('GameEventHandler', () => {
  it('invokes listeners in registration order', () => {
    const { baritone } = makeHost()
    const handler = new GameEventHandler(baritone)
    const order: string[] = []
    handler.registerEventListener({ onPathEvent: () => order.push('first') })
    handler.registerEventListener({ onPathEvent: () => order.push('second') })
    handler.registerEventListener({ onPathEvent: () => order.push('third') })

    handler.onPathEvent(PathEvent.CALC_STARTED)

    expect(order).toEqual(['first', 'second', 'third'])
  })

  it('dispatches tick IN and OUT to all listeners', () => {
    const { baritone } = makeHost()
    const handler = new GameEventHandler(baritone)
    const seen: Array<{ listener: string; state: EventState; type: TickType; count: number }> = []
    handler.registerEventListener({
      onTick: (event) =>
        seen.push({ listener: 'a', state: event.getState(), type: event.getType(), count: event.getCount() })
    })
    handler.registerEventListener({
      onTick: (event) =>
        seen.push({ listener: 'b', state: event.getState(), type: event.getType(), count: event.getCount() })
    })

    const next = TickEvent.createNextProvider()
    handler.onTick(next(EventState.PRE, TickType.IN))
    handler.onTick(next(EventState.POST, TickType.OUT))

    expect(seen).toEqual([
      { listener: 'a', state: EventState.PRE, type: TickType.IN, count: 0 },
      { listener: 'b', state: EventState.PRE, type: TickType.IN, count: 0 },
      { listener: 'a', state: EventState.POST, type: TickType.OUT, count: 0 },
      { listener: 'b', state: EventState.POST, type: TickType.OUT, count: 0 }
    ])
  })

  it('refreshes baritone.bsi on TickEvent IN and clears it on OUT', () => {
    const { baritone, settings } = makeHost()
    const handler = new GameEventHandler(baritone)

    handler.onTick(new TickEvent(EventState.PRE, TickType.IN, 0))
    expect(baritone.bsi).toBeInstanceOf(BlockStateInterface)
    expect(baritone.bsi!.worldContainsLoadedChunk(0, 0)).toBe(true)

    settings.pathThroughCachedOnly.value = true
    expect(() => {
      handler.onTick(new TickEvent(EventState.PRE, TickType.IN, 1))
    }).not.toThrow()
    expect(baritone.bsi).toBeInstanceOf(BlockStateInterface)

    handler.onTick(new TickEvent(EventState.POST, TickType.OUT, 1))
    expect(baritone.bsi).toBeNull()
  })

  it('sets bsi to null and reports when the world is not loaded yet', () => {
    const { baritone } = makeHost()
    baritone.getPlayerContext().worldData = () => {
      throw new Error('No world data loaded')
    }
    const handler = new GameEventHandler(baritone)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(() => handler.onTick(new TickEvent(EventState.PRE, TickType.IN, 0))).not.toThrow()
      expect(baritone.bsi).toBeNull()
      expect(consoleError).toHaveBeenCalled()
    } finally {
      consoleError.mockRestore()
    }
  })

  it('AbstractGameEventListener defaults are no-ops and do not throw', () => {
    const { baritone } = makeHost()
    const handler = new GameEventHandler(baritone)
    const onTick = vi.fn()
    class PartialListener extends AbstractGameEventListener {
      override onTick(event: TickEvent): void {
        onTick(event)
      }
    }
    handler.registerEventListener(new PartialListener())

    expect(() => collectAllEvents(handler)).not.toThrow()
    expect(onTick).toHaveBeenCalledTimes(1)
  })

  it('accepts partial listener objects with only some callbacks', () => {
    const { baritone } = makeHost()
    const handler = new GameEventHandler(baritone)
    const onBlockInteract = vi.fn()
    handler.registerEventListener({ onBlockInteract })

    expect(() => collectAllEvents(handler)).not.toThrow()
    expect(onBlockInteract).toHaveBeenCalledTimes(1)
  })

  it('queues populated chunks for packing on ChunkEvent', () => {
    const { baritone, queued, chunkSourceArgs, chunk, calls } = makeHost()
    const handler = new GameEventHandler(baritone)
    const onChunkEvent = vi.fn()
    handler.registerEventListener({ onChunkEvent })

    handler.onChunkEvent(new ChunkEvent(EventState.POST, ChunkEvent.Type.POPULATE_FULL, 3, -4))

    expect(queued).toEqual([chunk])
    expect(calls).toEqual(['getChunk(3,-4)'])
    expect(chunkSourceArgs).toEqual([])
    expect(onChunkEvent).toHaveBeenCalledTimes(1)
    expect(onChunkEvent.mock.calls[0]?.[0]).toBeInstanceOf(ChunkEvent)
  })

  it('packs a pre-captured chunk snapshot without reading the world again', () => {
    const { baritone, queued, calls } = makeHost()
    const handler = new GameEventHandler(baritone)
    const preCaptured = makeSnapshot(3, -4)

    handler.onChunkEvent(new ChunkEvent(EventState.POST, ChunkEvent.Type.POPULATE_FULL, 3, -4), preCaptured)

    expect(queued).toEqual([preCaptured])
    expect(calls).toEqual([])
  })

  it('queues chunks being unloaded when they are still loaded (pre-unload)', () => {
    const { baritone, queued, chunkSourceArgs, chunk } = makeHost({ chunkLoaded: true })
    const handler = new GameEventHandler(baritone)

    handler.onChunkEvent(new ChunkEvent(EventState.PRE, ChunkEvent.Type.UNLOAD, 1, -2))

    expect(chunkSourceArgs).toEqual([[1, -2, null, false]])
    expect(queued).toEqual([chunk])
  })

  it('packs a pre-captured snapshot on pre-unload even after the column was deleted from the world', () => {
    const { baritone, queued, chunkSourceArgs } = makeHost({ chunkLoaded: false })
    const handler = new GameEventHandler(baritone)
    const snapshot = makeSnapshot(1, -2)

    handler.onChunkEvent(new ChunkEvent(EventState.PRE, ChunkEvent.Type.UNLOAD, 1, -2), snapshot)

    expect(chunkSourceArgs).toEqual([]) // snapshot provided: no live world probe needed
    expect(queued).toEqual([snapshot])
  })

  it('does not queue unloaded chunks that are not loaded and does not queue pre-load events', () => {
    const notLoaded = makeHost({ chunkLoaded: false })
    const handlerA = new GameEventHandler(notLoaded.baritone)
    handlerA.onChunkEvent(new ChunkEvent(EventState.PRE, ChunkEvent.Type.UNLOAD, 1, 2))
    expect(notLoaded.queued).toEqual([])

    const preLoad = makeHost()
    const handlerB = new GameEventHandler(preLoad.baritone)
    handlerB.onChunkEvent(new ChunkEvent(EventState.PRE, ChunkEvent.Type.POPULATE_FULL, 1, 2))
    handlerB.onChunkEvent(new ChunkEvent(EventState.POST, ChunkEvent.Type.UNLOAD, 1, 2))
    expect(preLoad.queued).toEqual([])
  })

  it('does not queue chunks when no world is loaded until the chunk event listener still runs', () => {
    const { baritone, queued, calls } = makeHost({ worldLoaded: false })
    const handler = new GameEventHandler(baritone)
    const onChunkEvent = vi.fn()
    handler.registerEventListener({ onChunkEvent })

    handler.onChunkEvent(new ChunkEvent(EventState.POST, ChunkEvent.Type.POPULATE_PARTIAL, 7, 8))

    expect(queued).toEqual([])
    expect(calls).toEqual([])
    expect(onChunkEvent).toHaveBeenCalledTimes(1)
  })

  it('repacks the chunk when a tracked block changes and repackOnAnyBlockChange is enabled', () => {
    const { baritone, queued, chunk, calls } = makeHost()
    const handler = new GameEventHandler(baritone)
    const blocks = [new Pair(new BlockPos(1, 2, 3), makeBlockState('chest'))]

    handler.onBlockChange(new BlockChangeEvent({ x: 5, z: 6 }, blocks))

    expect(queued).toEqual([chunk])
    expect(calls).toEqual(['getChunk(5,6)'])
  })

  it('does not repack on untracked block changes or when repackOnAnyBlockChange is disabled', () => {
    const untracked = makeHost()
    const handlerA = new GameEventHandler(untracked.baritone)
    handlerA.onBlockChange(
      new BlockChangeEvent({ x: 5, z: 6 }, [new Pair(new BlockPos(1, 2, 3), makeBlockState('stone'))])
    )
    expect(untracked.queued).toEqual([])
    expect(untracked.calls).toEqual([])

    const disabled = makeHost({ repackOnAnyBlockChange: false })
    const handlerB = new GameEventHandler(disabled.baritone)
    handlerB.onBlockChange(
      new BlockChangeEvent({ x: 5, z: 6 }, [new Pair(new BlockPos(1, 2, 3), makeBlockState('chest'))])
    )
    expect(disabled.queued).toEqual([])
    expect(disabled.calls).toEqual([])
  })

  it('still notifies block change listeners even when no repack happens', () => {
    const { baritone } = makeHost()
    const handler = new GameEventHandler(baritone)
    const onBlockChange = vi.fn()
    handler.registerEventListener({ onBlockChange })

    handler.onBlockChange(new BlockChangeEvent({ x: 0, z: 0 }, []))

    expect(onBlockChange).toHaveBeenCalledTimes(1)
  })

  it('closes and initializes world cache on WorldEvent POST', () => {
    const { baritone, calls, initWorldArgs } = makeHost()
    const handler = new GameEventHandler(baritone)
    const onWorldEvent = vi.fn()
    handler.registerEventListener({ onWorldEvent })
    const world = {
      serverKey: 'example.org:25565',
      dimensionName: 'minecraft:overworld',
      dimensionHeight: 384,
      minY: -64,
      dataDir: '/data'
    }

    handler.onWorldEvent(new WorldEvent(world, EventState.POST))

    expect(calls).toEqual(['closeWorld', 'initWorld'])
    expect(initWorldArgs).toEqual([world])
    expect(onWorldEvent).toHaveBeenCalledTimes(1)
  })

  it('closes but does not initialize world cache on WorldEvent POST with null world', () => {
    const { baritone, calls, initWorldArgs } = makeHost()
    const handler = new GameEventHandler(baritone)

    handler.onWorldEvent(new WorldEvent(null, EventState.POST))

    expect(calls).toEqual(['closeWorld'])
    expect(initWorldArgs).toEqual([])
  })

  it('does not touch world cache on WorldEvent PRE', () => {
    const { baritone, calls } = makeHost()
    const handler = new GameEventHandler(baritone)

    handler.onWorldEvent(new WorldEvent({ name: 'world' }, EventState.PRE))

    expect(calls).toEqual([])
  })

  it('dispatches send and receive PacketEvents unchanged to all listeners in order', () => {
    const { baritone } = makeHost()
    const handler = new GameEventHandler(baritone)
    const seen: Array<{ listener: string, kind: string, event: PacketEvent }> = []
    handler.registerEventListener({
      onSendPacket: (event) => seen.push({ listener: 'a', kind: 'send', event }),
      onReceivePacket: (event) => seen.push({ listener: 'a', kind: 'receive', event })
    })
    handler.registerEventListener({
      onSendPacket: (event) => seen.push({ listener: 'b', kind: 'send', event }),
      onReceivePacket: (event) => seen.push({ listener: 'b', kind: 'receive', event })
    })

    const network = { name: 'connection' }
    const sendPayload = { name: 'position_look', x: 0, y: 64, z: 0, yaw: 12.5, pitch: -3.25 }
    const sendEvent = new PacketEvent(network, EventState.PRE, sendPayload)
    handler.onSendPacket(sendEvent)

    const receivePayload = { name: 'position', x: 1, y: 65, z: 2 }
    const receiveEvent = new PacketEvent(network, EventState.POST, receivePayload)
    handler.onReceivePacket(receiveEvent)

    expect(seen.map(entry => `${entry.listener}:${entry.kind}`)).toEqual([
      'a:send',
      'b:send',
      'a:receive',
      'b:receive'
    ])
    for (const entry of seen.filter(e => e.kind === 'send')) {
      expect(entry.event).toBe(sendEvent)
      expect(entry.event.getNetworkManager()).toBe(network)
      expect(entry.event.getState()).toBe(EventState.PRE)
      expect(entry.event.getPacket()).toBe(sendPayload)
    }
    for (const entry of seen.filter(e => e.kind === 'receive')) {
      expect(entry.event).toBe(receiveEvent)
      expect(entry.event.getNetworkManager()).toBe(network)
      expect(entry.event.getState()).toBe(EventState.POST)
      expect(entry.event.getPacket()).toBe(receivePayload)
    }
  })

  it('dispatches remaining event types to listeners', () => {
    const { baritone } = makeHost()
    const handler = new GameEventHandler(baritone)
    const seen: string[] = []
    handler.registerEventListener({
      onPostTick: () => seen.push('postTick'),
      onPlayerUpdate: () => seen.push('playerUpdate'),
      onSendChatMessage: () => seen.push('chat'),
      onSendPacket: () => seen.push('sendPacket'),
      onReceivePacket: () => seen.push('receivePacket'),
      onPlayerDeath: () => seen.push('death'),
      onPlayerRotationMove: () => seen.push('rotationMove'),
      onPlayerSprintState: () => seen.push('sprintState'),
      onBlockInteract: () => seen.push('blockInteract'),
      onPathEvent: (event) => seen.push(`path:${event}`)
    })

    collectAllEvents(handler)

    expect(seen).toEqual([
      'postTick',
      'playerUpdate',
      'chat',
      'sendPacket',
      'receivePacket',
      'rotationMove',
      'sprintState',
      'blockInteract',
      'death',
      `path:${PathEvent.AT_GOAL}`
    ])
  })

  it('has all upstream PathEvent values', () => {
    expect(Object.values(PathEvent)).toEqual([
      'CALC_STARTED',
      'CALC_FINISHED_NOW_EXECUTING',
      'CALC_FAILED',
      'NEXT_SEGMENT_CALC_STARTED',
      'NEXT_SEGMENT_CALC_FINISHED',
      'CONTINUING_ONTO_PLANNED_NEXT',
      'SPLICING_ONTO_NEXT_EARLY',
      'AT_GOAL',
      'PATH_FINISHED_NEXT_STILL_CALCULATING',
      'NEXT_CALC_FAILED',
      'DISCARD_NEXT',
      'CANCELED'
    ])
  })
})

describe('Event types', () => {
  it('ChatEvent is cancellable and exposes its message', () => {
    const event = new ChatEvent('hello')
    expect(event.getMessage()).toBe('hello')
    expect(event.isCancelled()).toBe(false)
    event.cancel()
    expect(event.isCancelled()).toBe(true)
  })

  it('RotationMoveEvent exposes its original rotation and mutable yaw/pitch', () => {
    const event = new RotationMoveEvent(RotationMoveEvent.Type.JUMP, 10, 20)
    expect(event.getType()).toBe(RotationMoveEvent.Type.JUMP)
    expect(event.getOriginal().equals(new Rotation(10, 20))).toBe(true)
    expect(event.getYaw()).toBe(10)
    expect(event.getPitch()).toBe(20)
    event.setYaw(30)
    event.setPitch(-5)
    expect(event.getYaw()).toBe(30)
    expect(event.getPitch()).toBe(-5)
    expect(event.getOriginal().getYaw()).toBe(10)
  })

  it('SprintStateEvent defaults to null and records a boolean state', () => {
    const event = new SprintStateEvent()
    expect(event.getState()).toBeNull()
    event.setState(true)
    expect(event.getState()).toBe(true)
  })

  it('BlockInteractEvent exposes position and type', () => {
    const pos = new BlockPos(4, 5, 6)
    const event = new BlockInteractEvent(pos, BlockInteractEvent.Type.START_BREAK)
    expect(event.getPos()).toBe(pos)
    expect(event.getType()).toBe(BlockInteractEvent.Type.START_BREAK)
  })
})
