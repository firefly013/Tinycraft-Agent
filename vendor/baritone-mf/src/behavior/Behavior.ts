// Ported from Baritone (LGPL-3.0): src/main/java/baritone/behavior/Behavior.java

import { AbstractGameEventListener } from '../api/event/listener/AbstractGameEventListener'
import type { IBehavior } from '../api/behavior/IBehavior'
import type { IBaritone } from '../api/IBaritone'
import type { IPlayerContext } from '../api/utils/IPlayerContext'

/**
 * A type of game event listener that is given Baritone instance context.
 *
 * @author Brady
 * @since 8/1/2018
 */
export class Behavior extends AbstractGameEventListener implements IBehavior {
  readonly baritone: IBaritone
  readonly ctx: IPlayerContext

  constructor (baritone: IBaritone) {
    super()
    this.baritone = baritone
    this.ctx = baritone.getPlayerContext()
  }
}
