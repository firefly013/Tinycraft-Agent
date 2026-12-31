// Main-thread client for the path worker, mirroring the packer client pattern.
//
// One search is active at a time: calling search() while a previous promise is pending
// cancels that search through its shared flag and rejects the previous promise with a
// "superseded" error, then posts the new request. Cancellation of a running search goes
// through the per-request SharedArrayBuffer flag (the worker polls it inside the A* loop
// with Atomics.load); world updates posted during a search are processed by the worker
// only after the search returns (snapshot semantics).
//
// World scans run on a dedicated scan worker thread (same worker entry, lazy-created on the first
// scan with replayed world/cache state) so a long synchronous A* search in the path worker can
// never block or delay a scan.

import { Worker } from 'node:worker_threads'
import { resolveWorkerEntry } from './resolve'
import { BlockPos } from '../api/utils/BlockPos'
import type { Goal, GoalJSON } from '../api/pathing/goals/Goal'
import type { PathFailureReason } from '../api/utils/PathCalculationResult'
import type { DimensionInfo } from '../cache/DimensionInfo'
import type { ChunkSnapshot } from '../utils/WorldView'
import type { BlockOptionalMetaLookup } from '../api/utils/BlockOptionalMetaLookup'
import { serializeScanFilter } from './scanFilter'
import type {
  AvoidanceSnapshot,
  BlockCoord,
  CalculationContextSnapshot,
  CacheChunkMessage,
  MainToWorkerMessage,
  PathStepDescriptor,
  PathWorkerInitData,
  ScanFilterEntry,
  ScanRequestMessage,
  SearchRequestMessage,
  WorkerToMainMessage
} from './protocol'

export interface PathWorkerLike {
  postMessage(value: unknown): void
  on(event: 'message', listener: (value: unknown) => void): this | unknown
  on(event: 'error', listener: (err: Error) => void): this | unknown
  on(event: 'exit', listener: (code: number) => void): this | unknown
  terminate(): Promise<number> | unknown
}

export interface PathWorkerClientInit {
  minY: number
  height: number
  dimension: DimensionInfo
  workerSetupModule?: string
  createWorker?: (data: PathWorkerInitData) => PathWorkerLike
  /** Injectable worker factory for the dedicated scan thread (defaults to pathWorker entry). */
  createScanWorker?: (data: PathWorkerInitData) => PathWorkerLike
  /** Injectable worker factory for the dedicated read-only preflight thread. */
  createPreflightWorker?: (data: PathWorkerInitData) => PathWorkerLike
}

export interface PathSearchRequest {
  start: { x: number; y: number; z: number }
  /** Upstream createPathfinder realStart (player feet within 1 block at start Y); defaults to start. */
  realStart?: { x: number; y: number; z: number }
  goal: Goal
  context: CalculationContextSnapshot
  previousPath: { x: number; y: number; z: number }[] | null
  primaryTimeoutMS: number
  failureTimeoutMS: number
  /** Main-thread avoidance inputs for Favoring (spawners + entities). */
  avoidance?: AvoidanceSnapshot
}

export interface ScanPositionLike {
  x: number
  y: number
  z: number
}

/** Main-thread world scan request (filter may be a lookup or its serialized descriptor). */
export interface PathScanRequest {
  filter: BlockOptionalMetaLookup | readonly ScanFilterEntry[]
  max: number
  alreadyKnown: readonly ScanPositionLike[]
  blacklist: readonly ScanPositionLike[]
  dropped: readonly ScanPositionLike[]
  context: CalculationContextSnapshot
  /** Cache directory used by the scan worker to load uncached regions off-thread. */
  cacheDirectory?: string
  /** Constant breakCostMultiplierAt override (GetToBlockCalculationContext = 1). */
  breakCostMultiplier?: number
}

export interface PathScanOutcome {
  locations: BlockPos[]
  /** Dropped positions still valid after upstream prune mutation. */
  dropped: BlockPos[]
}

export interface SearchProgress {
  positions: BlockCoord[]
  steps: PathStepDescriptor[]
}

export interface PathSearchHandlers {
  onProgress?: (progress: SearchProgress) => void
}

export interface SearchOutcome {
  status: 'success' | 'failure' | 'cancelled' | 'exception'
  positions: BlockCoord[] | null
  steps: PathStepDescriptor[] | null
  numNodesConsidered: number
  /** Present on failure: 'exhausted' (proven no path) vs 'timeout' (search deadline). */
  failureReason?: PathFailureReason
  /** Present on success: final path position satisfies the goal. */
  reachedGoal?: boolean
  error?: string
}

export interface PathPreflightHandlers {
  /** Cancels the preflight search; the outcome resolves with status 'canceled'. */
  signal?: AbortSignal
  onProgress?: (progress: SearchProgress) => void
}

