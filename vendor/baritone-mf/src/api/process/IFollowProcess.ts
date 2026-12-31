// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/process/IFollowProcess.java

import type { EntityLike } from '../utils/EntityLike'
import type { ItemLike } from '../utils/PlayerLike'
import type { IBaritoneProcess } from './IBaritoneProcess'

export type EntityPredicate = (entity: EntityLike) => boolean
export type ItemPredicate = (stack: ItemLike) => boolean

export interface IFollowProcess extends IBaritoneProcess {
  /**
   * Set the follow target to any entities matching this predicate
   *
   * @param filter the predicate
   */
  follow(filter: EntityPredicate): void

  /**
   * Try to pick up any items matching this predicate
   *
   * @param filter the predicate
   */
  pickup(filter: ItemPredicate): void

  /**
   * @return The entities that are currently being followed. null if not currently following, empty if nothing matches the predicate
   */
  following(): EntityLike[] | null

  currentFilter(): EntityPredicate | null

  /**
   * Cancels the follow behavior, this will clear the current follow target.
   */
  cancel(): void
}
