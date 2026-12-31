// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/ISchematicSystem.java

import type { Registry } from '../../command/registry/Registry'
import type { ISchematicFormat } from './format/ISchematicFormat'

export interface ISchematicSystem {
  /** @return The registry of supported schematic formats */
  getRegistry (): Registry<ISchematicFormat>

  /**
   * Attempts to find a ISchematicFormat that supports the specified schematic file.
   *
   * @param file A schematic file path
   * @return The corresponding format for the file, or null if no candidates were found
   */
  getByFile (file: string): ISchematicFormat | null

  /** @return A list of file extensions used by supported formats */
  getFileExtensions (): string[]
}
