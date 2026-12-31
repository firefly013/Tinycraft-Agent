// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/behavior/look/IAimProcessor.java

import type { Rotation } from '../../utils/Rotation'
import type { ITickableAimProcessor } from './ITickableAimProcessor'

export interface IAimProcessor {
  peekRotation(desired: Rotation): Rotation
  fork(): ITickableAimProcessor
}
