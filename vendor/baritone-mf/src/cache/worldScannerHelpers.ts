// Shared helpers for WorldScanner and FasterWorldScanner.
//
// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/WorldScanner.java
// and src/main/java/baritone/cache/FasterWorldScanner.java (repack).
//
// Adaptation: upstream queueForPacking takes a live LevelChunk; this port's ICachedWorld takes
// a ChunkSnapshot. captureLoadedChunk() uses WorldLike#getChunk when the adapter can capture
// directly (MineflayerWorldView does), otherwise builds the snapshot from hasChunk/getState over
// the world's vertical range. A chunk is skipped when every state in its snapshot is air, matching
// LevelChunk#isEmpty(); WorldScanner additionally skips all-air sections in its fused scan pass
// (LevelChunkSection#hasOnlyAir).

import { BlockState } from '../utils/BlockState'
import type { BlockDef } from '../utils/BlockState'
import type { IPlayerContext } from '../api/utils/IPlayerContext'
import type { WorldLike } from '../api/utils/WorldLike'
import type { ChunkSnapshot } from '../utils/WorldView'

/** Minimal lookup surface shared by BlockOptionalMetaLookup and worker-side scan filters. */
export interface WorldScanFilter {
  blocks(): readonly { getBlock(): BlockDef }[]
  hasStateId(stateId: number): boolean
}

const AIR_STATE_IDS: ReadonlySet<number> = new Set([
  BlockState.fromName('air').stateId,
  BlockState.fromName('cave_air').stateId,
  BlockState.fromName('void_air').stateId
])

export function isAirStateId (stateId: number): boolean {
  return AIR_STATE_IDS.has(stateId)
}

export function isChunkSnapshotEmpty (snapshot: ChunkSnapshot): boolean {
  const states = snapshot.states
  for (let i = 0; i < states.length; i++) {
    if (!AIR_STATE_IDS.has(states[i]!)) {
      return false
    }
  }
  return true
}

export function captureLoadedChunk (world: WorldLike, chunkX: number, chunkZ: number): ChunkSnapshot | null {
  if (!world.hasChunk(chunkX, chunkZ)) {
    return null
  }
  if (typeof world.getChunk === 'function') {
    return world.getChunk(chunkX, chunkZ) ?? null
  }
  const minY = world.minY
  const height = world.height
  const states = new Uint16Array(256 * height)
  const baseX = chunkX << 4
  const baseZ = chunkZ << 4
  let index = 0
  for (let y = 0; y < height; y++) {
    const worldY = minY + y
    for (let z = 0; z < 16; z++) {
      for (let x = 0; x < 16; x++) {
        const state = world.getState(baseX + x, worldY, baseZ + z)
        states[index++] = state === null ? 0 : state.stateId & 0xffff
      }
    }
  }
  return { chunkX, chunkZ, minY, height, states }
}

export function repackLoadedChunks (ctx: IPlayerContext, range: number): number {
  const world = ctx.world()
  const cachedWorld = ctx.worldData().getCachedWorld()
  const playerPos = ctx.playerFeet()
  const playerChunkX = playerPos.x >> 4
  const playerChunkZ = playerPos.z >> 4

  const minX = playerChunkX - range
  const minZ = playerChunkZ - range
  const maxX = playerChunkX + range
  const maxZ = playerChunkZ + range

  let queued = 0
  for (let x = minX; x <= maxX; x++) {
    for (let z = minZ; z <= maxZ; z++) {
      const snapshot = captureLoadedChunk(world, x, z)
      if (snapshot !== null && !isChunkSnapshotEmpty(snapshot)) {
        queued++
        cachedWorld.queueForPacking(snapshot)
      }
    }
  }
  return queued
}
