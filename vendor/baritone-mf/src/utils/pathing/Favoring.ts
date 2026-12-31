// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/pathing/Favoring.java
//
// Adaptations:
// - Upstream has a second constructor (IPlayerContext, IPath, CalculationContext) applying
//   Avoidance.create(ctx). It is ported as an overload taking (ctx, previous, context, settings?);
//   settings default to ctx.settings?.() and then context.baritone.settings() (upstream reads
//   static Baritone.settings()), with an explicit 4th argument overriding both.
// - Long2DoubleOpenHashMap#defaultReturnValue(1.0D) is represented by Map<bigint, number>;
//   calculate() returns map.get(hash) ?? 1.0 and Avoidance#applySpherical reads missing cells as 1.0
//   before multiplying, matching fastutil's default return value.
// - Debug logging goes through the optional context.baritone.logDebug hook (upstream Helper.HELPER).

import type { IPath } from '../../api/pathing/calc/IPath'
import type { IPlayerContext } from '../../api/utils/IPlayerContext'
import type { Settings } from '../../api/Settings'
import type { CalculationContext } from '../../pathing/movement/CalculationContext'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import { Avoidance } from './Avoidance'

/** Structural subset of CalculationContext used by Favoring. */
export interface FavoringContext {
  backtrackCostFavoringCoefficient: number
  /** Optional upstream Helper.HELPER hooks; CalculationContext.baritone provides them. */
  baritone?: {
    logDebug(message: string): void
    settings?(): Settings
  }
}

export class Favoring {
  private readonly favorings = new Map<bigint, number>()

  constructor(previous: IPath | null, context: FavoringContext) // create one just from previous path, no mob avoidances
  constructor(
    ctx: IPlayerContext,
    previous: IPath | null,
    context: CalculationContext | FavoringContext,
    settings?: Settings
  )
  constructor(
    ctxOrPrevious: IPlayerContext | IPath | null,
    previousOrContext: IPath | null | FavoringContext,
    context?: CalculationContext | FavoringContext,
    settings?: Settings
  ) {
    if (context === undefined) {
      this.applyPreviousPath(ctxOrPrevious as IPath | null, previousOrContext as FavoringContext)
      return
    }
    const ctx = ctxOrPrevious as IPlayerContext
    this.applyPreviousPath(previousOrContext as IPath | null, context)
    for (const avoid of Avoidance.create(ctx, settings, context)) {
      avoid.applySpherical(this.favorings)
    }
    context.baritone?.logDebug('Favoring size: ' + this.favorings.size)
  }

  private applyPreviousPath (previous: IPath | null, context: FavoringContext): void {
    const coeff = context.backtrackCostFavoringCoefficient
    if (coeff !== 1 && previous !== null) {
      for (const pos of previous.positions()) {
        this.favorings.set(BetterBlockPos.longHash(pos), coeff)
      }
    }
  }

  isEmpty (): boolean {
    return this.favorings.size === 0
  }

  calculate (hash: bigint): number {
    return this.favorings.get(hash) ?? 1.0
  }
}
