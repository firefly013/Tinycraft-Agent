// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/pathing/MutableMoveResult.java

import { COST_INF } from '../../api/pathing/movement/ActionCosts'

/**
 * The result of a calculated movement, with destination x, y, z, and the cost of performing the movement
 *
 * @author leijurv
 */
export class MutableMoveResult {
  x = 0
  y = 0
  z = 0
  cost = COST_INF

  constructor () {
    this.reset()
  }

  reset (): void {
    this.x = 0
    this.y = 0
    this.z = 0
    this.cost = COST_INF
  }
}
