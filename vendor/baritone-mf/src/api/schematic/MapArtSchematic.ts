// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/schematic/MapArtSchematic.java

import type { BlockState } from '../../utils/BlockState'
import type { IStaticSchematic } from './IStaticSchematic'
import { MaskSchematic } from './MaskSchematic'

export class MapArtSchematic extends MaskSchematic {
  private readonly heightMap: number[][]

  constructor (schematic: IStaticSchematic) {
    super(schematic)
    this.heightMap = MapArtSchematic.generateHeightMap(schematic)
  }

  protected override partOfMask (x: number, y: number, z: number, _currentState: BlockState | null): boolean {
    return y >= this.heightMap[x]![z]!
  }

  private static generateHeightMap (schematic: IStaticSchematic): number[][] {
    const heightMap: number[][] = new Array(schematic.widthX())
    for (let x = 0; x < schematic.widthX(); x++) {
      heightMap[x] = new Array<number>(schematic.lengthZ()).fill(0)
    }

    let missingColumns = 0
    for (let x = 0; x < schematic.widthX(); x++) {
      for (let z = 0; z < schematic.lengthZ(); z++) {
        const column = schematic.getColumn(x, z)
        const lowestBlockY = MapArtSchematic.lastIndexMatching(column, state => !state.isAir())
        if (lowestBlockY !== null) {
          heightMap[x]![z] = lowestBlockY
        } else {
          missingColumns++
          heightMap[x]![z] = 2147483647
        }
      }
    }
    if (missingColumns !== 0) {
      console.log(`${missingColumns} columns had no block despite being in a map art, letting them be whatever`)
    }
    return heightMap
  }

  private static lastIndexMatching (arr: BlockState[], predicate: (state: BlockState) => boolean): number | null {
    for (let y = arr.length - 1; y >= 0; y--) {
      if (predicate(arr[y]!)) {
        return y
      }
    }
    return null
  }
}