export interface PathPreflightOutcome {
  status: 'success' | 'noPath' | 'timeout' | 'canceled' | 'error'
  positions: BlockCoord[] | null
  steps: PathStepDescriptor[] | null
  numNodesConsidered: number
  /** True only when the search reached the goal (successful result type SUCCESS_TO_GOAL). */
  reachedGoal: boolean
  error?: string
}

export interface PreflightWorkerLike {
  preflight(request: PathSearchRequest, handlers?: PathPreflightHandlers): Promise<PathPreflightOutcome>
}

interface ActiveSearch {
  id: number
  cancelFlag: Int32Array
  onProgress?: (progress: SearchProgress) => void
  resolve: (outcome: SearchOutcome) => void
  reject: (error: Error) => void
}

interface PreflightTask {
  request: PathSearchRequest
  goalJSON: GoalJSON
  handlers: PathPreflightHandlers
  resolve: (outcome: PathPreflightOutcome) => void
  settled: boolean
  cancelFlag: Int32Array | null
  removeAbort: (() => void) | null
}

interface ActivePreflight {
  id: number
  cancelFlag: Int32Array
  task: PreflightTask
}

function defaultCreateWorker (data: PathWorkerInitData): PathWorkerLike {
  return new Worker(resolveWorkerEntry('pathWorker'), {
    workerData: data
  }) as unknown as PathWorkerLike
}

interface ReplayChunk {
  chunkX: number
  chunkZ: number
  minY: number
  height: number
  states: Uint16Array
  copied: boolean
}

function toCoord (pos: ScanPositionLike): BlockCoord {
  return [pos.x, pos.y, pos.z]
}

function buildSearchRequestMessage (
  id: number,
  request: PathSearchRequest,
  goalJSON: GoalJSON,
  dimension: DimensionInfo,
  cancelBuffer: SharedArrayBuffer
): SearchRequestMessage {
  return {
    type: 'search',
    id,
    start: [request.start.x, request.start.y, request.start.z],
    ...(request.realStart === undefined
      ? {}
      : { realStart: [request.realStart.x, request.realStart.y, request.realStart.z] as BlockCoord }),
    goal: goalJSON,
    context: request.context,
    previousPath: request.previousPath === null
      ? null
      : request.previousPath.map(p => [p.x, p.y, p.z]),
    primaryTimeoutMS: request.primaryTimeoutMS,
    failureTimeoutMS: request.failureTimeoutMS,
    dimension,
    ...(request.avoidance === undefined ? {} : { avoidance: request.avoidance }),
    cancelBuffer
  }
}

// Replay scheduling batches (not behavior limits): keeps each main-thread turn small while the
// scan worker's mirror catches up.
const SCAN_REPLAY_CHUNK_BATCH = 8
const SCAN_REPLAY_CACHE_BATCH = 64

interface ScanWaiter {
  resolve: (worker: PathWorkerLike) => void
  reject: (error: Error) => void
}

export class PathWorkerClient {
  private readonly minY: number
  private readonly height: number
  private readonly dimension: DimensionInfo
  private readonly workerSetupModule: string | undefined
  private readonly createWorker: (data: PathWorkerInitData) => PathWorkerLike
  private readonly createScanWorker: (data: PathWorkerInitData) => PathWorkerLike
  private readonly createPreflightWorker: (data: PathWorkerInitData) => PathWorkerLike
  private worker: PathWorkerLike | null = null
  private workerReady = false
  /**
   * Fatal worker startup/initialization failure (create threw, worker errored/exited before its
   * ready handshake, setup module import failed). Latched: no automatic respawn loop; only a new
   * PathWorkerClient (e.g. dimension switch) resets it.
   */
  private fatalError: string | null = null
  /**
   * Last recoverable worker error (error/exit after the worker had reported ready). Cleared when
   * the next worker reaches ready; a fresh worker is created on the next search.
   */
  private lastWorkerError: string | null = null
  private scanWorker: PathWorkerLike | null = null
  private scanReady = false
  private scanStarting: Promise<PathWorkerLike> | null = null
  private readonly scanWaiters: ScanWaiter[] = []
  /** Live scan-worker messages queued while its initial mirror replay is streaming. */
  private scanMessageQueue: MainToWorkerMessage[] = []
  private preflightWorker: PathWorkerLike | null = null
  private preflightReady = false
  private preflightStarting: Promise<PathWorkerLike> | null = null
  private readonly preflightWaiters: ScanWaiter[] = []
  private preflightMessageQueue: MainToWorkerMessage[] = []
  private activePreflight: ActivePreflight | null = null
  private readonly preflightQueue: PreflightTask[] = []
  private terminated = false
  private nextId = 1
  private nextScanId = 1
  private nextPreflightId = 1
  private active: ActiveSearch | null = null
  private readonly pendingScans = new Map<number, {
    resolve: (outcome: PathScanOutcome) => void
    reject: (error: Error) => void
    cacheDirectory?: string
  }>()
  /** Replay state for the lazily created scan worker (kept in sync with world updates). */
  private readonly replayChunks = new Map<string, ReplayChunk>()
  private readonly replayCacheChunks = new Map<string, CacheChunkMessage>()

