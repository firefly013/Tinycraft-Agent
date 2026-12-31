// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/process/IBaritoneProcess.java

import type { PathingCommand } from './PathingCommand'

export const DEFAULT_PRIORITY = -1

export interface IBaritoneProcess {
  isActive(): boolean
  onTick(calcFailed: boolean, isSafeToCancel: boolean): PathingCommand | null
  isTemporary(): boolean
  onLostControl(): void
  priority(): number
  displayName(): string
  displayName0(): string
}
