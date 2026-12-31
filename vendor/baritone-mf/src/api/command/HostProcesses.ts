// Ported from Baritone (LGPL-3.0): the process surfaces called by phase-2 commands.
//
// These mirror the upstream baritone.api.process interfaces method-for-method using the
// headless port's entity/item/block types. The concrete Phase 2B processes satisfy them
// structurally, so the command host can return them directly for Task 18 wiring.

import type { BlockOptionalMetaLookup } from '../utils/BlockOptionalMetaLookup'
import type { BlockPos } from '../utils/BlockPos'
import type { EntityLike } from '../utils/EntityLike'
import type { ItemLike } from '../utils/PlayerLike'

export type EntityFilter = (entity: EntityLike) => boolean
export type ItemFilter = (stack: ItemLike) => boolean

/** Mirrors baritone.api.process.IMineProcess. */
export interface HostMineProcess {
  mine(quantity: number, filter: BlockOptionalMetaLookup): void
  mineByName(quantity: number, ...blocks: string[]): void
  cancel(): void
}

/** Mirrors baritone.api.process.IFollowProcess. */
export interface HostFollowProcess {
  follow(filter: EntityFilter): void
  pickup(filter: ItemFilter): void
  following(): EntityLike[] | null
  currentFilter(): EntityFilter | null
  cancel(): void
}

/** Mirrors baritone.api.process.IFarmProcess. */
export interface HostFarmProcess {
  farm(range: number, pos: BlockPos | null): void
}

/** Mirrors baritone.api.process.IExploreProcess. */
export interface HostExploreProcess {
  explore(centerX: number, centerZ: number): void
  applyJsonFilter(path: string, invert: boolean): void
}