  constructor (init: PathWorkerClientInit) {
    this.minY = init.minY
    this.height = init.height
    this.dimension = init.dimension
    this.workerSetupModule = init.workerSetupModule
    this.createWorker = init.createWorker ?? defaultCreateWorker
    this.createScanWorker = init.createScanWorker ?? init.createWorker ?? defaultCreateWorker
    this.createPreflightWorker = init.createPreflightWorker ?? init.createWorker ?? defaultCreateWorker
  }

  private initData (): PathWorkerInitData {
    return {
      minY: this.minY,
      height: this.height,
      dimension: this.dimension,
      ...(this.workerSetupModule === undefined ? {} : { workerSetupModule: this.workerSetupModule })
    }
  }

  private ensureWorker (): PathWorkerLike {
    if (this.fatalError !== null) {
      throw new Error(this.fatalError)
    }
    if (this.worker !== null) {
      return this.worker
    }
    const data = this.initData()
    let worker: PathWorkerLike
    try {
      worker = this.createWorker(data)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.fatalError = message
      throw new Error(message)
    }
    this.workerReady = false
    worker.on('message', (raw: unknown) => {
      if (this.worker !== worker) {
        return
      }
      this.handleMessage(raw as WorkerToMainMessage)
    })
    worker.on('error', (error: Error) => {
      this.onWorkerFailure(worker, error)
    })
    worker.on('exit', (code: number) => {
      if (this.worker !== worker) {
        return
      }
      this.onWorkerFailure(worker, new Error(`path worker exited with code ${code}`))
    })
    this.worker = worker
    return worker
  }

  /**
   * Handle a worker thread error/exit. Before the worker's ready handshake this is a fatal
   * initialization failure (latched so searches fail fast instead of respawning forever);
   * after ready it is recoverable — the worker is discarded and the next search creates a fresh
   * one, whose ready handshake clears lastWorkerError.
   */
  private onWorkerFailure (worker: PathWorkerLike, error: Error): void {
    if (this.terminated || this.worker !== worker) {
      return
    }
    const message = error.message !== '' ? error.message : 'path worker failed'
    const wasReady = this.workerReady
    this.worker = null
    this.workerReady = false
    if (wasReady) {
      this.lastWorkerError = message
    } else {
      this.fatalError = message
    }
    this.failActive(error)
  }

  /** Fatal worker initialization error, or null when healthy (latches until client replaced). */
  getFatalError (): string | null {
    return this.fatalError
  }

  /** Last recoverable post-ready worker error, or null (cleared once a new worker reports ready). */
  getLastWorkerError (): string | null {
    return this.lastWorkerError
  }

  private markWorkerReady (): void {
    this.workerReady = true
    this.lastWorkerError = null
  }

  private handleMessage (message: WorkerToMainMessage): void {
    if (message.type === 'ready') {
      this.markWorkerReady()
      return
    }
    if (message.type !== 'progress' && message.type !== 'result') {
      return
    }
    const active = this.active
    if (active === null || message.id !== active.id) {
      return
    }
    // Any valid search message proves the worker completed initialization (covers custom
    // createWorker factories that do not send the ready handshake).
    this.markWorkerReady()
    if (message.type === 'progress') {
      active.onProgress?.({ positions: message.positions, steps: message.steps })
      return
    }
    this.active = null
    const outcome: SearchOutcome = {
      status: message.status,
      positions: message.positions,
      steps: message.steps,
      numNodesConsidered: message.numNodesConsidered,
      ...(message.failureReason === undefined ? {} : { failureReason: message.failureReason }),
      ...(message.reachedGoal === undefined ? {} : { reachedGoal: message.reachedGoal }),
      ...(message.error === undefined ? {} : { error: message.error })
    }
    active.resolve(outcome)
  }

