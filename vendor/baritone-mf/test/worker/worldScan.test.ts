import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { handleScanRequest } from '../../src/worker/worldScan'
import { buildWorldScanRequest, resolveScanWorker } from '../../src/worker/scanRequest'
import { serializeScanFilter } from '../../src/worker/scanFilter'
import { PathWorkerClient, type PathWorkerLike, type PathScanRequest } from '../../src/worker/pathWorkerClient'
import { MineProcess } from '../../src/process/MineProcess'
import { CalculationContext } from '../../src/pathing/movement/CalculationContext'
import { CachedChunk } from '../../src/cache/CachedChunk'
import { CachedRegion } from '../../src/cache/CachedRegion'
import { ChunkPacker } from '../../src/cache/ChunkPacker'
import { chunkToCacheMessage } from '../../src/worker/cacheSerialize'
import { Settings } from '../../src/api/Settings'
import { BlockOptionalMetaLookup } from '../../src/api/utils/BlockOptionalMetaLookup'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { BlockState } from '../../src/utils/BlockState'
import { WorldMirror } from '../../src/worker/worldMirror'
import { MirrorCachedWorld } from '../../src/worker/mirrorCachedWorld'
import { FLAT_DIMENSION, FLAT_HEIGHT, FLAT_MIN_Y, makeChunkLoad, makeWorkerState } from './pathWorkerFixtures'
import { TestContext, TestPlayer, TestWorld, item } from '../pathing/movement/helpers'
import type { ChunkSnapshot, LoadedChunkSource } from '../../src/utils/WorldView'
import type { IWorldData } from '../../src/api/cache/IWorldData'
import type { ICachedWorld } from '../../src/api/cache/ICachedWorld'
import type { IWaypointCollection } from '../../src/api/cache/IWaypointCollection'
import type { IBaritone } from '../../src/api/IBaritone'
import type {
  BlockCoord,
  CacheChunkMessage,
  MainToWorkerMessage,
  ScanRequestMessage,
  ScanResultMessage,
  WorkerToMainMessage
} from '../../src/worker/protocol'
import { handleWorkerMessage, type PathWorkerState } from '../../src/worker/pathWorker'

const STONE = BlockState.fromName('stone')
const DIAMOND_ORE = BlockState.fromName('diamond_ore')
const CHEST = BlockState.fromName('chest')

function snapshotWith (
  chunkX: number,
  chunkZ: number,
  blocks: Array<[number, number, number, BlockState]>
): ChunkSnapshot {
  const states = new Uint16Array(256 * FLAT_HEIGHT)
  const snapshot: ChunkSnapshot = { chunkX, chunkZ, minY: FLAT_MIN_Y, height: FLAT_HEIGHT, states }
  for (const [x, y, z, state] of blocks) {
    states[((y - FLAT_MIN_Y) * 256) + (z * 16) + x] = state.stateId
  }
  return snapshot
}

// ChunkPacker expects the vanilla overworld height (384) even for FLAT_DIMENSION's height 128.
function cachedSnapshotWith (
  chunkX: number,
  chunkZ: number,
  blocks: Array<[number, number, number, BlockState]>
): ChunkSnapshot {
  const states = new Uint16Array(256 * 384)
  const snapshot: ChunkSnapshot = { chunkX, chunkZ, minY: FLAT_MIN_Y, height: 384, states }
  for (const [x, y, z, state] of blocks) {
    states[((y - FLAT_MIN_Y) * 256) + (z * 16) + x] = state.stateId
  }
  return snapshot
}

class SnapshotWorld extends TestWorld {
  private readonly snapshots = new Map<string, ChunkSnapshot>()

  constructor () {
    super({ minY: FLAT_MIN_Y, height: FLAT_HEIGHT })
  }

  put (snapshot: ChunkSnapshot): this {
    this.snapshots.set(`${snapshot.chunkX},${snapshot.chunkZ}`, snapshot)
    return this
  }

  override hasChunk (chunkX: number, chunkZ: number): boolean {
    return this.snapshots.has(`${chunkX},${chunkZ}`)
  }

  override isLoaded (x: number, z: number): boolean {
    return this.hasChunk(x >> 4, z >> 4)
  }

  override getState (x: number, y: number, z: number): BlockState | null {
    if (y < this.minY || y >= this.minY + this.height) return null
    const snapshot = this.snapshots.get(`${x >> 4},${z >> 4}`)
    if (snapshot === undefined) return null
    const ly = y - snapshot.minY
    const stateId = snapshot.states[(ly * 256) + ((z & 15) * 16) + (x & 15)]!
    return BlockState.fromStateId(stateId)
  }

