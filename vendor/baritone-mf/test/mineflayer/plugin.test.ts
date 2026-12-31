import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Baritone } from '../../src/core/Baritone'
import { baritone as defaultPlugin, createBaritonePlugin, getBaritone } from '../../src/mineflayer/plugin'
import { asBot, createFakeBot, FakePathWorker, type FakeBot } from './fakeBot'
import { PathWorkerClient } from '../../src/worker/pathWorkerClient'
import { CachedWorld, type CachedWorldPacker } from '../../src/cache/CachedWorld'
import { BitSet, CachedChunk } from '../../src/cache/CachedChunk'
import { PackerClient } from '../../src/worker/packerClient'
import { ChunkPacker } from '../../src/cache/ChunkPacker'
import { chunkToCacheMessage } from '../../src/worker/cacheSerialize'
import { InlineChunkPacker } from '../../src/worker/inlinePacker'
import type { CacheChunkMessage } from '../../src/worker/protocol'
import type { DimensionInfo } from '../../src/cache/DimensionInfo'
import type { Settings } from '../../src/api/Settings'
import { BlockState } from '../../src/utils/BlockState'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { CalculationContext } from '../../src/pathing/movement/CalculationContext'
import type { ChunkSnapshot } from '../../src/utils/WorldView'
import type { Plugin } from 'mineflayer'

const STONE_ID = BlockState.fromName('stone').stateId
const CHEST_ID = BlockState.fromName('chest').stateId
const AIR_ID = BlockState.fromName('air').stateId

let dirs: string[] = []
let bots: FakeBot[] = []
let restores: Array<() => void> = []
let packerMocked = false
let packerOverride: ((this: unknown, snapshot: ChunkSnapshot) => Promise<CacheChunkMessage>) | null = null

/** Pack synchronously through the real ChunkPacker so plugin tests stay deterministic. */
function ensureInlinePacker (): void {
  if (packerMocked) return
  packerMocked = true
  const spy = vi.spyOn(PackerClient.prototype, 'pack').mockImplementation(function (this: unknown, snapshot: ChunkSnapshot): Promise<CacheChunkMessage> {
    if (packerOverride !== null) return packerOverride.call(this, snapshot)
    const client = this as unknown as { dimension: DimensionInfo; settings?: Settings }
    const packed = ChunkPacker.packChunk(snapshot, client.dimension, client.settings)
    return chunkToCacheMessage(packed) as unknown as Promise<CacheChunkMessage>
  })
  restores.push(() => { spy.mockRestore() })
}

afterEach(() => {
  for (const restore of restores) {
    restore()
  }
  restores = []
  packerMocked = false
  packerOverride = null
  for (const bot of bots) {
    if (bot.baritone !== undefined) {
      bot.emit('end', 'cleanup')
    }
  }
  bots = []
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true })
  }
  dirs = []
})

function tempDir (): string {
  const dir = mkdtempSync(join(tmpdir(), 'baritone-plugin-'))
  dirs.push(dir)
  return dir
}

function track (bot: FakeBot): FakeBot {
  bots.push(bot)
  return bot
}

function invokePlugin (plugin: Plugin, bot: FakeBot, botOptions: unknown = {}): void {
  ensureInlinePacker()
  plugin(asBot(bot), botOptions as never)
}

/** Intercept PathWorkerClient post methods so tests never spawn a real worker thread. */
function mockWorkerPosts () {
  const calls: Array<{ method: string; args: unknown[]; instance: unknown }> = []
  const proto = PathWorkerClient.prototype as unknown as Record<string, (...args: any[]) => void>
  for (const method of ['chunkLoad', 'chunkUnload', 'blockUpdate', 'cacheChunk'] as const) {
    const spy = vi.spyOn(proto, method).mockImplementation(function (this: unknown, ...args: unknown[]) {
      calls.push({ method, args, instance: this })
    })
    restores.push(() => { spy.mockRestore() })
  }
  return calls
}

