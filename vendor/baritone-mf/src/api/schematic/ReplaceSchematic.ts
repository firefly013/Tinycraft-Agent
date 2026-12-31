// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/ReplaceSchematic.java

import type { BlockState } from '../../utils/BlockState'
import type { BlockOptionalMetaLookup } from '../utils/BlockOptionalMetaLookup'
import type { ISchematic } from './ISchematic'
import { MaskSchematic } from './MaskSchematic'

export class ReplaceSchematic extends MaskSchematic {
  private readonly filter: BlockOptionalMetaLookup
  private readonly cache: (boolean | null)[][][]

  constructor (schematic: ISchematic, filter: BlockOptionalMetaLookup) {
    super(schematic)
    this.filter = filter
    this.cache = new Array(this.widthX())
    for (let x = 0; x < this.widthX(); x++) {
      const yz = new Array(this.heightY())
      for (let y = 0; y < this.heightY(); y++) {
        yz[y] = new Array<boolean | null>(this.lengthZ()).fill(null)
      }
      this.cache[x] = yz
    }
  }

  override reset (): void {
    for (let x = 0; x < this.cache.length; x++) {
      const yz = this.cache[x]!
      for (let y = 0; y < yz.length; y++) {
        const row = yz[y]!
        for (let z = 0; z < row.length; z++) {
          row[z] = null
        }
      }
    }
  }

  protected override partOfMask (x: number, y: number, z: number, currentState: BlockState | null): boolean {
    const slot = this.cache[x]![y]!
    let cached = slot[z]!
    if (cached === null) {
      cached = currentState !== null && this.filter.has(currentState)
      slot[z] = cached
    }
    return cached
  }
}