  getChunk (chunkX: number, chunkZ: number): ChunkSnapshot | null {
    return this.snapshots.get(`${chunkX},${chunkZ}`) ?? null
  }
}

const WAYPOINTS: IWaypointCollection = {
  addWaypoint: () => {},
  removeWaypoint: () => {},
  getMostRecentByTag: () => null,
  getByTag: () => new Set(),
  getAllWaypoints: () => new Set()
}

function cachedWorldData (locations: Map<string, BlockPos[]>): IWorldData {
  const cached: ICachedWorld = {
    getRegion: () => null,
    queueForPacking: () => {},
    isCached: () => false,
    getLocationsOf: (block, maximum) => (locations.get(block) ?? []).slice(0, maximum),
    reloadAllFromDisk: () => {},
    save: () => {}
  }
  return {
    getCachedWorld: () => cached,
    getWaypoints: () => WAYPOINTS,
    dimension: FLAT_DIMENSION
  } as IWorldData
}

function makeMainBaritone (world: SnapshotWorld, settings: Settings, player: TestPlayer, cached: Map<string, BlockPos[]>): {
  ctx: TestContext
  baritone: IBaritone
} {
  const ctx = new TestContext({
    world,
    player,
    settings,
    worldData: cachedWorldData(cached)
  })
  const baritone = {
    settings: () => settings,
    getPlayerContext: () => ctx,
    logDirect: () => {},
    logNotification: () => {},
    logDebug: () => {}
  } as unknown as IBaritone
  return { ctx, baritone }
}

function makeWorkerForSnapshots (snapshots: ChunkSnapshot[], cache: ChunkSnapshot[]): PathWorkerState {
  const state: PathWorkerState = {
    mirror: new WorldMirror(FLAT_MIN_Y, FLAT_HEIGHT),
    cachedWorld: new MirrorCachedWorld(FLAT_DIMENSION),
    settings: new Settings()
  }
  for (const snapshot of snapshots) {
    state.mirror.applyChunkLoad({
      type: 'chunkLoad',
      chunkX: snapshot.chunkX,
      chunkZ: snapshot.chunkZ,
      minY: snapshot.minY,
      height: snapshot.height,
      states: snapshot.states
    })
  }
  for (const snapshot of cache) {
    const packed = ChunkPacker.packChunk(snapshot, { name: 'overworld', logicalHeight: 384, minY: snapshot.minY })
    state.cachedWorld.putChunk(chunkToCacheMessage(packed))
  }
  return state
}

function coords (positions: BlockPos[]): BlockCoord[] {
  return positions.map(p => [p.x, p.y, p.z])
}

function cacheMessageFor (
  chunkX: number,
  chunkZ: number,
  blocks: Array<[number, number, number, BlockState]>
): ReturnType<typeof chunkToCacheMessage> {
  return chunkToCacheMessage(ChunkPacker.packChunk(
    cachedSnapshotWith(chunkX, chunkZ, blocks),
    { name: 'overworld', logicalHeight: 384, minY: FLAT_MIN_Y }
  ))
}

async function waitFor (predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return
    await new Promise(resolve => setImmediate(resolve))
  }
  throw new Error('waitFor timed out')
}

