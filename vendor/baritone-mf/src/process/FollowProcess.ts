// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/FollowProcess.java

import { BaritoneProcessHelper } from '../utils/BaritoneProcessHelper'
import type { IBaritone } from '../api/IBaritone'
import type { Goal } from '../api/pathing/goals/Goal'
import { GoalBlock } from '../api/pathing/goals/GoalBlock'
import { GoalComposite } from '../api/pathing/goals/GoalComposite'
import { GoalNear } from '../api/pathing/goals/GoalNear'
import { GoalXZ } from '../api/pathing/goals/GoalXZ'
import {
  type EntityPredicate,
  type IFollowProcess,
  type ItemPredicate
} from '../api/process/IFollowProcess'
import { PathingCommand } from '../api/process/PathingCommand'
import { PathingCommandType } from '../api/process/PathingCommandType'
import { BetterBlockPos } from '../api/utils/BetterBlockPos'
import type { BlockPos } from '../api/utils/BlockPos'
import type { EntityLike } from '../api/utils/EntityLike'
import {
  entityDistanceToSqr,
  entityEquals,
  entityIsAlive,
  entityItem
} from '../utils/EntityUtils'

function formatEntities (entities: EntityLike[] | null): string {
  if (entities === null) {
    return 'null'
  }
  return '[' + entities.map(entity => String(entity)).join(', ') + ']'
}

/**
 * Follow an entity
 *
 * @author leijurv
 */
export class FollowProcess extends BaritoneProcessHelper implements IFollowProcess {
  private filter: EntityPredicate | null = null
  private cache: EntityLike[] | null = null
  private into = false // walk straight into the target, regardless of settings

  constructor (baritone: IBaritone) {
    super(baritone)
  }

  onTick (_calcFailed: boolean, _isSafeToCancel: boolean): PathingCommand {
    this.scanWorld()
    const goals: Goal[] = (this.cache ?? []).map(following => this.towards(following))
    return new PathingCommand(new GoalComposite(goals), PathingCommandType.REVALIDATE_GOAL_AND_PATH)
  }

  private towards (following: EntityLike): Goal {
    let pos: BlockPos
    const settings = this.baritone.settings()
    if (settings.followOffsetDistance.value === 0 || this.into) {
      pos = following.blockPosition()
    } else {
      const g = GoalXZ.fromDirection(
        following.position,
        settings.followOffsetDirection.value,
        settings.followOffsetDistance.value
      )
      pos = new BetterBlockPos(g.getX(), following.position.y, g.getZ())
    }
    if (this.into) {
      return new GoalBlock(pos)
    }
    return new GoalNear(pos, settings.followRadius.value)
  }

  private followable (entity: EntityLike): boolean {
    if (entity === null || entity === undefined) {
      return false
    }
    if (!entityIsAlive(entity)) {
      return false
    }
    if (entityEquals(entity, this.ctx.player())) {
      return false
    }
    const maxDist = this.baritone.settings().followTargetMaxDistance.value
    if (maxDist !== 0 && entityDistanceToSqr(entity, this.ctx.player()) > maxDist * maxDist) {
      return false
    }
    // this used to also check that the entity is in ctx.entitiesStream(), which it is, because that's where
    // scanWorld got it from. for every entity, twice a tick. 2000 mobs in a farm = 8 million equals a tick
    return true
  }

  private scanWorld (): void {
    const filter = this.filter
    if (filter === null) {
      this.cache = []
      return
    }
    const result: EntityLike[] = []
    for (const entity of this.ctx.entitiesStream()) {
      if (!this.followable(entity)) {
        continue
      }
      if (!filter(entity)) {
        continue
      }
      if (result.some(existing => entityEquals(existing, entity))) {
        continue
      }
      result.push(entity)
    }
    this.cache = result
  }

  isActive (): boolean {
    if (this.filter === null) {
      return false
    }
    this.scanWorld()
    return this.cache !== null && this.cache.length > 0
  }

  onLostControl (): void {
    this.filter = null
    this.cache = null
  }

  displayName0 (): string {
    return 'Following ' + formatEntities(this.cache)
  }

  follow (filter: EntityPredicate): void {
    this.filter = filter
    this.into = false
  }

  pickup (filter: ItemPredicate): void {
    this.filter = entity => {
      const stack = entityItem(entity)
      if (stack === null) {
        return false
      }
      return filter(stack)
    }
    this.into = true
  }

  following (): EntityLike[] | null {
    return this.cache
  }

  currentFilter (): EntityPredicate | null {
    return this.filter
  }

  cancel (): void {
    this.onLostControl()
  }
}