  private handleScanMessage (message: WorkerToMainMessage): void {
    if (message.type !== 'scanResult' && message.type !== 'scanError') {
      return
    }
    const entry = this.pendingScans.get(message.id)
    if (entry === undefined) {
      return
    }
    this.pendingScans.delete(message.id)
    if (message.type === 'scanError') {
      entry.reject(new Error(message.error))
      return
    }
    if (message.preloadedRegions !== undefined && message.preloadedRegions.length > 0 &&
      entry.cacheDirectory !== undefined && !this.terminated) {
      // Mirror the regions the scan worker read from disk into the path worker's cache mirror.
      const pathWorker = this.ensureWorker()
      for (const [regionX, regionZ] of message.preloadedRegions) {
        pathWorker.postMessage({
          type: 'cacheRegionLoad',
          regionX,
          regionZ,
          cacheDirectory: entry.cacheDirectory
        })
      }
    }
    entry.resolve({
      locations: message.locations.map(([x, y, z]) => new BlockPos(x, y, z)),
      dropped: message.dropped.map(([x, y, z]) => new BlockPos(x, y, z))
    })
  }

  private failPendingScans (error: Error): void {
    for (const entry of this.pendingScans.values()) {
      entry.reject(error)
    }
    this.pendingScans.clear()
  }

  private ensureScanWorker (): Promise<PathWorkerLike> {
    if (this.terminated) {
      return Promise.reject(new Error('path worker client terminated'))
    }
    if (this.scanWorker !== null && this.scanReady) {
      return Promise.resolve(this.scanWorker)
    }
    if (this.scanStarting !== null) {
      return this.scanStarting
    }
    this.scanStarting = new Promise<PathWorkerLike>((resolve, reject) => {
      this.scanWaiters.push({ resolve, reject })
      // Create and feed the scan worker off the caller's stack so scan() returns immediately
      // and the main tick thread is never blocked by replaying the world mirror.
      setImmediate(() => {
        this.beginScanWorker()
      })
    })
    return this.scanStarting
  }

  private beginScanWorker (): void {
    if (this.terminated) {
      this.failScanWaiters(new Error('path worker client terminated'))
      return
    }
    let worker: PathWorkerLike
    try {
      worker = this.createScanWorker(this.initData())
    } catch (error) {
      this.failScanWaiters(error instanceof Error ? error : new Error(String(error)))
      return
    }
    this.scanWorker = worker
    this.scanReady = false
    this.scanMessageQueue = []
    worker.on('message', (raw: unknown) => {
      this.handleScanMessage(raw as WorkerToMainMessage)
    })
    worker.on('error', (error: Error) => {
      this.onScanWorkerFailure(worker, error)
    })
    worker.on('exit', (code: number) => {
      if (this.scanWorker === worker) {
        const error = new Error(`scan worker exited with code ${code}`)
        this.onScanWorkerFailure(worker, error)
      }
    })
    this.streamReplayToScanWorker(worker)
  }

  private onScanWorkerFailure (worker: PathWorkerLike, error: Error): void {
    if (this.scanWorker !== worker) {
      return
    }
    this.scanWorker = null
    this.scanReady = false
    this.scanMessageQueue = []
    this.failPendingScans(error)
    this.failScanWaiters(error)
  }

  private settleScanWaiters (worker: PathWorkerLike): void {
    const waiters = this.scanWaiters.splice(0)
    this.scanStarting = null
    for (const waiter of waiters) {
      waiter.resolve(worker)
    }
  }

  private failScanWaiters (error: Error): void {
    const waiters = this.scanWaiters.splice(0)
    this.scanStarting = null
    for (const waiter of waiters) {
      waiter.reject(error)
    }
  }

  private streamReplayToMirrorWorker (
    worker: PathWorkerLike,
    isCurrent: () => boolean,
    queue: MainToWorkerMessage[],
    onDone: () => void
  ): void {
    const chunkKeys = [...this.replayChunks.keys()]
    const cacheKeys = [...this.replayCacheChunks.keys()]
    let chunkIndex = 0
    let cacheIndex = 0
    const step = (): void => {
      if (!isCurrent()) {
        return
      }
      if (chunkIndex < chunkKeys.length) {
        const end = Math.min(chunkIndex + SCAN_REPLAY_CHUNK_BATCH, chunkKeys.length)
        while (chunkIndex < end) {
          const key = chunkKeys[chunkIndex++]!
          const chunk = this.replayChunks.get(key)
          if (chunk !== undefined) {
            worker.postMessage({
              type: 'chunkLoad',
              chunkX: chunk.chunkX,
              chunkZ: chunk.chunkZ,
              minY: chunk.minY,
              height: chunk.height,
              states: chunk.states
            })
          }
        }
        setImmediate(step)
        return
      }
      if (cacheIndex < cacheKeys.length) {
        const end = Math.min(cacheIndex + SCAN_REPLAY_CACHE_BATCH, cacheKeys.length)
        while (cacheIndex < end) {
          const key = cacheKeys[cacheIndex++]!
          const cacheChunk = this.replayCacheChunks.get(key)
          if (cacheChunk !== undefined) {
            worker.postMessage(cacheChunk)
          }
        }
        setImmediate(step)
        return
      }
      // Replay done: flush live updates that arrived while replaying, in their original order.
      const queued = queue.splice(0)
      for (const message of queued) {
        worker.postMessage(message)
      }
      onDone()
    }
    if (chunkKeys.length === 0 && cacheKeys.length === 0) {
      step()
    } else {
      setImmediate(step)
    }
  }

