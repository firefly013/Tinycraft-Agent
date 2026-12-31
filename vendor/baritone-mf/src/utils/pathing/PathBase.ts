// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/pathing/PathBase.java

import { IPath } from '../../api/pathing/calc/IPath'
import { CutoffPath } from '../../pathing/path/CutoffPath'
import { BlockStateInterface } from '../BlockStateInterface'
import type { Goal } from '../../api/pathing/goals/Goal'
import type { Settings } from '../../api/Settings'
import type { WorldLike } from '../../api/utils/WorldLike'
import { goalIsInGoal } from '../../api/pathing/goals/goalSupport'

export abstract class PathBase extends IPath {
  /** Per-bot settings replacing upstream's static BaritoneAPI.getSettings(). */
  protected abstract settings(): Settings | null

  /** World view for world-aware goal checks when this path has one. */
  protected goalWorld(): WorldLike | null {
    return null
  }

  override cutoffAtLoadedChunks (bsi0: unknown): IPath {
    const settings = this.settings()
    if (settings === null || !settings.cutoffAtLoadBoundary.value) {
      return this
    }
    const bsi = bsi0 as BlockStateInterface
    const positions = this.positions()
    for (let i = 0; i < positions.length; i++) {
      const pos = positions[i]!
      if (!bsi.worldContainsLoadedChunk(pos.x, pos.z)) {
        return new CutoffPath(this, i)
      }
    }
    return this
  }

  override staticCutoff (destination: Goal): IPath {
    const settings = this.settings()
    if (settings === null) {
      return this
    }
    const min = settings.pathCutoffMinimumLength.value
    if (this.length() < min) {
      return this
    }
    if (destination === null ||
      goalIsInGoal(destination, this.getDest().x, this.getDest().y, this.getDest().z, this.goalWorld())) {
      return this
    }
    const factor = settings.pathCutoffFactor.value
    const newLength = Math.trunc((this.length() - min) * factor) + min - 1
    return new CutoffPath(this, newLength)
  }
}
