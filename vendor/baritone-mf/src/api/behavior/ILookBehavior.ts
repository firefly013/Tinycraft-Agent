// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/behavior/ILookBehavior.java

import type { Rotation } from '../utils/Rotation'
import type { IAimProcessor } from './look/IAimProcessor'
import type { IBehavior } from './IBehavior'

export interface ILookBehavior extends IBehavior {
  /**
   * Updates the current target to aim at the specified rotation on the next tick.
   * `blockInteract` should be true when a block interaction needs the rotation.
   */
  updateTarget(rotation: Rotation, blockInteract: boolean): void

  getAimProcessor(): IAimProcessor
}