  private streamReplayToScanWorker (worker: PathWorkerLike): void {
    this.streamReplayToMirrorWorker(
      worker,
      () => this.scanWorker === worker,
      this.scanMessageQueue,
      () => {
        this.scanReady = true
        this.settleScanWaiters(worker)
      }
    )
  }

  private forwardToScanWorker (message: MainToWorkerMessage): void {
    if (this.scanWorker === null) {
      return
    }
    if (!this.scanReady) {
      this.scanMessageQueue.push(message)
      return
    }
    this.scanWorker.postMessage(message)
  }

  private ensurePreflightWorker (): Promise<PathWorkerLike> {
    if (this.terminated) {
      return Promise.reject(new Error('path worker client terminated'))
    }
    if (this.preflightWorker !== null && this.preflightReady) {
      return Promise.resolve(this.preflightWorker)
    }
    if (this.preflightStarting !== null) {
      return this.preflightStarting
    }
    this.preflightStarting = new Promise<PathWorkerLike>((resolve, reject) => {
      this.preflightWaiters.push({ resolve, reject })
      setImmediate(() => {
        this.beginPreflightWorker()
      })
    })
    return this.preflightStarting
  }

  private beginPreflightWorker (): void {
    if (this.terminated) {
      this.failPreflightWaiters(new Error('path worker client terminated'))
      return
    }
    let worker: PathWorkerLike
    try {
      worker = this.createPreflightWorker(this.initData())
    } catch (error) {
      this.failPreflightWaiters(error instanceof Error ? error : new Error(String(error)))
      return
    }
    this.preflightWorker = worker
    this.preflightReady = false
    this.preflightMessageQueue = []
    worker.on('message', (raw: unknown) => {
      this.handlePreflightMessage(raw as WorkerToMainMessage)
    })
    worker.on('error', (error: Error) => {
      this.onPreflightWorkerFailure(worker, error)
    })
    worker.on('exit', (code: number) => {
      if (this.preflightWorker === worker) {
        this.onPreflightWorkerFailure(worker, new Error(`preflight worker exited with code ${code}`))
      }
    })
    this.streamReplayToMirrorWorker(
      worker,
      () => this.preflightWorker === worker,
      this.preflightMessageQueue,
      () => {
        this.preflightReady = true
        this.settlePreflightWaiters(worker)
      }
    )
  }

  private onPreflightWorkerFailure (worker: PathWorkerLike, error: Error): void {
    if (this.preflightWorker !== worker) {
      return
    }
    this.preflightWorker = null
    this.preflightReady = false
    this.preflightMessageQueue = []
    const active = this.activePreflight
    this.activePreflight = null
    if (active !== null) {
      this.settlePreflight(active.task, {
        status: 'error',
        positions: null,
        steps: null,
        numNodesConsidered: 0,
        reachedGoal: false,
        error: error.message
      })
    }
    this.failPreflightWaiters(error)
    if (this.preflightQueue.length > 0) {
      setImmediate(() => this.pumpPreflight())
    }
  }

  private settlePreflightWaiters (worker: PathWorkerLike): void {
    const waiters = this.preflightWaiters.splice(0)
    this.preflightStarting = null
    for (const waiter of waiters) {
      waiter.resolve(worker)
    }
  }

  private failPreflightWaiters (error: Error): void {
    const waiters = this.preflightWaiters.splice(0)
    this.preflightStarting = null
    for (const waiter of waiters) {
      waiter.reject(error)
    }
  }

  private forwardToPreflightWorker (message: MainToWorkerMessage): void {
    if (this.preflightWorker === null) {
      return
    }
    if (!this.preflightReady) {
      this.preflightMessageQueue.push(message)
      return
    }
    this.preflightWorker.postMessage(message)
  }

  private settlePreflight (task: PreflightTask, outcome: PathPreflightOutcome): void {
    if (task.settled) {
      return
    }
    task.settled = true
    if (task.removeAbort !== null) {
      task.removeAbort()
      task.removeAbort = null
    }
    task.resolve(outcome)
  }

