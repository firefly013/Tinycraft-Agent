// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/behavior/look/ITickableAimProcessor.java

import type { Rotation } from '../../utils/Rotation'
import type { IAimProcessor } from './IAimProcessor'

export interface ITickableAimProcessor extends IAimProcessor {
  tick(): void
  advance(ticks: number): void
  nextRotation(rotation: Rotation): Rotation
}
