// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/BaritoneProcessHelper.java

import type { IBaritone } from '../api/IBaritone'
import type { IPlayerContext } from '../api/utils/IPlayerContext'
import { DEFAULT_PRIORITY, type IBaritoneProcess } from '../api/process/IBaritoneProcess'

/**
 * Base class for Baritone processes: holds the baritone and player context, and supplies the
 * upstream interface defaults (isTemporary -> false, priority -> DEFAULT_PRIORITY, displayName).
 */
export abstract class BaritoneProcessHelper implements IBaritoneProcess {
  protected readonly baritone: IBaritone
  protected readonly ctx: IPlayerContext

  constructor (baritone: IBaritone) {
    this.baritone = baritone
    this.ctx = baritone.getPlayerContext()
  }

  abstract isActive(): boolean

  abstract onTick(calcFailed: boolean, isSafeToCancel: boolean): ReturnType<IBaritoneProcess['onTick']>

  isTemporary (): boolean {
    return false
  }

  abstract onLostControl(): void

  priority (): number {
    return DEFAULT_PRIORITY
  }

  displayName (): string {
    if (!this.isActive()) {
      // Upstream guards against HUD code calling displayName for an inactive process for one tick
      // too long, when fields the name relies on have become null.
      return 'INACTIVE'
    }
    return this.displayName0()
  }

  abstract displayName0(): string

  protected logDirect (message: string): void {
    this.baritone.logDirect(message)
  }

  protected logNotification (message: string, error: boolean = false): void {
    this.baritone.logNotification(message, error)
  }

  protected logDebug (message: string): void {
    this.baritone.logDebug(message)
  }
}
