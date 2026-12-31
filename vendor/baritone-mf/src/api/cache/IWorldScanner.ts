// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/cache/IWorldScanner.java
//
// TS adaptations:
// - Block/List<Block> convenience overloads collapse into BlockOptionalMetaLookup parameters.
// - net.minecraft.world.level.ChunkPos is represented by the structural ChunkPos { x, z }.

import type { BlockPos } from '../utils/BlockPos'
import type { BlockOptionalMetaLookup } from '../utils/BlockOptionalMetaLookup'
import type { IPlayerContext } from '../utils/IPlayerContext'

export interface ChunkPos {
  readonly x: number
  readonly z: number
}

/**
 * @author Brady
 * @since 10/6/2018
 */
export interface IWorldScanner {
  /**
   * Scans the world, up to the specified max chunk radius, for the specified blocks.
   *
   * @param ctx             The {@link IPlayerContext} containing player and world info that the scan is based upon
   * @param filter          The blocks to scan for
   * @param max             The maximum number of blocks to scan before cutoff
   * @param yLevelThreshold If a block is found within this Y level, the current result will be returned, if the value
   *                        is negative, then this condition doesn't apply.
   * @param maxSearchRadius The maximum chunk search radius
   * @return The matching block positions
   */
  scanChunkRadius(ctx: IPlayerContext, filter: BlockOptionalMetaLookup, max: number, yLevelThreshold: number, maxSearchRadius: number): BlockPos[]

  /**
   * Scans a single chunk for the specified blocks.
   *
   * @param ctx             The {@link IPlayerContext} containing player and world info that the scan is based upon
   * @param filter          The blocks to scan for
   * @param pos             The position of the target chunk
   * @param max             The maximum number of blocks to scan before cutoff
   * @param yLevelThreshold If a block is found within this Y level, the current result will be returned, if the value
   *                        is negative, then this condition doesn't apply.
   * @return The matching block positions
   */
  scanChunk(ctx: IPlayerContext, filter: BlockOptionalMetaLookup, pos: ChunkPos, max: number, yLevelThreshold: number): BlockPos[]

  /**
   * Overload of {@link #repack(IPlayerContext, int)} where the value of the {@code range} parameter is {@code 40}.
   *
   * @param ctx The player, describing the origin
   * @return The amount of chunks successfully queued for repacking
   */
  repack(ctx: IPlayerContext): number

  /**
   * Queues the chunks in a square formation around the specified player, using the specified
   * range, which represents 1/2 the square's dimensions, where the player is in the center.
   *
   * @param ctx   The player, describing the origin
   * @param range The range to repack
   * @return The amount of chunks successfully queued for repacking
   */
  repack(ctx: IPlayerContext, range: number): number
}