  private pumpPreflight (): void {
    if (this.terminated || this.activePreflight !== null) {
      return
    }
    while (this.preflightQueue.length > 0) {
      const task = this.preflightQueue.shift()!
      if (task.settled) {
        continue
      }
      this.ensurePreflightWorker().then(
        worker => {
          if (task.settled) {
            this.pumpPreflight()
            return
          }
          if (this.terminated || this.preflightWorker !== worker) {
            this.settlePreflight(task, {
              status: 'error',
              positions: null,
              steps: null,
              numNodesConsidered: 0,
              reachedGoal: false,
              error: 'path worker client terminated'
            })
            this.pumpPreflight()
            return
          }
          this.startPreflightTask(worker, task)
        },
        (error: unknown) => {
          this.settlePreflight(task, {
            status: 'error',
            positions: null,
            steps: null,
            numNodesConsidered: 0,
            reachedGoal: false,
            error: error instanceof Error ? error.message : String(error)
          })
          this.pumpPreflight()
        }
      )
      return
    }
  }

  private startPreflightTask (worker: PathWorkerLike, task: PreflightTask): void {
    if (task.settled) {
      this.pumpPreflight()
      return
    }
    const id = this.nextPreflightId++
    const cancelBuffer = new SharedArrayBuffer(4)
    const cancelFlag = new Int32Array(cancelBuffer)
    task.cancelFlag = cancelFlag
    this.activePreflight = { id, cancelFlag, task }
    const message = buildSearchRequestMessage(id, task.request, task.goalJSON, this.dimension, cancelBuffer)
    try {
      worker.postMessage(message)
    } catch (error) {
      if (this.activePreflight !== null && this.activePreflight.task === task) {
        this.activePreflight = null
      }
      this.settlePreflight(task, {
        status: 'error',
        positions: null,
        steps: null,
        numNodesConsidered: 0,
        reachedGoal: false,
        error: error instanceof Error ? error.message : String(error)
      })
      this.pumpPreflight()
    }
  }

  private handlePreflightMessage (message: WorkerToMainMessage): void {
    if (message.type !== 'progress' && message.type !== 'result') {
      return
    }
    const active = this.activePreflight
    if (active === null || message.id !== active.id) {
      return
    }
    if (message.type === 'progress') {
      active.task.handlers.onProgress?.({ positions: message.positions, steps: message.steps })
      return
    }
    this.activePreflight = null
    let outcome: PathPreflightOutcome
    if (message.status === 'success') {
      outcome = {
        status: 'success',
        positions: message.positions,
        steps: message.steps,
        numNodesConsidered: message.numNodesConsidered,
        reachedGoal: message.reachedGoal === true
      }
    } else if (message.status === 'failure') {
      const timeout = message.failureReason === 'timeout'
      outcome = {
        status: timeout ? 'timeout' : 'noPath',
        positions: null,
        steps: null,
        numNodesConsidered: message.numNodesConsidered,
        reachedGoal: false
      }
    } else if (message.status === 'cancelled') {
      outcome = {
        status: 'canceled',
        positions: null,
        steps: null,
        numNodesConsidered: message.numNodesConsidered,
        reachedGoal: false
      }
    } else {
      outcome = {
        status: 'error',
        positions: null,
        steps: null,
        numNodesConsidered: message.numNodesConsidered,
        reachedGoal: false,
        error: message.error ?? 'unknown error'
      }
    }
    this.settlePreflight(active.task, outcome)
    this.pumpPreflight()
  }

  private failActive (error: Error): void {
    const active = this.active
    if (active === null) {
      return
    }
    this.active = null
    active.reject(error)
  }

  private postToPathWorker (message: MainToWorkerMessage): boolean {
    if (this.fatalError !== null) {
      return false
    }
    try {
      const worker = this.ensureWorker()
      worker.postMessage(message)
      return true
    } catch {
      // Fatal initialization error is latched in ensureWorker; world mirror updates are moot once
      // the path worker is unavailable, and must not throw into the main event hook.
      return false
    }
  }

  chunkLoad (snapshot: ChunkSnapshot): void {
    const message = {
      type: 'chunkLoad' as const,
      chunkX: snapshot.chunkX,
      chunkZ: snapshot.chunkZ,
      minY: snapshot.minY,
      height: snapshot.height,
      states: snapshot.states
    }
    if (!this.postToPathWorker(message)) {
      return
    }
    const key = `${snapshot.chunkX},${snapshot.chunkZ}`
    this.replayChunks.set(key, {
      chunkX: snapshot.chunkX,
      chunkZ: snapshot.chunkZ,
      minY: snapshot.minY,
      height: snapshot.height,
      states: snapshot.states,
      copied: false
    })
    this.forwardToScanWorker(message)
    this.forwardToPreflightWorker(message)
  }

