// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/datatypes/IDatatypeContext.java

import type { IBaritone } from '../../IBaritone'
import type { IArgConsumer } from '../argument/IArgConsumer'

export interface IDatatypeContext {
  getBaritone(): IBaritone

  getConsumer(): IArgConsumer
}
