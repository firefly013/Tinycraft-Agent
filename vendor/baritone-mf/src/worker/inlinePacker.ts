// Deterministic inline packer for unit tests and non-worker callers that explicitly select it.
// Production Baritone/CachedWorld uses PackerClient + packerWorker by default.

import { ChunkPacker } from '../cache/ChunkPacker'
import { chunkToCacheMessage } from './cacheSerialize'
import type { CachedWorldPacker } from '../cache/CachedWorld'
import type { DimensionInfo } from '../cache/DimensionInfo'
import type { Settings } from '../api/Settings'
import type { CacheChunkMessage } from './protocol'
import type { ChunkSnapshot } from '../utils/WorldView'

export class InlineChunkPacker implements CachedWorldPacker {
  constructor (
    private readonly dimension: DimensionInfo,
    private readonly settings?: Settings
  ) {}

  pack (snapshot: ChunkSnapshot): CacheChunkMessage {
    return chunkToCacheMessage(ChunkPacker.packChunk(snapshot, this.dimension, this.settings))
  }

  terminate (): void {}
}