  chunkUnload (chunkX: number, chunkZ: number): void {
    const message = { type: 'chunkUnload' as const, chunkX, chunkZ }
    if (!this.postToPathWorker(message)) {
      return
    }
    this.replayChunks.delete(`${chunkX},${chunkZ}`)
    this.forwardToScanWorker(message)
    this.forwardToPreflightWorker(message)
  }

  blockUpdate (x: number, y: number, z: number, stateId: number): void {
    const message = { type: 'blockUpdate' as const, x, y, z, stateId }
    if (!this.postToPathWorker(message)) {
      return
    }
    const chunk = this.replayChunks.get(`${x >> 4},${z >> 4}`)
    if (chunk !== undefined) {
      const ly = y - chunk.minY
      if (ly >= 0 && ly < chunk.height) {
        if (!chunk.copied) {
          chunk.states = new Uint16Array(chunk.states)
          chunk.copied = true
        }
        chunk.states[(ly * 256) + ((z & 15) * 16) + (x & 15)] = stateId
      }
    }
    this.forwardToScanWorker(message)
    this.forwardToPreflightWorker(message)
  }

  cacheChunk (message: CacheChunkMessage): void {
    if (!this.postToPathWorker(message)) {
      return
    }
    this.replayCacheChunks.set(`${message.x},${message.z}`, message)
    this.forwardToScanWorker(message)
    this.forwardToPreflightWorker(message)
  }

  /** Propagates a main CachedWorld chunk expiry to both workers and drops it from replay state. */
  cacheChunkEvict (chunkX: number, chunkZ: number): void {
    const message = { type: 'cacheChunkEvict' as const, chunkX, chunkZ }
    if (this.worker !== null) {
      this.worker.postMessage(message)
    }
    this.replayCacheChunks.delete(`${chunkX},${chunkZ}`)
    this.forwardToScanWorker(message)
    this.forwardToPreflightWorker(message)
  }

  /** Propagates a main CachedWorld region prune to both workers and drops it from replay state. */
  cacheRegionEvict (regionX: number, regionZ: number): void {
    const message = { type: 'cacheRegionEvict' as const, regionX, regionZ }
    if (this.worker !== null) {
      this.worker.postMessage(message)
    }
    for (const key of [...this.replayCacheChunks.keys()]) {
      const [xStr, zStr] = key.split(',')
      const x = Number(xStr)
      const z = Number(zStr)
      if ((x >> 5) === regionX && (z >> 5) === regionZ) {
        this.replayCacheChunks.delete(key)
      }
    }
    this.forwardToScanWorker(message)
    this.forwardToPreflightWorker(message)
  }

