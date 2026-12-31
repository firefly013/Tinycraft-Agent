// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/schematic/schematica/SchematicaHelper.java
//
// Headless Mineflayer build: Schematica is a Minecraft client mod that is not present in this
// environment, so isSchematicaPresent() is false exactly as on a vanilla client. The upstream
// SchematicaCommand was also commented out in DefaultCommands.java.

import type { IStaticSchematic } from '../../../api/schematic/IStaticSchematic'
import type { BlockPos } from '../../../api/utils/BlockPos'

export interface OpenSchematic {
  readonly schematic: IStaticSchematic
  readonly origin: BlockPos
}

export class SchematicaHelper {
  private constructor () {}

  static isSchematicaPresent (): boolean {
    return false
  }

  static getOpenSchematic (): OpenSchematic | null {
    return null
  }
}
