// Ported from Baritone (LGPL-3.0): src/main/java/baritone/cache/FasterWorldScanner.java
//
// Upstream walks Minecraft paletted chunk sections directly. This port scans a ChunkSnapshot
// (Uint16Array state ids, layout ((y-minY)*256)+(z*16)+x) captured through
// worldScannerHelpers.captureLoadedChunk (WorldLike#getChunk when the adapter provides fast
// column snapshots, else a getState fallback for test fakes): chunks are visited in the
// upstream spiral order, sections in the upstream player-section-outward order, and within a
// section the storage order (y, z, x) matches PalettedContainer's bit-storage index;
// single-value (all-same) sections use the upstream x, y, z iteration order and all-air
// sections are skipped. The yLevelThreshold parameter is ignored by FasterWorldScanner
// upstream as well.

import { BlockPos } from '../api/utils/BlockPos'
import type { IWorldScanner, ChunkPos } from '../api/cache/IWorldScanner'
import type { IPlayerContext } from '../api/utils/IPlayerContext'
import type { ChunkSnapshot } from '../utils/WorldView'
import type { WorldScanFilter } from './worldScannerHelpers'
import {
  captureLoadedChunk,
  isAirStateId,
  repackLoadedChunks
} from './worldScannerHelpers'

const SECTION_SIZE = 16 * 16 * 16
const DEFAULT_REPACK_RANGE = 40

export class FasterWorldScanner implements IWorldScanner {
  static readonly INSTANCE = new FasterWorldScanner()

  private constructor () {}

  scanChunkRadius (
    ctx: IPlayerContext,
    filter: WorldScanFilter,
    max: number,
    _yLevelThreshold: number,
    maxSearchRadius: number
  ): BlockPos[] {
    if (maxSearchRadius < 0) {
      throw new Error('chunkRange must be >= 0')
    }
    const feet = ctx.playerFeet()
    const chunkPositions = FasterWorldScanner.getChunkRange(feet.x >> 4, feet.z >> 4, maxSearchRadius)
    return this.scanChunksInternal(ctx, filter, chunkPositions, max)
  }

  scanChunk (
    ctx: IPlayerContext,
    filter: WorldScanFilter,
    pos: ChunkPos,
    max: number,
    _yLevelThreshold: number
  ): BlockPos[] {
    const blocks = this.scanChunkInternal(ctx, filter, pos, max)
    return max >= 0 && blocks.length > max ? blocks.slice(0, max) : blocks
  }

  repack (ctx: IPlayerContext): number
  repack (ctx: IPlayerContext, range: number): number
  repack (ctx: IPlayerContext, range: number = DEFAULT_REPACK_RANGE): number {
    return repackLoadedChunks(ctx, range)
  }

  // ordered in a way that the closest blocks are generally first
  static getChunkRange (centerX: number, centerZ: number, chunkRadius: number): ChunkPos[] {
    const chunks: ChunkPos[] = []
    // spiral out
    chunks.push({ x: centerX, z: centerZ })
    for (let i = 1; i < chunkRadius; i++) {
      for (let j = 0; j <= i; j++) {
        chunks.push({ x: centerX - j, z: centerZ - i })
        if (j !== 0) {
          chunks.push({ x: centerX + j, z: centerZ - i })
          chunks.push({ x: centerX - j, z: centerZ + i })
        }
        chunks.push({ x: centerX + j, z: centerZ + i })
        if (j !== i) {
          chunks.push({ x: centerX - i, z: centerZ - j })
          chunks.push({ x: centerX + i, z: centerZ - j })
          if (j !== 0) {
            chunks.push({ x: centerX - i, z: centerZ + j })
            chunks.push({ x: centerX + i, z: centerZ + j })
          }
        }
      }
    }
    return chunks
  }

  private scanChunksInternal (
    ctx: IPlayerContext,
    lookup: WorldScanFilter,
    chunkPositions: readonly ChunkPos[],
    maxBlocks: number
  ): BlockPos[] {
    const result: BlockPos[] = []
    for (const pos of chunkPositions) {
      if (maxBlocks >= 0 && result.length >= maxBlocks) {
        break
      }
      const found = this.scanChunkInternal(ctx, lookup, pos, maxBlocks)
      for (const blockPos of found) {
        if (maxBlocks >= 0 && result.length >= maxBlocks) {
          break
        }
        result.push(blockPos)
      }
    }
    return result
  }

  // max < 0 means no limit
  private scanChunkInternal (
    ctx: IPlayerContext,
    lookup: WorldScanFilter,
    pos: ChunkPos,
    max: number
  ): BlockPos[] {
    const snapshot = captureLoadedChunk(ctx.world(), pos.x, pos.z)
    if (snapshot === null) {
      return []
    }
    const chunkX = pos.x << 4
    const chunkZ = pos.z << 4
    const playerSectionY = (ctx.playerFeet().y - snapshot.minY) >> 4
    const maxBlocks = max < 0 ? Number.POSITIVE_INFINITY : max
    return this.collectChunkSections(lookup, snapshot, chunkX, chunkZ, playerSectionY, maxBlocks)
  }

  private collectChunkSections (
    lookup: WorldScanFilter,
    snapshot: ChunkSnapshot,
    chunkX: number,
    chunkZ: number,
    playerSection: number,
    max: number
  ): BlockPos[] {
    const blocks: BlockPos[] = []
    const sections = Math.floor(snapshot.height / 16)
    let i = playerSection - 1
    let j = playerSection
    for (; (i >= 0 || j < sections) && blocks.length < max; ++j, --i) {
      if (j >= 0 && j < sections) {
        this.visitSection(lookup, snapshot, chunkX, j, chunkZ, blocks, max)
      }
      if (i >= 0 && i < sections && blocks.length < max) {
        this.visitSection(lookup, snapshot, chunkX, i, chunkZ, blocks, max)
      }
    }
    return blocks
  }

  private visitSection (
    lookup: WorldScanFilter,
    snapshot: ChunkSnapshot,
    chunkX: number,
    sectionIndex: number,
    chunkZ: number,
    blocks: BlockPos[],
    max: number
  ): void {
    const states = snapshot.states
    const base = sectionIndex * SECTION_SIZE
    const end = Math.min(base + SECTION_SIZE, states.length)
    if (base >= end) {
      return
    }
    const sectionY = snapshot.minY + sectionIndex * 16
    let firstStateId = states[base]!
    let allSame = true
    let allAir = true
    for (let idx = base; idx < end; idx++) {
      const stateId = states[idx]!
      if (stateId !== firstStateId) {
        allSame = false
      }
      if (allAir && !isAirStateId(stateId)) {
        allAir = false
      }
    }
    if (allAir) {
      return
    }

    if (allSame) {
      // single-value palette doesn't have any data
      if (lookup.hasStateId(firstStateId)) {
        // this is 4k hits, but collectChunkSections's max keeps us from returning more than anyone will look at
        for (let x = 0; x < 16; x++) {
          for (let y = 0; y < 16; y++) {
            for (let z = 0; z < 16; z++) {
              if (blocks.length >= max) {
                return
              }
              blocks.push(new BlockPos(chunkX + x, sectionY + y, chunkZ + z))
            }
          }
        }
      }
      return
    }

    const count = end - base
    for (let idx = 0; idx < count; idx++) {
      const stateId = states[base + idx]!
      if (!lookup.hasStateId(stateId)) {
        continue
      }
      if (blocks.length >= max) {
        return
      }
      const x = idx & 15
      const z = (idx >> 4) & 15
      const y = idx >> 8
      blocks.push(new BlockPos(chunkX + x, sectionY + y, chunkZ + z))
    }
  }
}