describe('mineflayer plugin entry', () => {
  it('attaches bot.baritone, exposes the Baritone API, and is idempotent on re-invocation', () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'settings.txt'), 'allowParkour true\n', 'utf8')
    const bot = track(createFakeBot({ loadedChunks: [] }))
    const logs: Array<{ level: string; message: string }> = []
    const plugin = createBaritonePlugin({
      dataDir: dir,
      logger: (level, message) => logs.push({ level, message })
    })

    invokePlugin(plugin, bot)
    expect(bot.baritone).toBeInstanceOf(Baritone)
    const baritone = getBaritone(asBot(bot))
    expect(baritone.settings().allowParkour.value).toBe(true)
    expect(baritone.settingsFile()).toBe(join(dir, 'settings.txt'))
    expect(baritone.getGameEventHandler()).toBeDefined()
    expect(baritone.getCustomGoalProcess()).toBeDefined()
    expect(baritone.getCommandManager()).toBeDefined()
    expect(baritone.getPathingBehavior()).toBeDefined()

    const endListeners = bot.listenerCount('end')
    const kickedListeners = bot.listenerCount('kicked')
    const tickListeners = bot.listenerCount('physicsTick')

    // Calling the same plugin function again (or a fresh factory function) is a no-op.
    invokePlugin(plugin, bot)
    invokePlugin(createBaritonePlugin({ dataDir: dir }), bot)

    expect(bot.baritone).toBe(baritone)
    expect(bot.listenerCount('end')).toBe(endListeners)
    expect(bot.listenerCount('kicked')).toBe(kickedListeners)
    expect(bot.listenerCount('physicsTick')).toBe(tickListeners)
  })

  it('initializes world, worker and existing chunks when installed on an already-spawned bot', async () => {
    const dir = tempDir()
    const calls = mockWorkerPosts()
    // Fake bot already has game + world columns loaded; no `game` event is emitted after load.
    const bot = track(createFakeBot({ loadedChunks: [[0, 0], [1, -1]] }))
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))

    expect(baritone.getWorldProvider().getCurrentWorld()).not.toBeNull()
    expect(baritone.pathWorker).not.toBeNull()
    const loads = calls.filter(call => call.method === 'chunkLoad')
    expect(loads).toHaveLength(2)
    const coords = loads.map(call => {
      const snapshot = call.args[0] as ChunkSnapshot
      return [snapshot.chunkX, snapshot.chunkZ]
    })
    expect(coords).toEqual(expect.arrayContaining([[0, 0], [1, -1]]))
    const cacheChunks = calls.filter(call => call.method === 'cacheChunk')
    expect(cacheChunks).toHaveLength(2)
    // Each seeded chunk is loaded into the worker before its packed chunk is mirrored.
    const sequence = calls
      .filter(call => call.method === 'chunkLoad' || call.method === 'cacheChunk')
      .map(call => call.method)
    expect(sequence).toEqual(['chunkLoad', 'cacheChunk', 'chunkLoad', 'cacheChunk'])
    expect(baritone.getWorldProvider().getCurrentWorld()!.cache.getCachedChunk(0, 0)).not.toBeNull()
    expect(baritone.getWorldProvider().getCurrentWorld()!.cache.getCachedChunk(1, -1)).not.toBeNull()

    expect(() => {
      bot.emit('physicsTick')
      bot.emit('physicsTick')
    }).not.toThrow()
    await new Promise(resolve => process.nextTick(resolve))
    expect(baritone.bsi).toBeNull()
  })

  it('waits for the first game event on a not-yet-spawned bot, then initializes and seeds', () => {
    const dir = tempDir()
    const calls = mockWorkerPosts()
    const bot = track(createFakeBot({ loadedChunks: [[0, 0]] }))
    bot.game = {} // login/game packet has not arrived yet
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    expect(baritone.getWorldProvider().getCurrentWorld()).toBeNull()
    expect(baritone.pathWorker).toBeNull()

    bot.game = { minY: -64, height: 384, dimension: 'overworld', gameMode: 'survival' }
    bot.emit('game')
    expect(baritone.getWorldProvider().getCurrentWorld()).not.toBeNull()
    expect(baritone.pathWorker).not.toBeNull()
    expect(calls.filter(call => call.method === 'chunkLoad')).toHaveLength(1)
    expect(calls.filter(call => call.method === 'cacheChunk')).toHaveLength(1)
  })

  it('mirrors loaded chunks, unload repacks, tracked block-change repacks and block updates', () => {
    const dir = tempDir()
    const bot = track(createFakeBot({ loadedChunks: [] }))
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    const worker = new FakePathWorker()
    baritone.pathWorker = worker as unknown as typeof baritone.pathWorker

    const worldView = baritone.getPlayerContext().world() as { revision?: number }
    const revisionBeforeLoad = worldView.revision ?? 0
    bot.addChunk(0, 0)
    bot.emit('chunkColumnLoad', { x: 0, z: 0 })
    expect(worldView.revision ?? 0).toBeGreaterThan(revisionBeforeLoad)
    expect(worker.chunks).toHaveLength(1)
    const snapshot = worker.chunks[0]!
    expect(snapshot.chunkX).toBe(0)
    expect(snapshot.chunkZ).toBe(0)
    expect(snapshot.states.length).toBe(256 * 384)
    expect(worker.cacheChunks).toHaveLength(1)
    expect(worker.cacheChunks[0]!.x).toBe(0)
    expect(baritone.getWorldProvider().getCurrentWorld()!.cache.getCachedChunk(0, 0)).not.toBeNull()

    // Unload: prismarine-world deletes the column before the event; the tracked snapshot packs it.
    bot.removeChunk(0, 0)
    bot.emit('chunkColumnUnload', { x: 0, z: 0 })
    expect(worker.unloaded).toEqual([[0, 0]])
    expect(worker.cacheChunks).toHaveLength(2)
    expect(worker.cacheChunks.at(-1)!.x).toBe(0)
    expect(worker.cacheChunks.at(-1)!.z).toBe(0)

    // Tracked block change repacks and mirrors the chunk; untracked changes only update worker blocks.
    bot.addChunk(1, -1)
    bot.emit('chunkColumnLoad', { x: 16, z: -16 })
    const beforeBlock = worker.cacheChunks.length
    const revisionBeforeBlockUpdate = worldView.revision ?? 0
    bot.setBlockState(17, 100, -15, CHEST_ID)
    bot.emit('blockUpdate',
      { position: { x: 17, y: 100, z: -15 }, stateId: AIR_ID },
      { position: { x: 17, y: 100, z: -15 }, stateId: CHEST_ID }
    )
    expect(worldView.revision ?? 0).toBeGreaterThan(revisionBeforeBlockUpdate)
    expect(worker.blockUpdates).toEqual([[17, 100, -15, CHEST_ID]])
    expect(worker.cacheChunks.length).toBe(beforeBlock + 1)
    expect(worker.cacheChunks.at(-1)!.special.some(([name]) => name === 'chest')).toBe(true)

    const beforeUntracked = worker.cacheChunks.length
    bot.setBlockState(17, 101, -15, STONE_ID)
    bot.emit('blockUpdate',
      { position: { x: 17, y: 101, z: -15 }, stateId: AIR_ID },
      { position: { x: 17, y: 101, z: -15 }, stateId: STONE_ID }
    )
    expect(worker.blockUpdates.at(-1)).toEqual([17, 101, -15, STONE_ID])
    expect(worker.cacheChunks.length).toBe(beforeUntracked)
  })

  it('mirrors disk-loaded cached chunks and repack-command results into the path worker', () => {
    const dir = tempDir()
    const dimension = { name: 'overworld' as const, logicalHeight: 384, minY: -64 }
    const cacheDir = join(dir, '127.0.0.1:25565', 'minecraft', 'overworld_384', 'cache')
    // Write a cached region to disk before the plugin opens the world.
    const disk = new CachedWorld(cacheDir, dimension, undefined, { packer: new InlineChunkPacker(dimension) })
    const states = new Uint16Array(256 * 384)
    states[((99 - -64) * 256) + 0] = STONE_ID
    disk.queueForPacking({ chunkX: 0, chunkZ: 0, minY: -64, height: 384, states })
    disk.save()

    const bot = track(createFakeBot({ loadedChunks: [] }))
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    const worker = new FakePathWorker()
    baritone.pathWorker = worker as unknown as typeof baritone.pathWorker

    // Loading the region from disk notifies the worker mirror.
    baritone.getWorldProvider().getCurrentWorld()!.cache.tryLoadFromDisk(0, 0)
    expect(worker.cacheChunks.some(msg => msg.x === 0 && msg.z === 0)).toBe(true)

    // reloadAllFromDisk re-notifies every chunk in the reloaded region.
    const beforeReload = worker.cacheChunks.length
    baritone.getWorldProvider().getCurrentWorld()!.cache.reloadAllFromDisk()
    expect(worker.cacheChunks.length).toBeGreaterThan(beforeReload)

    // `repack` queues loaded chunks -> CachedWorld update -> mirrored cacheChunk.
    const beforeRepack = worker.cacheChunks.length
    bot.addChunk(0, 0)
    const command = baritone.getCommandManager().execute('repack')
    expect(command?.getNames()).toContain('repack')
    expect(worker.cacheChunks.length).toBeGreaterThan(beforeRepack)
  })

  it('mirrors packed chunks into the path worker only after async packing and preserves unload shadow repacks', async () => {
    const dir = tempDir()
    const bot = track(createFakeBot({ loadedChunks: [] }))
    // Avoid the shared inline-packer spy so this test drives deferred async packs explicitly.
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    const worker = new FakePathWorker()
    baritone.pathWorker = worker as unknown as typeof baritone.pathWorker
    const cache = baritone.getWorldProvider().getCurrentWorld()!.cache as CachedWorld
    const dimension = baritone.getWorldProvider().getCurrentWorld()!.dimension
    const pending: Array<{ snapshot: ChunkSnapshot; resolve: (message: CacheChunkMessage) => void }> = []
    const packer: CachedWorldPacker = {
      pack: snapshot => new Promise<CacheChunkMessage>(resolve => {
        pending.push({ snapshot, resolve })
      })
    }
    cache.setPacker(packer)

    bot.addChunk(0, 0)
    bot.emit('chunkColumnLoad', { x: 0, z: 0 })
    expect(worker.chunks).toHaveLength(1)
    expect(worker.cacheChunks).toHaveLength(0)
    expect(cache.getCachedChunk(0, 0)).toBeNull()
    expect(pending).toHaveLength(1)

    // Unload before the first pack finishes must shadow-pack the latest snapshot and still notify.
    bot.removeChunk(0, 0)
    bot.emit('chunkColumnUnload', { x: 0, z: 0 })
    expect(worker.unloaded).toEqual([[0, 0]])
    expect(pending).toHaveLength(1)

    pending[0]!.resolve(chunkToCacheMessage(ChunkPacker.packChunk(pending[0]!.snapshot, dimension)))
    await new Promise(resolve => setImmediate(resolve))
    expect(pending).toHaveLength(2)
    expect(cache.getCachedChunk(0, 0)).not.toBeNull()
    expect(worker.cacheChunks).toHaveLength(1)
    pending[1]!.resolve(chunkToCacheMessage(ChunkPacker.packChunk(pending[1]!.snapshot, dimension)))
    await cache.whenIdle()
    expect(worker.cacheChunks).toHaveLength(2)
    expect(worker.cacheChunks.at(-1)!.x).toBe(0)
    expect(worker.cacheChunks.at(-1)!.z).toBe(0)
    expect(cache.getCachedChunk(0, 0)).not.toBeNull()
  })

  it('keys real-mineflayer-shaped bots without bot.options from botOptions or the client socket', () => {
    const dir1 = tempDir()
    const bot1 = track(createFakeBot({ loadedChunks: [] }))
    delete (bot1 as { options?: unknown }).options
    bot1._client.socket = { remoteAddress: '127.0.0.1', remotePort: 41001 }
    invokePlugin(createBaritonePlugin({ dataDir: dir1, logger: () => {} }), bot1)
    const baritone1 = getBaritone(asBot(bot1))
    expect(baritone1.getWorldProvider().getCurrentWorld()!.directory).toBe(
      join(dir1, '127.0.0.1:41001', 'minecraft', 'overworld_384')
    )

    const dir2 = tempDir()
    const bot2 = track(createFakeBot({ loadedChunks: [] }))
    delete (bot2 as { options?: unknown }).options
    bot2._client.socket = { remoteAddress: '10.9.8.7', remotePort: 1 }
    invokePlugin(
      createBaritonePlugin({ dataDir: dir2, logger: () => {} }),
      bot2,
      { host: '127.0.0.1', port: 42002, username: 'Player' }
    )
    const baritone2 = getBaritone(asBot(bot2))
    expect(baritone2.getWorldProvider().getCurrentWorld()!.directory).toBe(
      join(dir2, '127.0.0.1:42002', 'minecraft', 'overworld_384')
    )

    const dir3 = tempDir()
    const bot3 = track(createFakeBot({ loadedChunks: [] }))
    delete (bot3 as { options?: unknown }).options
    invokePlugin(createBaritonePlugin({ dataDir: dir3, logger: () => {} }), bot3, { username: 'Player' })
    expect(getBaritone(asBot(bot3)).getWorldProvider().getCurrentWorld()!.directory).toBe(
      join(dir3, 'localhost:25565', 'minecraft', 'overworld_384')
    )
  })

  it('propagates cached-world prune and expiry evictions to the path worker', () => {
    const dir = tempDir()
    const bot = track(createFakeBot({ loadedChunks: [] }))
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    const worker = new FakePathWorker()
    baritone.pathWorker = worker as unknown as typeof baritone.pathWorker
    const cache = baritone.getWorldProvider().getCurrentWorld()!.cache as CachedWorld
    const dimension = baritone.getWorldProvider().getCurrentWorld()!.dimension

    // Far region (3,0) is pruned on save and must evict in the path worker mirror.
    const farStates = new Uint16Array(256 * 384)
    farStates[((64 - dimension.minY) * 256) + 0] = CHEST_ID
    cache.queueForPacking({ chunkX: 100, chunkZ: 0, minY: dimension.minY, height: 384, states: farStates })
    expect(worker.cacheChunks).toHaveLength(1)
    cache.save()
    expect(worker.cacheRegionEvictions).toEqual([[3, 0]])

    // Expired chunks emit per-chunk evictions on save.
    baritone.settings().cachedChunksExpirySeconds.value = 10
    const nearStates = new Uint16Array(256 * 384)
    nearStates[((64 - dimension.minY) * 256) + (6 * 16) + 5] = CHEST_ID
    cache.queueForPacking({ chunkX: 0, chunkZ: 0, minY: dimension.minY, height: 384, states: nearStates })
    const height = 384
    const overview = new Array(256).fill(BlockState.fromName('air'))
    cache.updateCachedChunk(new CachedChunk(
      0, 0, height, new BitSet(CachedChunk.size(height)), overview, new Map(), Date.now() - 20_000
    ))
    cache.save()
    expect(worker.cacheChunkEvictions).toEqual([[0, 0]])
    expect(cache.getCachedChunk(0, 0)).toBeNull()
  })

  it('resets workers and cancels pathing when the dimension changes', () => {
    const dir = tempDir()
    const bot = track(createFakeBot({ loadedChunks: [] }))
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    const firstWorker = new FakePathWorker()
    baritone.pathWorker = firstWorker as unknown as typeof baritone.pathWorker
    firstWorker.fatalError = 'old worker init failed'
    expect(baritone.getFatalError()).toBe('old worker init failed')

    bot.game.dimension = 'the_nether'
    bot.game.minY = 0
    bot.game.height = 256
    bot.emit('game')

    expect(baritone.getWorldProvider().getCurrentWorld()!.dimension.name).toBe('nether')
    expect(baritone.pathWorker).not.toBe(firstWorker)
    expect(firstWorker.terminated).toBe(1)
    expect(baritone.getFatalError()).toBeNull()
  })

  it('flushes pending packs before saving on dimension change and shutdown', async () => {
    const dir = tempDir()
    const pending: Array<{ snapshot: ChunkSnapshot; resolve: (message: CacheChunkMessage) => void }> = []
    packerOverride = function (this: unknown, snapshot: ChunkSnapshot): Promise<CacheChunkMessage> {
      return new Promise<CacheChunkMessage>(resolve => {
        pending.push({ snapshot, resolve })
      })
    }
    const bot = track(createFakeBot({ loadedChunks: [[0, 0]] }))
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    const oldWorld = baritone.getWorldProvider().getCurrentWorld()!
    const oldCache = oldWorld.cache
    const oldDimension = oldWorld.dimension
    const regionFile = join(dir, '127.0.0.1:25565', 'minecraft', 'overworld_384', 'cache', 'r.0.0.bcr')
    expect(pending).toHaveLength(1)
    expect(existsSync(regionFile)).toBe(false)

    bot.removeChunk(0, 0)
    bot.game.dimension = 'the_nether'
    bot.game.minY = 0
    bot.game.height = 256
    bot.emit('game')
    expect(baritone.getWorldProvider().getCurrentWorld()!.dimension.name).toBe('nether')
    await new Promise(resolve => setImmediate(resolve))
    expect(existsSync(regionFile)).toBe(false)

    pending[0]!.resolve(chunkToCacheMessage(ChunkPacker.packChunk(pending[0]!.snapshot, oldDimension)))
    await oldCache.whenIdle()
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    expect(oldCache.getCachedChunk(0, 0)).not.toBeNull()
    expect(existsSync(regionFile)).toBe(true)

    // Shutdown path: a pending pack on the new world is flushed and saved before teardown.
    const netherPending: Array<{ snapshot: ChunkSnapshot; resolve: (message: CacheChunkMessage) => void }> = []
    packerOverride = function (snapshot: ChunkSnapshot): Promise<CacheChunkMessage> {
      return new Promise<CacheChunkMessage>(resolve => {
        netherPending.push({ snapshot, resolve })
      })
    }
    const newWorld = baritone.getWorldProvider().getCurrentWorld()!
    const newCache = newWorld.cache
    const newDimension = newWorld.dimension
    baritone.pathWorker = new FakePathWorker() as unknown as typeof baritone.pathWorker
    const netherRegionFile = join(dir, '127.0.0.1:25565', 'minecraft', 'the_nether_128', 'cache', 'r.0.0.bcr')
    ;(newCache as CachedWorld).setPacker({
      pack: (snapshot: ChunkSnapshot) => new Promise<CacheChunkMessage>(resolve => {
        netherPending.push({ snapshot, resolve })
      })
    })
    bot.addChunk(0, 0)
    bot.emit('chunkColumnLoad', { x: 0, z: 0 })
    expect(netherPending).toHaveLength(1)
    bot.emit('end', 'bye')
    expect(existsSync(netherRegionFile)).toBe(false)
    netherPending[0]!.resolve(chunkToCacheMessage(ChunkPacker.packChunk(netherPending[0]!.snapshot, newDimension)))
    await newCache.whenIdle()
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    expect(newCache.getCachedChunk(0, 0)).not.toBeNull()
    expect(existsSync(netherRegionFile)).toBe(true)
  })

  it('updates world bounds dynamically after an overworld -> nether dimension switch', () => {
    const dir = tempDir()
    const calls = mockWorkerPosts()
    const bot = track(createFakeBot({ loadedChunks: [[0, 0]] }))
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    const ctx = baritone.getPlayerContext()
    expect(ctx.world().getMinY()).toBe(-64)
    expect(ctx.world().getMaxY()).toBe(319)
    expect(new CalculationContext(baritone).minY).toBe(-64)
    expect(new CalculationContext(baritone).maxY).toBe(319)

    bot.removeChunk(0, 0)
    bot.game.dimension = 'the_nether'
    bot.game.minY = 0
    bot.game.height = 256
    bot.emit('game')
    bot.addChunk(0, 0)
    bot.setBlockState(0, 230, 0, STONE_ID)
    bot.setBlockState(0, -10, 0, STONE_ID)

    expect(ctx.world().getMinY()).toBe(0)
    expect(ctx.world().getMaxY()).toBe(255)
    const context = new CalculationContext(baritone)
    expect(context.minY).toBe(0)
    expect(context.maxY).toBe(255)
    expect(ctx.world().getBlockState(new BlockPos(0, 230, 0)).stateId).toBe(STONE_ID)
    // y = -10 is out of the nether range, so the view treats it as air despite the raw block map.
    expect(ctx.world().getBlockState(new BlockPos(0, -10, 0)).isAir()).toBe(true)
    expect(calls.filter(call => call.method === 'chunkLoad')).toHaveLength(1)
  })

  it('shuts down on end: releases controls, detaches listeners, removes bot.baritone and world data', () => {
    const dir = tempDir()
    const bot = track(createFakeBot({ loadedChunks: [] }))
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    const worker = new FakePathWorker()
    baritone.pathWorker = worker as unknown as typeof baritone.pathWorker
    baritone.getInputOverrideHandler().setControlState('forward', true)
    expect(bot.getControlState('forward')).toBe(true)
    expect(bot._client.listenerCount('initialize_world_border')).toBe(1)
    expect(bot._client.listenerCount('world_border_center')).toBe(1)
    expect(bot.listenerCount('end')).toBe(1)
    expect(bot.listenerCount('kicked')).toBe(1)

    bot.emit('end', 'bye')

    expect(bot.baritone).toBeUndefined()
    expect(() => getBaritone(asBot(bot))).toThrow(/not loaded/)
    expect(bot.getControlState('forward')).toBe(false)
    expect(bot._client.listenerCount('initialize_world_border')).toBe(0)
    expect(bot._client.listenerCount('world_border_center')).toBe(0)
    expect(bot._client.listenerCount('world_border_size')).toBe(0)
    expect(bot._client.listenerCount('world_border_lerp_size')).toBe(0)
    expect(bot.listenerCount('end')).toBe(0)
    expect(bot.listenerCount('kicked')).toBe(0)
    // tickDriver removed its physicsTick listener; only the physics extension listener remains.
    expect(bot.listenerCount('physicsTick')).toBe(1)
    expect(worker.terminated).toBe(1)
    expect(baritone.getWorldProvider().getCurrentWorld()).toBeNull()

    // shutdown is idempotent
    expect(() => baritone.shutdown()).not.toThrow()
    expect(worker.terminated).toBe(1)
  })

  it('shuts down on kicked and allows loading again on a fresh plugin invocation', () => {
    const dir = tempDir()
    const bot = track(createFakeBot({ loadedChunks: [] }))
    const plugin = createBaritonePlugin({ dataDir: dir, logger: () => {} })
    invokePlugin(plugin, bot)
    const first = getBaritone(asBot(bot))
    bot.emit('kicked', 'kicked', false)
    expect(bot.baritone).toBeUndefined()
    expect(first.getWorldProvider().getCurrentWorld()).toBeNull()

    invokePlugin(plugin, bot)
    expect(bot.baritone).toBeInstanceOf(Baritone)
    expect(bot.baritone).not.toBe(first)
    bot.emit('end', 'bye')
    expect(bot.baritone).toBeUndefined()
  })

  it('keeps per-bot WorldData and Settings isolated across two bots sharing a dataDir', () => {
    const dir = tempDir()
    const botA = track(createFakeBot({ loadedChunks: [] }))
    const botB = track(createFakeBot({ loadedChunks: [] }))
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), botA)
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), botB)
    const a = getBaritone(asBot(botA))
    const b = getBaritone(asBot(botB))

    const worldA = a.getWorldProvider().getCurrentWorld()
    const worldB = b.getWorldProvider().getCurrentWorld()
    expect(worldA).not.toBeNull()
    expect(worldB).not.toBeNull()
    expect(worldA).not.toBe(worldB)
    a.settings().allowParkour.value = true
    expect(b.settings().allowParkour.value).toBe(false)
    a.shutdown()
    expect(b.getWorldProvider().getCurrentWorld()).toBe(worldB)
    expect(botB.baritone).toBe(b)
  })

  it('dispatches tick IN, PlayerUpdate PRE/POST, onPostTick, chunk and packet events to listeners', async () => {
    const dir = tempDir()
    const bot = track(createFakeBot({ loadedChunks: [] }))
    invokePlugin(createBaritonePlugin({ dataDir: dir, logger: () => {} }), bot)
    const baritone = getBaritone(asBot(bot))
    const worker = new FakePathWorker()
    baritone.pathWorker = worker as unknown as typeof baritone.pathWorker
    const seen: string[] = []
    baritone.getGameEventHandler().registerEventListener({
      onTick: (event) => { seen.push(`tick:${event.getType()}`) },
      onPlayerUpdate: (event) => { seen.push(`playerUpdate:${event.getState()}`) },
      onPostTick: (event) => { seen.push(`postTick:${event.getState()}:${event.getType()}`) },
      onChunkEvent: (event) => { seen.push(`chunk:${event.getType()}`) },
      onReceivePacket: (event) => {
        seen.push(`receive:${event.getState()}:${(event.getPacket() as { name?: string }).name}`)
      }
    })

    bot.emit('physicsTick')
    await new Promise(resolve => process.nextTick(resolve))
    expect(seen).toContain('tick:IN')
    expect(seen).toContain('playerUpdate:PRE')
    expect(seen).toContain('playerUpdate:POST')
    expect(seen).toContain('postTick:POST:IN')

    bot.addChunk(0, 0)
    bot.emit('chunkColumnLoad', { x: 0, z: 0 })
    expect(seen).toContain('chunk:POPULATE_FULL')

    bot._client.emit('packet',
      { teleportId: 1, x: 1, y: 100, z: 1, yaw: 0, pitch: 0 },
      { name: 'position', state: 'play' }
    )
    await Promise.resolve()
    expect(seen).toContain('receive:PRE:position')
    expect(seen).toContain('receive:POST:position')

    bot.emit('end', 'bye')
    expect(bot._client.listenerCount('packet')).toBe(0)
  })

  it('exports the default plugin function (bot.loadPlugin(baritone) entry)', () => {
    expect(typeof defaultPlugin).toBe('function')
  })
})
