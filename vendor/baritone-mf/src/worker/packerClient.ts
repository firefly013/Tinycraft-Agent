// Main-thread client for the packer worker.

import { Worker } from 'node:worker_threads'
import { resolveWorkerEntry } from './resolve'
import { snapshotSettings } from './settingsSnapshot'
import type { Settings } from '../api/Settings'
import type { DimensionInfo } from '../cache/DimensionInfo'
import type { ChunkSnapshot } from '../utils/WorldView'
import type { CacheChunkMessage, PackerWorkerResponse } from './protocol'

export interface PackerWorkerLike {
  postMessage(value: unknown): void
  on(event: 'message', listener: (value: unknown) => void): this | unknown
  on(event: 'error', listener: (err: Error) => void): this | unknown
  on(event: 'exit', listener: (code: number) => void): this | unknown
  terminate(): Promise<number> | unknown
}

function defaultCreateWorker (dimension: DimensionInfo): PackerWorkerLike {
  return new Worker(resolveWorkerEntry('packerWorker'), {
    workerData: { dimension }
  }) as unknown as PackerWorkerLike
}

export class PackerClient {
  private readonly dimension: DimensionInfo
  private readonly createWorker: (dimension: DimensionInfo) => PackerWorkerLike
  private readonly settings: Settings | undefined
  private worker: PackerWorkerLike | null = null
  private terminated = false
  private nextId = 1
  private readonly pending = new Map<number, {
    resolve: (message: CacheChunkMessage) => void
    reject: (error: Error) => void
  }>()

  constructor (
    dimension: DimensionInfo,
    createWorker: (dimension: DimensionInfo) => PackerWorkerLike = defaultCreateWorker,
    settings?: Settings
  ) {
    this.dimension = dimension
    this.createWorker = createWorker
    this.settings = settings
  }

  private ensureWorker (): PackerWorkerLike {
    if (this.worker !== null) {
      return this.worker
    }
    const worker = this.createWorker(this.dimension)
    worker.on('message', (raw: unknown) => {
      const message = raw as PackerWorkerResponse
      const entry = this.pending.get(message.id)
      if (entry === undefined) {
        return
      }
      this.pending.delete(message.id)
      if (message.type === 'packed') {
        entry.resolve(message.message)
      } else {
        entry.reject(new Error(message.error))
      }
    })
    worker.on('error', (error: Error) => {
      this.failAll(error)
    })
    worker.on('exit', (code: number) => {
      if (this.pending.size > 0) {
        this.failAll(new Error(`packer worker exited with code ${code}`))
      }
      this.worker = null
    })
    this.worker = worker
    return worker
  }

  private failAll (error: Error): void {
    for (const entry of this.pending.values()) {
      entry.reject(error)
    }
    this.pending.clear()
  }

  pack (snapshot: ChunkSnapshot): Promise<CacheChunkMessage> {
    if (this.terminated) {
      return Promise.reject(new Error('packer client terminated'))
    }
    const worker = this.ensureWorker()
    const id = this.nextId++
    return new Promise<CacheChunkMessage>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      worker.postMessage({
        type: 'pack',
        id,
        snapshot,
        ...(this.settings === undefined ? {} : { settings: snapshotSettings(this.settings) })
      })
    })
  }

  async terminate (): Promise<void> {
    this.terminated = true
    const worker = this.worker
    this.worker = null
    if (worker !== null) {
      await worker.terminate()
    }
    this.failAll(new Error('packer client terminated'))
  }
}