  /**
   * Run a world scan on the dedicated scan worker thread. Nothing is sent to the A* worker, so a
   * long synchronous path search cannot block or delay the scan. The scan worker is created and
   * fed asynchronously in batches; the returned promise waits for its mirror to catch up first.
   */
  async scan (request: PathScanRequest): Promise<PathScanOutcome> {
    if (this.terminated) {
      throw new Error('path worker client terminated')
    }
    const worker = await this.ensureScanWorker()
    if (this.terminated || this.scanWorker !== worker) {
      throw new Error('path worker client terminated')
    }
    const filter: ScanFilterEntry[] = Array.isArray(request.filter)
      ? request.filter.map(entry => ({ block: entry.block, stateIds: [...entry.stateIds] }))
      : serializeScanFilter(request.filter as BlockOptionalMetaLookup)
    const id = this.nextScanId++
    const message: ScanRequestMessage = {
      type: 'scan',
      id,
      filter,
      max: request.max,
      alreadyKnown: request.alreadyKnown.map(toCoord),
      blacklist: request.blacklist.map(toCoord),
      dropped: request.dropped.map(toCoord),
      context: request.context,
      dimension: this.dimension,
      ...(request.cacheDirectory === undefined ? {} : { cacheDirectory: request.cacheDirectory }),
      ...(request.breakCostMultiplier === undefined
        ? {}
        : { breakCostMultiplier: request.breakCostMultiplier })
    }
    return await new Promise<PathScanOutcome>((resolve, reject) => {
      this.pendingScans.set(id, {
        resolve,
        reject,
        ...(request.cacheDirectory === undefined ? {} : { cacheDirectory: request.cacheDirectory })
      })
      try {
        worker.postMessage(message)
      } catch (err) {
        this.pendingScans.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  /**
   * Read-only route preflight: runs A* on a dedicated replay worker using the same world mirror
   * snapshot semantics, without setting a goal, touching the main path search/process/input, or
   * mutating any current path. Returns success/noPath/timeout/canceled (plus error for engine
   * failures, never masquerading as noPath). Requests are serialized among themselves; an
   * AbortSignal cancels its request (queued or running) via the shared cancel flag.
   */
  preflight (request: PathSearchRequest, handlers: PathPreflightHandlers = {}): Promise<PathPreflightOutcome> {
    let goalJSON: GoalJSON
    try {
      goalJSON = request.goal.toJSON()
    } catch (error) {
      return Promise.resolve({
        status: 'error',
        positions: null,
        steps: null,
        numNodesConsidered: 0,
        reachedGoal: false,
        error: error instanceof Error ? error.message : String(error)
      })
    }
    return new Promise<PathPreflightOutcome>((resolve) => {
      const task: PreflightTask = {
        request,
        goalJSON,
        handlers,
        resolve,
        settled: false,
        cancelFlag: null,
        removeAbort: null
      }
      const signal = handlers.signal
      if (signal?.aborted) {
        this.settlePreflight(task, {
          status: 'canceled',
          positions: null,
          steps: null,
          numNodesConsidered: 0,
          reachedGoal: false
        })
        return
      }
      if (signal !== undefined) {
        const onAbort = (): void => {
          if (task.settled) {
            return
          }
          if (task.cancelFlag !== null) {
            Atomics.store(task.cancelFlag, 0, 1)
          }
          if (this.activePreflight !== null && this.activePreflight.task === task) {
            this.activePreflight = null
            this.pumpPreflight()
          } else {
            const index = this.preflightQueue.indexOf(task)
            if (index !== -1) {
              this.preflightQueue.splice(index, 1)
            }
          }
          this.settlePreflight(task, {
            status: 'canceled',
            positions: null,
            steps: null,
            numNodesConsidered: 0,
            reachedGoal: false
          })
        }
        signal.addEventListener('abort', onAbort, { once: true })
        task.removeAbort = () => {
          signal.removeEventListener('abort', onAbort)
        }
      }
      this.preflightQueue.push(task)
      this.pumpPreflight()
    })
  }

  async search (request: PathSearchRequest, handlers: PathSearchHandlers = {}): Promise<SearchOutcome> {
    // Serialize before touching any pending search so a bad goal doesn't disturb it.
    const goalJSON = request.goal.toJSON()
    if (this.fatalError !== null) {
      throw new Error(this.fatalError)
    }
    const worker = this.ensureWorker()

    const previous = this.active
    if (previous !== null) {
      this.active = null
      Atomics.store(previous.cancelFlag, 0, 1)
      previous.reject(new Error('Search superseded by a newer search request'))
    }

    const id = this.nextId++
    const cancelBuffer = new SharedArrayBuffer(4)
    const cancelFlag = new Int32Array(cancelBuffer)
    return await new Promise<SearchOutcome>((resolve, reject) => {
      const active: ActiveSearch = { id, cancelFlag, resolve, reject }
      if (handlers.onProgress !== undefined) {
        active.onProgress = handlers.onProgress
      }
      this.active = active
      const message = buildSearchRequestMessage(id, request, goalJSON, this.dimension, cancelBuffer)
      try {
        worker.postMessage(message)
      } catch (err) {
        if (this.active !== null && this.active.id === id) {
          this.active = null
        }
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  /** Cancel the active search by setting its shared flag (no-op when nothing is active). */
  cancel (): void {
    const active = this.active
    if (active !== null) {
      Atomics.store(active.cancelFlag, 0, 1)
    }
  }

  async terminate (): Promise<void> {
    this.terminated = true
    const worker = this.worker
    const scanWorker = this.scanWorker
    const preflightWorker = this.preflightWorker
    this.worker = null
    this.workerReady = false
    this.scanWorker = null
    this.scanReady = false
    this.scanMessageQueue = []
    this.preflightWorker = null
    this.preflightReady = false
    this.preflightMessageQueue = []
    const error = new Error('path worker client terminated')
    this.failActive(error)
    this.failPendingScans(error)
    this.failScanWaiters(error)
    this.failPreflightWaiters(error)
    const activePreflight = this.activePreflight
    this.activePreflight = null
    if (activePreflight !== null) {
      this.settlePreflight(activePreflight.task, {
        status: 'error',
        positions: null,
        steps: null,
        numNodesConsidered: 0,
        reachedGoal: false,
        error: error.message
      })
    }
    for (const task of this.preflightQueue.splice(0)) {
      this.settlePreflight(task, {
        status: 'error',
        positions: null,
        steps: null,
        numNodesConsidered: 0,
        reachedGoal: false,
        error: error.message
      })
    }
    this.replayChunks.clear()
    this.replayCacheChunks.clear()
    if (worker !== null) {
      await worker.terminate()
    }
    if (scanWorker !== null) {
      await scanWorker.terminate()
    }
    if (preflightWorker !== null) {
      await preflightWorker.terminate()
    }
  }
}
