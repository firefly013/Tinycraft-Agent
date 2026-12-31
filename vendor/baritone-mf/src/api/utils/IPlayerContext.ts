// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/IPlayerContext.java

import { Vec3 } from 'vec3'
import { BetterBlockPos } from './BetterBlockPos'
import { Rotation } from './Rotation'
import { type BlockHitResult, HitResultType, type HitResult } from './HitResult'
import type { PlayerLike } from './PlayerLike'
import type { EntityLike } from './EntityLike'
import type { WorldLike } from './WorldLike'
import type { IPlayerController } from './IPlayerController'
import type { IWorldData } from '../cache/IWorldData'
import type { BlockPos } from './BlockPos'
import type { Settings } from '../Settings'
import type { IAimProcessor } from '../behavior/look/IAimProcessor'

export abstract class IPlayerContext {
  abstract player(): PlayerLike

  abstract playerController(): IPlayerController

  abstract world(): WorldLike

  abstract worldData(): IWorldData

  abstract objectMouseOver(): HitResult | null

  abstract viewerPos(): BetterBlockPos

  /** Entities visible to the player (upstream world().entitiesForRendering()). */
  abstract entities(): Iterable<EntityLike>

  /** Optional per-bot settings accessor (upstream uses the static BaritoneAPI settings). */
  settings?(): Settings

  /** Optional adapter hook for Minecraft#getCurrentServer().ip (used by ElytraCommand's 2b2t detection). */
  currentServerIp?(): string | null

  /** Optional aim processor accessor used by RotationUtils (wired to LookBehavior in the adapters). */
  aimProcessor?(): IAimProcessor

  entitiesStream (): Iterable<EntityLike> {
    return this.entities()
  }

  playerFeet (): BetterBlockPos {
    // TODO find a better way to deal with soul sand!!!!!
    const feet = new BetterBlockPos(this.player().position().x, this.player().position().y + 0.1251, this.player().position().z)

    // Upstream guards against NPEs from world() being null on the client; keep the catch.
    try {
      if (this.world().getBlockState(feet).getName().endsWith('_slab')) {
        return feet.above()
      }
    } catch (ignored) {
      // intentional: see upstream catch (NullPointerException ignored)
    }

    return feet
  }

  playerFeetAsVec (): Vec3 {
    return this.player().position()
  }

  playerHead (): Vec3 {
    const p = this.player().position()
    return new Vec3(p.x, p.y + this.player().getEyeHeight(), p.z)
  }

  playerMotion (): Vec3 {
    return this.player().getDeltaMovement()
  }

  playerRotations (): Rotation {
    return new Rotation(this.player().getYRot(), this.player().getXRot())
  }

  getSelectedBlock (): BlockPos | null {
    const result = this.objectMouseOver()
    if (result !== null && result.getType() === HitResultType.BLOCK) {
      return (result as BlockHitResult).getBlockPos()
    }
    return null
  }

  isLookingAt (pos: BlockPos): boolean {
    const selected = this.getSelectedBlock()
    return selected !== null && selected.equals(pos)
  }
}
