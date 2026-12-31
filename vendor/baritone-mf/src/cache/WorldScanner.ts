// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/WorldScanner.java
//
// TS / world-view adaptations:
// - Upstream reads client LevelChunkSection paletted containers; this port scans a
//   ChunkSnapshot (Uint16Array state ids, layout ((y-minY)*256)+(z*16)+x) captured through
//   the shared captureLoadedChunk helper: sections are visited in upstream order (sorted by
//   distance from the player's section) and blocks in y/z/x loop order. Loaded all-air
//   chunks are skipped like LevelChunk#isEmpty(), and all-air sections are skipped per section
//   like LevelChunkSection#hasOnlyAir().
// - repack takes snapshots via the shared helper because ICachedWorld#queueForPacking accepts
//   ChunkSnapshot rather than the Minecraft LevelChunk.

import { BlockPos } from '../api/utils/BlockPos'
import type { IWorldScanner, ChunkPos } from '../api/cache/IWorldScanner'
import type { IPlayerContext } from '../api/utils/IPlayerContext'
import type { ChunkSnapshot } from '../utils/WorldView'
import type { WorldScanFilter } from './worldScannerHelpers'
import {
  captureLoadedChunk,
  isAirStateId,
  isChunkSnapshotEmpty,
  repackLoadedChunks
} from './worldScannerHelpers'

const DEFAULT_REPACK_RANGE = 40

function coordinateIterationOrder (sectionCount: number, playerSection: number): number[] {
  const order: number[] = []
  for (let y = 0; y < sectionCount; y++) {
    order.push(y)
  }
  order.sort((a, b) => {
    const diff = Math.abs(a - playerSection) - Math.abs(b - playerSection)
    return diff !== 0 ? diff : a - b
  })
  return order
}

export class WorldScanner implements IWorldScanner {
  static readonly INSTANCE = new WorldScanner()

  private constructor () {}

  scanChunkRadius (
    ctx: IPlayerContext,
    filter: WorldScanFilter,
    max: number,
    yLevelThreshold: number,
    maxSearchRadius: number
  ): BlockPos[] {
    const res: BlockPos[] = []

    if (filter.blocks().length === 0) {
      return res
    }
    const world = ctx.world()
    const feet = ctx.playerFeet()

    const maxSearchRadiusSq = maxSearchRadius * maxSearchRadius
    const playerChunkX = feet.x >> 4
    const playerChunkZ = feet.z >> 4
    const minY = world.minY
    const playerY = feet.y - minY

    const playerYBlockStateContainerIndex = playerY >> 4
    const sectionCount = Math.floor(world.height / 16)
    const order = coordinateIterationOrder(sectionCount, playerYBlockStateContainerIndex)

    let searchRadiusSq = 0
    let foundWithinY = false
    while (true) {
      let allUnloaded = true
      let foundChunks = false
      for (let xoff = -searchRadiusSq; xoff <= searchRadiusSq; xoff++) {
        for (let zoff = -searchRadiusSq; zoff <= searchRadiusSq; zoff++) {
          const distance = xoff * xoff + zoff * zoff
          if (distance !== searchRadiusSq) {
            continue
          }
          foundChunks = true
          const chunkX = xoff + playerChunkX
          const chunkZ = zoff + playerChunkZ
          if (!world.hasChunk(chunkX, chunkZ)) {
            continue
          }
          allUnloaded = false
          const snapshot = captureLoadedChunk(world, chunkX, chunkZ)
          if (snapshot === null || isChunkSnapshotEmpty(snapshot)) {
            continue
          }
          if (scanChunkInto(
            snapshot,
            chunkX << 4,
            chunkZ << 4,
            minY,
            filter,
            res,
            max,
            yLevelThreshold,
            playerY,
            order
          )) {
            foundWithinY = true
          }
        }
      }
      if ((allUnloaded && foundChunks) ||
        (res.length >= max &&
          (searchRadiusSq > maxSearchRadiusSq || (searchRadiusSq > 1 && foundWithinY)))
      ) {
        return res
      }
      searchRadiusSq++
    }
  }

  scanChunk (
    ctx: IPlayerContext,
    filter: WorldScanFilter,
    pos: ChunkPos,
    max: number,
    yLevelThreshold: number
  ): BlockPos[] {
    if (filter.blocks().length === 0) {
      return []
    }
    const world = ctx.world()
    const minY = world.minY
    const feet = ctx.playerFeet()
    const playerY = feet.y - minY

    const snapshot = captureLoadedChunk(world, pos.x, pos.z)
    if (snapshot === null || isChunkSnapshotEmpty(snapshot)) {
      return []
    }

    const res: BlockPos[] = []
    const sectionCount = Math.floor(world.height / 16)
    const order: number[] = []
    for (let i = 0; i < sectionCount; i++) {
      order.push(i)
    }
    scanChunkInto(
      snapshot,
      pos.x << 4,
      pos.z << 4,
      minY,
      filter,
      res,
      max,
      yLevelThreshold,
      playerY,
      order
    )
    return res
  }

  repack (ctx: IPlayerContext): number
  repack (ctx: IPlayerContext, range: number): number
  repack (ctx: IPlayerContext, range: number = DEFAULT_REPACK_RANGE): number {
    return repackLoadedChunks(ctx, range)
  }
}

function scanChunkInto (
  snapshot: ChunkSnapshot,
  chunkX: number,
  chunkZ: number,
  minY: number,
  filter: WorldScanFilter,
  result: BlockPos[],
  max: number,
  yLevelThreshold: number,
  playerY: number,
  coordinateIterationOrder: readonly number[]
): boolean {
  const states = snapshot.states
  let foundWithinY = false
  for (const y0 of coordinateIterationOrder) {
    const yReal = y0 << 4
    const sectionBase = y0 * 4096
    const sectionEnd = Math.min(sectionBase + 4096, states.length)
    if (sectionBase >= sectionEnd) {
      continue
    }
    // Fuse LevelChunkSection#hasOnlyAir with the section scan: iterate the section once in
    // storage (y,z,x) order and remember matching indices, then discard the whole section if it
    // is all air so filtering for air still skips all-air sections.
    let allAir = true
    const hits: number[] = []
    for (let local = 0; local < sectionEnd - sectionBase; local++) {
      const stateId = states[sectionBase + local]!
      if (!isAirStateId(stateId)) {
        allAir = false
      }
      if (filter.hasStateId(stateId)) {
        hits.push(local)
      }
    }
    if (allAir) {
      continue
    }
    for (const local of hits) {
      const y = yReal | (local >> 8)
      if (result.length >= max) {
        if (Math.abs(y - playerY) < yLevelThreshold) {
          foundWithinY = true
        } else if (foundWithinY) {
          // have found within Y in this chunk, so don't need to consider outside Y
          // TODO continue iteration to one more sorted Y coordinate block
          return true
        }
      }
      const x = local & 15
      const z = (local >> 4) & 15
      result.push(new BlockPos(chunkX + x, y + minY, chunkZ + z))
    }
  }
  return foundWithinY
}
