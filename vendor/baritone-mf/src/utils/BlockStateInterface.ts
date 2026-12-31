// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/BlockStateInterface.java

import { BlockState } from './BlockState'
import { BlockPos } from '../api/utils/BlockPos'
import type { BlockDef } from './BlockState'
import type { IPlayerContext } from '../api/utils/IPlayerContext'
import type { IWorldData } from '../api/cache/IWorldData'
import type { ICachedRegion } from '../api/cache/ICachedRegion'
import type { LoadedChunkSource } from './WorldView'
import type { WorldBorderLike } from '../api/utils/WorldBorderLike'
import { BetterWorldBorder } from './BetterWorldBorder'

const AIR = BlockState.fromStateId(0)
// Mirrors upstream's 1 << CACHE_BITS (64k entries) memo while a search has claimed it.
const CACHE_LIMIT = 65536

export interface BlockStateInterfaceOptions {
  /** When false, reads only the cached 2-bit world (upstream `pathThroughCachedOnly`). */
  useTheRealWorld?: boolean
  /** Upstream BlockStateInterface#worldBorder; defaults to the vanilla world border. */
  worldBorder?: WorldBorderLike
}

export const VANILLA_DEFAULT_WORLD_BORDER: WorldBorderLike = {
  getMinX: () => -29_999_984,
  getMaxX: () => 29_999_984,
  getMinZ: () => -29_999_984,
  getMaxZ: () => 29_999_984
}

export class BlockStateInterface {
  readonly minY: number
  readonly maxY: number
  readonly height: number
  readonly worldBorder: BetterWorldBorder
  private readonly loaded: LoadedChunkSource
  private readonly worldData: IWorldData | null
  private readonly useTheRealWorld: boolean
  private prevRegion: ICachedRegion | null = null
  private cache: Map<bigint, BlockState> | null = null

  constructor (loaded: LoadedChunkSource, worldData: IWorldData | null = null, options: BlockStateInterfaceOptions = {}) {
    this.loaded = loaded
    this.worldData = worldData
    this.useTheRealWorld = options.useTheRealWorld ?? true
    this.worldBorder = new BetterWorldBorder(options.worldBorder ?? VANILLA_DEFAULT_WORLD_BORDER)
    this.minY = loaded.minY
    this.height = loaded.height
    this.maxY = this.minY + this.height - 1
  }

  /** Start memoizing block lookups for the current search (upstream claimCache). */
  claimCache (): void {
    if (this.cache === null) {
      this.cache = new Map()
    }
  }

  releaseCache (): void {
    this.cache = null
  }

  get0 (x: number, y: number, z: number): BlockState {
    if (y < this.minY || y > this.maxY) {
      return AIR
    }
    const cache = this.cache
    if (cache !== null) {
      const key = BlockPos.asLong(x, y, z)
      const hit = cache.get(key)
      if (hit !== undefined) {
        return hit
      }
      const state = this.getUncached(x, y, z)
      if (cache.size < CACHE_LIMIT) {
        cache.set(key, state)
      }
      return state
    }
    return this.getUncached(x, y, z)
  }

  get0Pos (pos: BlockPos): BlockState {
    return this.get0(pos.x, pos.y, pos.z)
  }

  protected getUncached (x: number, y: number, z: number): BlockState {
    if (this.useTheRealWorld) {
      const state = this.loaded.getState(x, y, z)
      if (state !== null) {
        return state
      }
    }
    const region = this.getRegion(x >> 9, z >> 9)
    if (region === null) {
      return AIR
    }
    const state = region.getBlock(x & 511, y, z & 511)
    return state ?? AIR
  }

  worldContainsLoadedChunk (blockX: number, blockZ: number): boolean {
    return this.loaded.hasChunk(blockX >> 4, blockZ >> 4)
  }

  isLoaded (x: number, z: number): boolean {
    if (this.loaded.hasChunk(x >> 4, z >> 4)) {
      return true
    }
    const region = this.getRegion(x >> 9, z >> 9)
    return region !== null && region.isCached(x & 511, z & 511)
  }

  private getRegion (regionX: number, regionZ: number): ICachedRegion | null {
    const prev = this.prevRegion
    if (prev !== null && prev.getX() === regionX && prev.getZ() === regionZ) {
      return prev
    }
    if (this.worldData === null) {
      return null
    }
    const region = this.worldData.getCachedWorld().getRegion(regionX, regionZ)
    if (region !== null) {
      this.prevRegion = region
    }
    return region
  }

  /** Fresh interface over the player's current world (upstream `new BlockStateInterface(ctx)`). */
  static get (ctx: IPlayerContext, pos: BlockPos): BlockState {
    return new BlockStateInterface(ctx.world(), ctx.worldData(), {
      useTheRealWorld: !(ctx.settings?.().pathThroughCachedOnly?.value ?? false),
      worldBorder: ctx.world().getWorldBorder?.()
    }).get0(pos.x, pos.y, pos.z)
  }

  static getBlock (ctx: IPlayerContext, pos: BlockPos): BlockDef {
    return BlockStateInterface.get(ctx, pos).getBlock()
  }
}
