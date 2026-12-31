// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/mask/operator/NotMask.java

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

export class NotMask implements Mask {
  private readonly source: Mask
  private readonly widthXValue: number
  private readonly heightYValue: number
  private readonly lengthZValue: number

  constructor (source: Mask) {
    this.source = source
    this.widthXValue = source.widthX()
    this.heightYValue = source.heightY()
    this.lengthZValue = source.lengthZ()
  }

  partOfMask (x: number, y: number, z: number, currentState?: BlockState | null): boolean {
    return !this.source.partOfMask(x, y, z, currentState)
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

export namespace NotMask {
  export class Static implements StaticMask {
    private readonly source: StaticMask
    private readonly widthXValue: number
    private readonly heightYValue: number
    private readonly lengthZValue: number

    constructor (source: StaticMask) {
      this.source = source
      this.widthXValue = source.widthX()
      this.heightYValue = source.heightY()
      this.lengthZValue = source.lengthZ()
    }

    partOfMask (x: number, y: number, z: number, _currentState?: BlockState | null): boolean {
      return !this.source.partOfMask(x, y, z)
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
