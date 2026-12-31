// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/mask/PreComputedMask.java

import type { BlockState } from '../../../utils/BlockState'
import type { StaticMask } from './StaticMask'
import {
  computeStaticMask,
  intersectionStaticMask,
  notStaticMask,
  unionStaticMask,
  xorStaticMask
} from './maskOps'

export class PreComputedMask implements StaticMask {
  private readonly widthXValue: number
  private readonly heightYValue: number
  private readonly lengthZValue: number
  private readonly mask: boolean[][][]

  constructor (source: StaticMask) {
    this.widthXValue = source.widthX()
    this.heightYValue = source.heightY()
    this.lengthZValue = source.lengthZ()
    this.mask = new Array(this.heightYValue)
    for (let y = 0; y < this.heightYValue; y++) {
      const plane = new Array<boolean[]>(this.lengthZValue)
      for (let z = 0; z < this.lengthZValue; z++) {
        const row = new Array<boolean>(this.widthXValue)
        for (let x = 0; x < this.widthXValue; x++) {
          row[x] = source.partOfMask(x, y, z)
        }
        plane[z] = row
      }
      this.mask[y] = plane
    }
  }

  partOfMask (x: number, y: number, z: number, _currentState?: BlockState | null): boolean {
    return this.mask[y]![z]![x]!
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
