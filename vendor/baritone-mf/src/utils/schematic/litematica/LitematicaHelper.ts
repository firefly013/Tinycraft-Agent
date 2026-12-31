// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/schematic/litematica/LitematicaHelper.java
//
// Headless Mineflayer build: Litematica is a Minecraft client mod that is not present in this
// environment, so isLitematicaPresent() is false exactly as on a vanilla client. The file-based
// `litematica` command loads .litematic files through SchematicSystem.

import type { IStaticSchematic } from '../../../api/schematic/IStaticSchematic'
import type { Vec3i } from '../../../api/Settings'

export interface LitematicaPlacement {
  readonly schematic: IStaticSchematic
  readonly origin: Vec3i
}

export class LitematicaHelper {
  private constructor () {}

  static isLitematicaPresent (): boolean {
    return false
  }

  static hasLoadedSchematic (_i: number): boolean {
    return false // no placements without the client mod
  }

  static getSchematic (i: number): LitematicaPlacement | null {
    return null
  }
}
