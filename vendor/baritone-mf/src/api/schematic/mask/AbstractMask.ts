// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/mask/AbstractMask.java
// (AbstractStaticMask carries the StaticMask default-method implementations.)

import type { BlockState } from '../../../utils/BlockState'
import type { Mask } from './Mask'
import type { StaticMask } from './StaticMask'
import {
  computeStaticMask,
  intersectionMask,
  intersectionStaticMask,
  notMask,
  notStaticMask,
  unionMask,
  unionStaticMask,
  xorMask,
  xorStaticMask
} from './maskOps'

export abstract class AbstractMask implements Mask {
  constructor (
    private readonly widthXValue: number,
    private readonly heightYValue: number,
    private readonly lengthZValue: number
  ) {}

  abstract partOfMask (x: number, y: number, z: number, currentState?: BlockState | null): boolean

  widthX (): number {
    return this.widthXValue
  }

  heightY (): number {
    return this.heightYValue
  }

  lengthZ (): number {
    return this.lengthZValue
  }

  not (): Mask {
    return notMask(this)
  }

  union (other: Mask): Mask {
    return unionMask(this, other)
  }

  intersection (other: Mask): Mask {
    return intersectionMask(this, other)
  }

  xor (other: Mask): Mask {
    return xorMask(this, other)
  }
}

/** Implements the StaticMask default methods on top of AbstractMask. */
export abstract class AbstractStaticMask extends AbstractMask implements StaticMask {
  abstract override partOfMask (x: number, y: number, z: number, currentState?: BlockState | null): boolean

  override not (): StaticMask {
    return notStaticMask(this)
  }

  override union (other: StaticMask): StaticMask {
    return unionStaticMask(this, other)
  }

  override intersection (other: StaticMask): StaticMask {
    return intersectionStaticMask(this, other)
  }

  override xor (other: StaticMask): StaticMask {
    return xorStaticMask(this, other)
  }

  compute (): StaticMask {
    return computeStaticMask(this)
  }
}
