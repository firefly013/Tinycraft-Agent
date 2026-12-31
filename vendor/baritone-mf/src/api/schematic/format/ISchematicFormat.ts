// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/schematic/format/ISchematicFormat.java

import type { IStaticSchematic } from '../IStaticSchematic'

/**
 * The base of a ISchematic file format.
 */
export interface ISchematicFormat {
  /**
   * Parses a schematic of this format. Input is the raw file contents (gzip-compressed NBT for all
   * three upstream formats).
   */
  parse (input: Uint8Array): IStaticSchematic

  /** Convenience equivalent of reading the file and passing it to parse. */
  parseFile (file: string): IStaticSchematic

  /**
   * @param file The file path to check against
   * @return Whether or not the specified file matches this schematic format
   */
  isFileType (file: string): boolean

  /** @return A list of file extensions used by this format */
  getFileExtensions (): string[]
}
