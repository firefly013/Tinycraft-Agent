// Message protocol between the main thread and the elytra pathfinder worker.

import type { Dimension } from './pathfinder/NetherPathfinder'

export type BlockTuple = [number, number, number]

export interface ElytraWorkerInitData {
  seed: number | bigint
  cacheDir: string | null
  dimension: Dimension
  maxHeight: number
  minY: number
  /** Shared 4-byte cancellation flag; Atomics.store 1 from the main thread. */
  cancelBuffer: SharedArrayBuffer
}

export interface ChunkPackedMessage {
  type: 'chunkPacked'
  chunkX: number
  chunkZ: number
  /** 12288 bytes from Chunk#toBytes(). */
  bytes: Uint8Array
}

export interface BlockUpdateMessage {
  type: 'blockUpdate'
  chunkX: number
  chunkZ: number
  /** Chunk-relative x and z, y relative to minY. */
  x: number
  y: number
  z: number
  solid: boolean
}

export interface CacheCullMessage {
  type: 'cacheCull'
  chunkX: number
  chunkZ: number
  maxDistanceBlocks: number
}

export interface PathFindMessage {
  type: 'pathFind'
  id: number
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

export interface RegionLoadedMessage {
  type: 'regionLoaded'
  regionX: number
  regionZ: number
}

export interface ChunkGeneratedMessage {
  type: 'chunkGenerated'
  chunkX: number
  chunkZ: number
  bytes: Uint8Array
}

export interface PathFindResultMessage {
  type: 'pathFindResult'
  id: number
  segment: {
    finished: boolean
    blocks: BlockTuple[]
  } | null
  error?: string
}

export type MainToElytraWorkerMessage =
  | ChunkPackedMessage
  | BlockUpdateMessage
  | CacheCullMessage
  | PathFindMessage

export type ElytraWorkerToMainMessage =
  | PathFindResultMessage
  | RegionLoadedMessage
  | ChunkGeneratedMessage