describe('worker world scan', () => {
  it('matches main-thread MineProcess.searchWorld for loaded, cached, dropped, blacklisted and alreadyKnown positions', () => {
    const settings = new Settings()
    settings.allowOnlyExposedOres.value = true
    settings.allowOnlyExposedOresDistance.value = 1
    const loaded = [
      // Chunk (0,0): exposed diamond at (5,64,5), an encased one at (9,64,9), and the
      // alreadyKnown position at (0,64,20).
      snapshotWith(0, 0, [
        [5, 64, 5, DIAMOND_ORE],
        [9, 64, 9, DIAMOND_ORE],
        [10, 64, 9, STONE],
        [8, 64, 9, STONE],
        [9, 65, 9, STONE],
        [9, 63, 9, STONE],
        [9, 64, 10, STONE],
        [9, 64, 8, STONE],
        [0, 64, 20, DIAMOND_ORE]
      ]),
      // Chunk (1,0): exposed diamond at world (17,64,4).
      snapshotWith(1, 0, [[1, 64, 4, DIAMOND_ORE]]),
      // Chunk (-1,0): exposed diamond at world (-3,64,2), within blacklist distance.
      snapshotWith(-1, 0, [[13, 64, 2, DIAMOND_ORE]])
    ]
    const cachedChest = cachedSnapshotWith(2, 0, [[5, 64, 3, CHEST]])
    const world = new SnapshotWorld()
    for (const snapshot of loaded) world.put(snapshot)
    const player = new TestPlayer({ pos: { x: 0.5, y: 64, z: 0.5 }, items: [item('diamond_pickaxe', 1)] })
    const cached = new Map<string, BlockPos[]>([['chest', [new BlockPos(37, 64, 3)]]])
    const { baritone } = makeMainBaritone(world, settings, player, cached)
    const context = new CalculationContext(baritone, true)
    const filter = new BlockOptionalMetaLookup(['diamond_ore', 'chest'])
    const alreadyKnown = [new BlockPos(0, 64, 20)]
    const blacklist = [new BlockPos(-3, 64, 2)]
    const dropped = [new BlockPos(6, 64, 6), new BlockPos(30, 64, 30)]
    const expectedDropped = dropped.map(p => new BlockPos(p.x, p.y, p.z))
    const expectedLocs = MineProcess.searchWorld(
      context,
      filter,
      64,
      alreadyKnown,
      blacklist,
      expectedDropped
    )

    const state = makeWorkerForSnapshots(loaded, [cachedChest])
    const request = buildWorldScanRequest(baritone, context, {
      filter,
      max: 64,
      alreadyKnown,
      blacklist,
      dropped
    })
    const workerMessage: ScanRequestMessage = {
      type: 'scan',
      id: 1,
      filter: request.filter as ScanRequestMessage['filter'],
      max: request.max,
      alreadyKnown: request.alreadyKnown.map(p => [p.x, p.y, p.z]),
      blacklist: request.blacklist.map(p => [p.x, p.y, p.z]),
      dropped: request.dropped.map(p => [p.x, p.y, p.z]),
      context: request.context,
      dimension: FLAT_DIMENSION,
      ...(request.breakCostMultiplier === undefined ? {} : { breakCostMultiplier: request.breakCostMultiplier })
    }
    const result = handleScanRequest(workerMessage, state) as ScanResultMessage

    expect(result.type).toBe('scanResult')
    expect(result.locations).toEqual(coords(expectedLocs))
    expect(result.dropped).toEqual(coords(expectedDropped))
    // Ordering is nearest-first from the player's block position and filters out encoded/blacklisted ores.
    const flat = result.locations.map(([x, y, z]) => `${x},${y},${z}`)
    expect(flat).toContain('37,64,3') // cached tracked chest
    expect(flat).toContain('5,64,5')
    expect(flat).not.toContain('-3,64,2')
    expect(flat).not.toContain('9,64,9')
    expect(result.dropped).toEqual([[30, 64, 30]])
  })

  it('loads uncached tracked regions from cacheDirectory on the worker thread and keeps them ephemeral', () => {
    const dir = mkdtempSync(join(tmpdir(), 'baritone-scan-disk-'))
    try {
      const region = new CachedRegion(0, 0, FLAT_DIMENSION)
      region.packChunk(cachedSnapshotWith(0, 0, [[5, 64, 5, CHEST]]), FLAT_DIMENSION)
      region.save(dir)
      const state: PathWorkerState = {
        mirror: new WorldMirror(FLAT_MIN_Y, FLAT_HEIGHT),
        cachedWorld: new MirrorCachedWorld(FLAT_DIMENSION),
        settings: new Settings()
      }
      const result = handleScanRequest({
        type: 'scan',
        id: 9,
        filter: [{ block: 'chest', stateIds: [CHEST.stateId] }],
        max: 64,
        alreadyKnown: [],
        blacklist: [],
        dropped: [],
        context: makeScanContextSnapshot(),
        dimension: FLAT_DIMENSION,
        cacheDirectory: dir
      }, state) as ScanResultMessage
      expect(result.type).toBe('scanResult')
      expect(result.locations).toEqual([[5, 64, 5]])
      // Disk-preloaded regions are ephemeral for the scan (mirror memory drops afterwards) and
      // reported so the path worker can mirror the same regions from disk.
      expect(result.preloadedRegions).toEqual([[0, 0]])
      expect(state.cachedWorld.chunkCount).toBe(0)
      expect(state.cachedWorld.regionCount).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('forwards disk-preloaded scan regions to the path worker cache mirror', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'baritone-scan-mirror-'))
    try {
      const region = new CachedRegion(0, 0, FLAT_DIMENSION)
      region.packChunk(cachedSnapshotWith(0, 0, [[5, 64, 5, CHEST]]), FLAT_DIMENSION)
      region.save(dir)
      const pathState = makeWorkerState([])
      const scanState = makeWorkerState([])
      const pathFake = makeFakePathWorker(pathState)
      const scanFake = makeFakePathWorker(scanState)
      const client = new PathWorkerClient({
        minY: FLAT_MIN_Y,
        height: FLAT_HEIGHT,
        dimension: FLAT_DIMENSION,
        createWorker: () => pathFake.worker,
        createScanWorker: () => scanFake.worker
      })
      const outcome = await client.scan({
        filter: [{ block: 'chest', stateIds: [CHEST.stateId] }],
        max: 64,
        alreadyKnown: [],
        blacklist: [],
        dropped: [],
        context: makeScanContextSnapshot(),
        cacheDirectory: dir
      })
      expect(outcome.locations).toEqual([new BlockPos(5, 64, 5)])
      await waitFor(() => pathState.cachedWorld.chunkCount === 1)
      expect(pathState.cachedWorld.getLocationsOf('chest', 16, 5, 5, 2)).toEqual([new BlockPos(5, 64, 5)])
      expect(pathFake.posted.some(m => m.type === 'cacheRegionLoad' &&
        m.regionX === 0 && m.regionZ === 0 && m.cacheDirectory === dir)).toBe(true)
      // The scan worker's own mirror stays ephemeral; only the path mirror keeps the region.
      expect(scanState.cachedWorld.chunkCount).toBe(0)
      await client.terminate()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('threads the GetToBlock breakCostMultiplier override through the scan request', () => {
    const settings = new Settings()
    settings.allowBreak.value = false
    settings.allowBreakAnyway.value = []
    const snapshot = snapshotWith(0, 0, [[5, 64, 5, DIAMOND_ORE]])
    const world = new SnapshotWorld().put(snapshot)
    world.set(5, 64, 5, DIAMOND_ORE)
    const player = new TestPlayer({ pos: { x: 0.5, y: 64, z: 0.5 }, items: [item('diamond_pickaxe', 1)] })
    const { baritone } = makeMainBaritone(world, settings, player, new Map())
    const context = new CalculationContext(baritone, true)
    const filter = new BlockOptionalMetaLookup(['diamond_ore'])
    const state = makeWorkerForSnapshots([snapshot], [])
    const base = {
      type: 'scan' as const,
      id: 1,
      filter: serializeScanFilter(filter),
      max: 64,
      alreadyKnown: [] as BlockCoord[],
      blacklist: [] as BlockCoord[],
      dropped: [] as BlockCoord[],
      context: buildWorldScanRequest(baritone, context, {
        filter,
        max: 64,
        alreadyKnown: [],
        blacklist: [],
        dropped: []
      }).context,
      dimension: FLAT_DIMENSION
    }
    expect((handleScanRequest(base, state) as ScanResultMessage).locations).toEqual([])
    expect((handleScanRequest({ ...base, breakCostMultiplier: 1 }, state) as ScanResultMessage).locations)
      .toEqual([[5, 64, 5]])
  })

  it('reports worker-side scan errors through scanError', () => {
    const state = makeWorkerState([])
    const result = handleScanRequest({
      type: 'scan',
      id: 3,
      filter: [{ block: 'not_a_real_block', stateIds: [] }],
      max: 64,
      alreadyKnown: [],
      blacklist: [],
      dropped: [],
      context: makeScanContextSnapshot(),
      dimension: FLAT_DIMENSION
    }, state)
    expect(result.type).toBe('scanError')
    if (result.type === 'scanError') {
      expect(result.id).toBe(3)
      expect(result.error).toContain('not_a_real_block')
    }
  })

  it('resolves the scan worker from baritone.pathWorker and falls back to null without it', () => {
    const fake = { scan: async () => ({ locations: [], dropped: [] }) }
    expect(resolveScanWorker({ pathWorker: fake } as unknown as IBaritone)).toBe(fake)
    expect(resolveScanWorker({ pathWorker: null } as unknown as IBaritone)).toBeNull()
    expect(resolveScanWorker({} as unknown as IBaritone)).toBeNull()
  })
})

interface FakePathWorker {
  worker: PathWorkerLike
  posted: MainToWorkerMessage[]
  emit: (value: unknown) => void
  emitEvent: (event: string, arg: unknown) => void
  terminated: () => boolean
}

function makeFakePathWorker (state: PathWorkerState, options: { runScan?: boolean; runSearch?: boolean } = {}): FakePathWorker {
  const runScan = options.runScan ?? true
  const runSearch = options.runSearch ?? true
  const listeners = new Map<string, ((arg: any) => void)[]>()
  const posted: MainToWorkerMessage[] = []
  let terminated = false
  const emit = (value: unknown): void => {
    for (const listener of listeners.get('message') ?? []) listener(value)
  }
  const emitEvent = (event: string, arg: unknown): void => {
    for (const listener of listeners.get(event) ?? []) listener(arg)
  }
  const worker: PathWorkerLike = {
    postMessage: (raw: unknown) => {
      const message = raw as MainToWorkerMessage
      posted.push(message)
      switch (message.type) {
        case 'chunkLoad': state.mirror.applyChunkLoad(message); return
        case 'chunkUnload': state.mirror.applyChunkUnload(message); return
        case 'blockUpdate': state.mirror.applyBlockUpdate(message); return
        case 'cacheChunk': state.cachedWorld.putChunk(message); return
        case 'cacheChunkEvict': state.cachedWorld.evictChunk(message.chunkX, message.chunkZ); return
        case 'cacheRegionEvict': state.cachedWorld.evictRegion(message.regionX, message.regionZ); return
        case 'cacheRegionLoad': handleWorkerMessage(message, state); return
        case 'scan': {
          if (!runScan) return
          const result = handleScanRequest(message, state)
          queueMicrotask(() => emit(result))
          return
        }
        case 'search': {
          if (!runSearch) return
          queueMicrotask(() => emit({
            type: 'result',
            id: message.id,
            status: 'failure',
            positions: null,
            steps: null,
            numNodesConsidered: 0
          }))
          return
        }
        case 'cancel': return
      }
    },
    on: (event: string, listener: (arg: any) => void) => {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return worker
    },
    terminate: async () => {
      terminated = true
      return 0
    }
  }
  return { worker, posted, emit, emitEvent, terminated: () => terminated }
}

describe('PathWorkerClient scan worker', () => {
  it('runs scans on a dedicated scan worker, replays world state and returns block positions', async () => {
    const state = makeWorkerState([])
    const snapshot = snapshotWith(0, 0, [[5, 64, 5, DIAMOND_ORE]])
    const pathFake = makeFakePathWorker(state)
    const scanState = makeWorkerState([])
    const scanFake = makeFakePathWorker(scanState)
    const client = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      createWorker: () => pathFake.worker,
      createScanWorker: () => scanFake.worker
    })
    client.chunkLoad(snapshot)
    client.blockUpdate(6, 64, 6, DIAMOND_ORE.stateId)
    const cacheSnapshot = cachedSnapshotWith(2, 0, [[5, 64, 3, CHEST]])
    const cacheMessage = chunkToCacheMessage(ChunkPacker.packChunk(cacheSnapshot, { name: 'overworld', logicalHeight: 384, minY: FLAT_MIN_Y }))
    client.cacheChunk(cacheMessage)

    const outcome = await client.scan({
      filter: new BlockOptionalMetaLookup(['diamond_ore', 'chest']),
      max: 64,
      alreadyKnown: [],
      blacklist: [],
      dropped: [],
      context: makeScanContextSnapshot()
    })
    expect(outcome.locations).toEqual([
      new BlockPos(5, 64, 5),
      new BlockPos(6, 64, 6),
      new BlockPos(37, 64, 3)
    ])
    // The path worker never received the scan message; the scan worker received replay + scan.
    expect(pathFake.posted.some(m => m.type === 'scan')).toBe(false)
    const scanMessages = scanFake.posted.map(m => m.type)
    expect(scanMessages.slice(0, 3)).toEqual(['chunkLoad', 'cacheChunk', 'scan'])
    expect(scanState.mirror.getState(6, 64, 6)?.stateId).toBe(DIAMOND_ORE.stateId)
    await client.terminate()
    expect(pathFake.terminated()).toBe(true)
    expect(scanFake.terminated()).toBe(true)
  })

  it('completes a scan while an A* search is still pending in the path worker', async () => {
    const pathState = makeWorkerState([])
    const scanState = makeWorkerState([])
    const pathFake = makeFakePathWorker(pathState, { runSearch: false })
    const scanFake = makeFakePathWorker(scanState)
    const client = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      createWorker: () => pathFake.worker,
      createScanWorker: () => scanFake.worker
    })
    const snapshot = snapshotWith(0, 0, [[5, 64, 5, DIAMOND_ORE]])
    client.chunkLoad(snapshot)
    const goal = {
      isInGoal: () => false,
      heuristic: () => 0,
      toString: () => 'never',
      toJSON: () => ({ type: 'GoalBlock', x: 100, y: 64, z: 100 })
    }
    const pendingSearch = client.search({
      start: { x: 0, y: 64, z: 0 },
      goal: goal as never,
      context: makeScanContextSnapshot(),
      previousPath: null,
      primaryTimeoutMS: 5000,
      failureTimeoutMS: 5000
    })
    let searchSettled = false
    void pendingSearch.then(() => { searchSettled = true }, () => { searchSettled = true })
    const outcome = await client.scan({
      filter: [{ block: 'diamond_ore', stateIds: [DIAMOND_ORE.stateId] }],
      max: 10,
      alreadyKnown: [],
      blacklist: [],
      dropped: [],
      context: makeScanContextSnapshot()
    })
    expect(outcome.locations).toEqual([new BlockPos(5, 64, 5)])
    expect(searchSettled).toBe(false)
    await client.terminate()
    await expect(pendingSearch).rejects.toThrow('terminated')
  })

  it('replays world state after a scan worker crash and rejects pending scans on exit', async () => {
    const pathState = makeWorkerState([])
    const scanState = makeWorkerState([])
    const pathFake = makeFakePathWorker(pathState)
    const firstScan = makeFakePathWorker(scanState, { runScan: false })
    const secondScanState = makeWorkerState([])
    const secondScan = makeFakePathWorker(secondScanState)
    let created = 0
    const client = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      createWorker: () => pathFake.worker,
      createScanWorker: () => {
        created++
        return created === 1 ? firstScan.worker : secondScan.worker
      }
    })
    const snapshot = snapshotWith(0, 0, [[5, 64, 5, DIAMOND_ORE]])
    client.chunkLoad(snapshot)
    const pending = client.scan({
      filter: [{ block: 'diamond_ore', stateIds: [DIAMOND_ORE.stateId] }],
      max: 10,
      alreadyKnown: [],
      blacklist: [],
      dropped: [],
      context: makeScanContextSnapshot()
    })
    await waitFor(() => firstScan.posted.some(m => m.type === 'scan'))
    firstScan.emitEvent('exit', 2)
    await expect(pending).rejects.toThrow('scan worker exited with code 2')

    const outcome = await client.scan({
      filter: [{ block: 'diamond_ore', stateIds: [DIAMOND_ORE.stateId] }],
      max: 10,
      alreadyKnown: [],
      blacklist: [],
      dropped: [],
      context: makeScanContextSnapshot()
    })
    expect(created).toBe(2)
    expect(outcome.locations).toEqual([new BlockPos(5, 64, 5)])
    expect(secondScan.posted[0]!.type).toBe('chunkLoad')
    expect(secondScanState.mirror.hasChunk(0, 0)).toBe(true)
    await client.terminate()
  })

  it('ignores stale scan results and rejects pending scans on terminate', async () => {
    const scanState = makeWorkerState([])
    const scanFake = makeFakePathWorker(scanState, { runScan: false })
    const client = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      createWorker: () => makeFakePathWorker(makeWorkerState([])).worker,
      createScanWorker: () => scanFake.worker
    })
    const pending = client.scan({
      filter: [],
      max: 1,
      alreadyKnown: [],
      blacklist: [],
      dropped: [],
      context: makeScanContextSnapshot()
    })
    await waitFor(() => scanFake.posted.some(m => m.type === 'scan'))
    const message = scanFake.posted.find(m => m.type === 'scan') as ScanRequestMessage
    scanFake.emit({ type: 'scanResult', id: message.id + 123, locations: [[1, 2, 3]], dropped: [] } satisfies WorkerToMainMessage)
    scanFake.emit({ type: 'scanResult', id: message.id, locations: [[1, 2, 3]], dropped: [[4, 5, 6]] })
    await expect(pending).resolves.toEqual({
      locations: [new BlockPos(1, 2, 3)],
      dropped: [new BlockPos(4, 5, 6)]
    })

    const pending2 = client.scan({
      filter: [],
      max: 1,
      alreadyKnown: [],
      blacklist: [],
      dropped: [],
      context: makeScanContextSnapshot()
    })
    await client.terminate()
    await expect(pending2).rejects.toThrow('terminated')
  })

  it('propagates cache chunk and region evictions to both workers and drops replay state', async () => {
    const pathState = makeWorkerState([])
    const scanState = makeWorkerState([])
    const pathFake = makeFakePathWorker(pathState)
    const scanFake = makeFakePathWorker(scanState)
    const client = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      createWorker: () => pathFake.worker,
      createScanWorker: () => scanFake.worker
    })
    const msg0 = cacheMessageFor(0, 0, [[5, 64, 5, CHEST]])
    const msgRegion1 = cacheMessageFor(32, 0, [[5, 64, 3, CHEST]])
    client.cacheChunk(msg0)
    client.cacheChunk(msgRegion1)
    const filter = [{ block: 'chest', stateIds: [CHEST.stateId] }]
    const scanRequest: PathScanRequest = {
      filter,
      max: 64,
      alreadyKnown: [],
      blacklist: [],
      dropped: [],
      context: makeScanContextSnapshot()
    }
    expect((await client.scan(scanRequest)).locations).toEqual([
      new BlockPos(5, 64, 5),
      new BlockPos(517, 64, 3)
    ])
    expect(pathState.cachedWorld.chunkCount).toBe(2)
    expect(scanState.cachedWorld.chunkCount).toBe(2)

    client.cacheChunkEvict(0, 0)
    expect(pathState.cachedWorld.chunkCount).toBe(1)
    expect(scanState.cachedWorld.chunkCount).toBe(1)
    expect((await client.scan(scanRequest)).locations).toEqual([new BlockPos(517, 64, 3)])

    client.cacheChunk(msg0)
    expect(pathState.cachedWorld.chunkCount).toBe(2)
    client.cacheRegionEvict(0, 0)
    expect(pathState.cachedWorld.chunkCount).toBe(1)
    expect(scanState.cachedWorld.chunkCount).toBe(1)
    expect((await client.scan(scanRequest)).locations).toEqual([new BlockPos(517, 64, 3)])

    client.cacheRegionEvict(1, 0)
    expect(pathState.cachedWorld.chunkCount).toBe(0)
    expect(scanState.cachedWorld.chunkCount).toBe(0)
    expect(scanState.cachedWorld.regionCount).toBe(0)
    expect((await client.scan(scanRequest)).locations).toEqual([])
    await client.terminate()

    // Eviction before the lazy scan worker exists drops replay state too.
    const replayScanState = makeWorkerState([])
    const replayScan = makeFakePathWorker(replayScanState)
    const replayClient = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      createWorker: () => makeFakePathWorker(makeWorkerState([])).worker,
      createScanWorker: () => replayScan.worker
    })
    replayClient.cacheChunk(cacheMessageFor(0, 0, [[5, 64, 5, CHEST]]))
    replayClient.cacheChunkEvict(0, 0)
    replayClient.cacheChunk(cacheMessageFor(1, 0, [[5, 64, 5, CHEST]]))
    replayClient.cacheRegionEvict(0, 0)
    expect((await replayClient.scan(scanRequest)).locations).toEqual([])
    expect(replayScanState.cachedWorld.chunkCount).toBe(0)
    await replayClient.terminate()
  })

  it('queues live updates and evictions during async replay and applies them before the scan', async () => {
    const pathState = makeWorkerState([])
    const scanState = makeWorkerState([])
    const pathFake = makeFakePathWorker(pathState)
    const scanFake = makeFakePathWorker(scanState)
    const client = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      createWorker: () => pathFake.worker,
      createScanWorker: () => scanFake.worker
    })
    // More than one replay batch forces several ticks before scanReady, exercising the live queue.
    for (let i = 0; i < 12; i++) {
      client.chunkLoad(snapshotWith(i, 0, []))
    }
    client.cacheChunk(cacheMessageFor(0, 0, [[5, 64, 5, CHEST]]))
    const pending = client.scan({
      filter: [{ block: 'diamond_ore', stateIds: [DIAMOND_ORE.stateId] }],
      max: 64,
      alreadyKnown: [],
      blacklist: [],
      dropped: [],
      context: makeScanContextSnapshot()
    })
    // Yield once so the worker exists and replay is in flight; these updates must be queued in order.
    await new Promise(resolve => setImmediate(resolve))
    client.blockUpdate(5, 64, 5, DIAMOND_ORE.stateId)
    client.chunkLoad(snapshotWith(20, 0, [[2, 64, 2, DIAMOND_ORE]]))
    client.chunkUnload(1, 0)
    const outcome = await pending
    expect(outcome.locations).toEqual([
      new BlockPos(5, 64, 5),
      new BlockPos(20 * 16 + 2, 64, 2)
    ])
    expect(scanState.mirror.hasChunk(1, 0)).toBe(false)
    expect(scanState.mirror.hasChunk(20, 0)).toBe(true)
    await client.terminate()

    // Eviction queued while replaying still removes the replayed cache chunk before the scan runs.
    const replayScanState = makeWorkerState([])
    const replayScan = makeFakePathWorker(replayScanState)
    const evictClient = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      createWorker: () => makeFakePathWorker(makeWorkerState([])).worker,
      createScanWorker: () => replayScan.worker
    })
    for (let i = 0; i < 12; i++) {
      evictClient.chunkLoad(snapshotWith(i, 0, []))
    }
    evictClient.cacheChunk(cacheMessageFor(0, 0, [[5, 64, 5, CHEST]]))
    const evictPending = evictClient.scan({
      filter: [{ block: 'chest', stateIds: [CHEST.stateId] }],
      max: 64,
      alreadyKnown: [],
      blacklist: [],
      dropped: [],
      context: makeScanContextSnapshot()
    })
    await new Promise(resolve => setImmediate(resolve))
    evictClient.cacheChunkEvict(0, 0)
    expect((await evictPending).locations).toEqual([])
    expect(replayScanState.cachedWorld.chunkCount).toBe(0)
    await evictClient.terminate()
  })

  it('returns immediately from scan() and defers scan-worker creation and replay off the caller stack', async () => {
    const pathFake = makeFakePathWorker(makeWorkerState([]))
    const scanState = makeWorkerState([])
    const scanFake = makeFakePathWorker(scanState)
    let created = 0
    const client = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      createWorker: () => pathFake.worker,
      createScanWorker: () => {
        created++
        return scanFake.worker
      }
    })
    for (let i = 0; i < 20; i++) client.chunkLoad(snapshotWith(i, 0, [[5, 64, 5, DIAMOND_ORE]]))
    const pending = client.scan({
      filter: [{ block: 'diamond_ore', stateIds: [DIAMOND_ORE.stateId] }],
      max: 64,
      alreadyKnown: [],
      blacklist: [],
      dropped: [],
      context: makeScanContextSnapshot()
    })
    // Nothing was created or posted to the scan worker on the caller's stack.
    expect(created).toBe(0)
    expect(scanFake.posted).toHaveLength(0)
    const outcome = await pending
    expect(created).toBe(1)
    expect(outcome.locations.length).toBeGreaterThan(0)
    expect(scanFake.posted.some(m => m.type === 'scan')).toBe(true)
    await client.terminate()
  })

  it('rejects scans after terminate without creating a new worker', async () => {
    const scanState = makeWorkerState([])
    const scanFake = makeFakePathWorker(scanState)
    let created = 0
    const client = new PathWorkerClient({
      minY: FLAT_MIN_Y,
      height: FLAT_HEIGHT,
      dimension: FLAT_DIMENSION,
      createWorker: () => makeFakePathWorker(makeWorkerState([])).worker,
      createScanWorker: () => {
        created++
        return scanFake.worker
      }
    })
    await client.terminate()
    await expect(client.scan({
      filter: [],
      max: 1,
      alreadyKnown: [],
      blacklist: [],
      dropped: [],
      context: makeScanContextSnapshot()
    })).rejects.toThrow('path worker client terminated')
    expect(created).toBe(0)
  })
})

function makeScanContextSnapshot (): PathScanRequest['context'] {
  const settings = new Settings()
  return {
    settings: {},
    player: {
      effects: [],
      attributes: {},
      inventory: {
        items: Array.from({ length: 36 }, () => ({ type: 0, name: 'air', count: 0 })),
        selected: 0,
        offhand: []
      },
      creative: false,
      foodLevel: 20,
      position: [0.5, 64, 0.5],
      equipment: {}
    },
    worldBorder: { minX: -1000, maxX: 1000, minZ: -1000, maxZ: 1000 },
    minY: FLAT_MIN_Y,
    maxY: FLAT_MIN_Y + FLAT_HEIGHT - 1,
    dimensionName: 'overworld'
  }
}
