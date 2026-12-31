// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/IInputOverrideHandler.java

import type { IBehavior } from '../behavior/IBehavior'
import type { Input } from './input/Input'

export interface IInputOverrideHandler extends IBehavior {
  isInputForcedDown(input: Input): boolean
  setInputForceState(input: Input, forced: boolean): void
  clearAllKeys(): void
  /** Concrete InputOverrideHandler exposes this; used by PathExecutor#cancel. */
  getBlockBreakHelper?(): { stopBreakingBlock(): void }
}
