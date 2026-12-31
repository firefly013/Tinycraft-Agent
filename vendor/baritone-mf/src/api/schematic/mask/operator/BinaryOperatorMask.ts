// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/mask/operator/BinaryOperatorMask.java

import type { BooleanBinaryOperator } from '../../../utils/BooleanBinaryOperator'
import type { BlockState } from '../../../../utils/BlockState'
import type { Mask } from '../Mask'
import type { StaticMask } from '../StaticMask'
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
} from '../maskOps'

export class BinaryOperatorMask implements Mask {
  private readonly a: Mask
  private readonly b: Mask
  private readonly operator: BooleanBinaryOperator
  private readonly widthXValue: number
  private readonly heightYValue: number
  private readonly lengthZValue: number

  constructor (a: Mask, b: Mask, operator: BooleanBinaryOperator) {
    this.a = a
    this.b = b
    this.operator = operator
    this.widthXValue = Math.max(a.widthX(), b.widthX())
    this.heightYValue = Math.max(a.heightY(), b.heightY())
    this.lengthZValue = Math.max(a.lengthZ(), b.lengthZ())
  }

  partOfMask (x: number, y: number, z: number, currentState?: BlockState | null): boolean {
    return this.operator(
      BinaryOperatorMask.partOfMask(this.a, x, y, z, currentState),
      BinaryOperatorMask.partOfMask(this.b, x, y, z, currentState)
    )
  }

  private static partOfMask (mask: Mask, x: number, y: number, z: number, currentState?: BlockState | null): boolean {
    return x < mask.widthX() && y < mask.heightY() && z < mask.lengthZ() && mask.partOfMask(x, y, z, currentState)
  }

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

export namespace BinaryOperatorMask {
  export class Static implements StaticMask {
    private readonly a: StaticMask
    private readonly b: StaticMask
    private readonly operator: BooleanBinaryOperator
    private readonly widthXValue: number
    private readonly heightYValue: number
    private readonly lengthZValue: number

    constructor (a: StaticMask, b: StaticMask, operator: BooleanBinaryOperator) {
      this.a = a
      this.b = b
      this.operator = operator
      this.widthXValue = Math.max(a.widthX(), b.widthX())
      this.heightYValue = Math.max(a.heightY(), b.heightY())
      this.lengthZValue = Math.max(a.lengthZ(), b.lengthZ())
    }

    partOfMask (x: number, y: number, z: number, _currentState?: BlockState | null): boolean {
      return this.operator(
        BinaryOperatorMask.Static.partOfMask(this.a, x, y, z),
        BinaryOperatorMask.Static.partOfMask(this.b, x, y, z)
      )
    }

    private static partOfMask (mask: StaticMask, x: number, y: number, z: number): boolean {
      return x < mask.widthX() && y < mask.heightY() && z < mask.lengthZ() && mask.partOfMask(x, y, z)
    }

    widthX (): number {
      return this.widthXValue
    }

    heightY (): number {
      return this.heightYValue
    }

    lengthZ (): number {
      return this.lengthZValue
    }

    not (): StaticMask {
      return notStaticMask(this)
    }

    union (other: StaticMask): StaticMask {
      return unionStaticMask(this, other)
    }

    intersection (other: StaticMask): StaticMask {
      return intersectionStaticMask(this, other)
    }

    xor (other: StaticMask): StaticMask {
      return xorStaticMask(this, other)
    }

    compute (): StaticMask {
      return computeStaticMask(this)
    }
  }
}
