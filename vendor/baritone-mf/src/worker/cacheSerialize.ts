// Serialize a packed CachedChunk for the path worker world mirror.

import { BitSet, CachedChunk } from '../cache/CachedChunk'
import { BlockPos } from '../api/utils/BlockPos'
import { BlockState } from '../utils/BlockState'
import type { CacheChunkMessage } from './protocol'

export function chunkToCacheMessage (chunk: CachedChunk): CacheChunkMessage {
  const overview = chunk.getOverview()
  const overviewStateIds = new Uint16Array(overview.length)
  for (let i = 0; i < overview.length; i++) {
    const state = overview[i]
    if (state !== undefined) {
      overviewStateIds[i] = state.stateId
    }
  }
  const special: [string, [number, number, number][]][] = []
  for (const [name, positions] of chunk.getRelativeBlocks().entries()) {
    special.push([name, positions.map(p => [p.x, p.y, p.z] as [number, number, number])])
  }
  return {
    type: 'cacheChunk',
    x: chunk.x,
    z: chunk.z,
    height: chunk.height,
    bytes: chunk.toByteArray(),
    overviewStateIds,
    special,
    cacheTimestamp: chunk.cacheTimestamp
  }
}

export function cacheMessageToChunk (message: CacheChunkMessage): CachedChunk {
  const overview = Array.from(message.overviewStateIds, stateId => BlockState.fromStateId(stateId))
  const specialBlockLocations = new Map<string, BlockPos[]>()
  for (const [name, coords] of message.special) {
    specialBlockLocations.set(name, coords.map(([x, y, z]) => new BlockPos(x, y, z)))
  }
  return new CachedChunk(
    message.x,
    message.z,
    message.height,
    BitSet.valueOf(message.bytes),
    overview,
    specialBlockLocations,
    message.cacheTimestamp
  )
}
