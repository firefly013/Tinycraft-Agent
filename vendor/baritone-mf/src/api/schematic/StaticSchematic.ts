// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/schematic/StaticSchematic.java

import type { BlockState } from '../../utils/BlockState'
import { AbstractSchematic } from './AbstractSchematic'
import type { IStaticSchematic } from './IStaticSchematic'

/**
 * Default implementation of IStaticSchematic. States are indexed [x][z][y].
 */
export class StaticSchematic extends AbstractSchematic implements IStaticSchematic {
  protected states!: BlockState[][][]

  constructor ()
  constructor (states: BlockState[][][])
  constructor (states?: BlockState[][][]) {
    super()
    if (states !== undefined) {
      this.states = states
      const empty = states.length === 0 ||
        states[0]!.length === 0 ||
        states[0]![0]!.length === 0
      this.x = empty ? 0 : states.length
      this.z = empty ? 0 : states[0]!.length
      this.y = empty ? 0 : states[0]![0]!.length
    }
  }

  override desiredState (
    x: number,
    y: number,
    z: number,
    _current: BlockState | null,
    _approxPlaceable: BlockState[]
  ): BlockState {
    return this.states[x]![z]![y]!
  }

  getDirect (x: number, y: number, z: number): BlockState {
    return this.states[x]![z]![y]!
  }

  getColumn (x: number, z: number): BlockState[] {
    return this.states[x]![z]!
  }
}
