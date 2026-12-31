// Main-thread client for the elytra nether pathfinder worker.

import { Worker } from 'node:worker_threads'
import { resolveWorkerEntry } from '../../worker/resolve'
import { Dimension } from './pathfinder/NetherPathfinder'
import type {
  ElytraWorkerInitData,
  ElytraWorkerToMainMessage,
  MainToElytraWorkerMessage,
  PathFindResultMessage
} from './elytraProtocol'

export interface ElytraWorkerLike {
  postMessage(value: unknown, transferList?: readonly ArrayBuffer[]): void
  on(event: 'message', listener: (value: unknown) => void): this | unknown
  on(event: 'error', listener: (err: Error) => void): this | unknown
  on(event: 'exit', listener: (code: number) => void): this | unknown
  terminate(): Promise<number> | unknown
}

export interface ElytraWorkerClientOptions {
  seed: number | bigint
  cacheDir: string | null
  dimension: Dimension
  maxHeight: number
  minY: number
  createWorker?: (data: ElytraWorkerInitData) => ElytraWorkerLike
  onRegionLoaded?: (regionX: number, regionZ: number) => void
  onChunkGenerated?: (chunkX: number, chunkZ: number, bytes: Uint8Array) => void
}

function defaultCreateWorker (data: ElytraWorkerInitData): ElytraWorkerLike {
  return new Worker(resolveWorkerEntry('elytraWorker'), { workerData: data }) as unknown as ElytraWorkerLike
}

export interface PathFindRequest {
  x1: number
  y1: number
  z1: number
  x2: number
  y2: number
  z2: number
  atLeastX4: boolean
  refine: boolean
  failTimeoutInMillis: number
  defaultAirElseGenerate: boolean
  fakeChunkCost: number
}

export class ElytraWorkerClient {
  readonly cancelBuffer: SharedArrayBuffer
  readonly cancelFlag: Int32Array
  private readonly init: Omit<ElytraWorkerInitData, 'cancelBuffer'>
  private readonly createWorker: (data: ElytraWorkerInitData) => ElytraWorkerLike
  private readonly onRegionLoaded?: (regionX: number, regionZ: number) => void
  private readonly onChunkGenerated?: (chunkX: number, chunkZ: number, bytes: Uint8Array) => void
  private worker: ElytraWorkerLike | null = null
  private nextId = 1
  private terminated = false
  private readonly pending = new Map<number, {
    resolve: (result: PathFindResultMessage) => void
    reject: (error: Error) => void
  }>()

  constructor (options: ElytraWorkerClientOptions) {
    this.cancelBuffer = new SharedArrayBuffer(4)
    this.cancelFlag = new Int32Array(this.cancelBuffer)
    this.init = {
      seed: options.seed,
      cacheDir: options.cacheDir,
      dimension: options.dimension,
      maxHeight: options.maxHeight,
      minY: options.minY
    }
    this.createWorker = options.createWorker ?? defaultCreateWorker
    this.onRegionLoaded = options.onRegionLoaded
    this.onChunkGenerated = options.onChunkGenerated
  }

  private ensureWorker (): ElytraWorkerLike {
    if (this.worker !== null) {
      return this.worker
    }
    if (this.terminated) {
      throw new Error('elytra worker client terminated')
    }
    const worker = this.createWorker({
      ...this.init,
      cancelBuffer: this.cancelBuffer
    })
    worker.on('message', (raw: unknown) => {
      this.handleMessage(raw as ElytraWorkerToMainMessage)
    })
    worker.on('error', (error: Error) => {
      if (this.worker === worker) {
        this.worker = null
      }
      this.failAll(error)
    })
    worker.on('exit', (code: number) => {
      if (this.worker === worker) {
        this.worker = null
      }
      if (!this.terminated) {
        this.failAll(new Error(`elytra worker exited with code ${code}`))
      }
    })
    this.worker = worker
    return worker
  }

  private handleMessage (message: ElytraWorkerToMainMessage): void {
    switch (message.type) {
      case 'regionLoaded':
        this.onRegionLoaded?.(message.regionX, message.regionZ)
        return
      case 'chunkGenerated':
        this.onChunkGenerated?.(message.chunkX, message.chunkZ, message.bytes)
        return
      case 'pathFindResult': {
        const pending = this.pending.get(message.id)
        if (pending === undefined) {
          return
        }
        this.pending.delete(message.id)
        pending.resolve(message)
        return
      }
      default:
        throw new Error(`Unknown elytra worker message: ${String((message as { type?: unknown }).type)}`)
    }
  }

  private failAll (error: Error): void {
    for (const entry of this.pending.values()) {
      entry.reject(error)
    }
    this.pending.clear()
  }

  private post (message: MainToElytraWorkerMessage, transferList?: ArrayBuffer[]): void {
    const worker = this.ensureWorker()
    if (transferList !== undefined && transferList.length > 0) {
      worker.postMessage(message, transferList)
    } else {
      worker.postMessage(message)
    }
  }

  postChunkPacked (chunkX: number, chunkZ: number, bytes: Uint8Array): void {
    this.post({ type: 'chunkPacked', chunkX, chunkZ, bytes }, [bytes.buffer as ArrayBuffer])
  }

  postBlockUpdate (chunkX: number, chunkZ: number, x: number, y: number, z: number, solid: boolean): void {
    this.post({ type: 'blockUpdate', chunkX, chunkZ, x, y, z, solid })
  }

  postCacheCull (chunkX: number, chunkZ: number, maxDistanceBlocks: number): void {
    this.post({ type: 'cacheCull', chunkX, chunkZ, maxDistanceBlocks })
  }

  pathFind (request: PathFindRequest): Promise<PathFindResultMessage> {
    const id = this.nextId++
    const message: MainToElytraWorkerMessage = {
      type: 'pathFind',
      id,
      ...request
    }
    return new Promise<PathFindResultMessage>((resolve, reject) => {
      // Register before posting so a synchronous test worker cannot race the result handler.
      this.pending.set(id, { resolve, reject })
      try {
        this.post(message)
      } catch (error) {
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  /** Set the shared cancel flag; a running or next search stops and returns null. */
  cancel (): boolean {
    return Atomics.exchange(this.cancelFlag, 0, 1) !== 0
  }

  async terminate (): Promise<void> {
    this.terminated = true
    Atomics.exchange(this.cancelFlag, 0, 1)
    const worker = this.worker
    this.worker = null
    this.failAll(new Error('elytra worker client terminated'))
    if (worker !== null) {
      await worker.terminate()
    }
  }
}
