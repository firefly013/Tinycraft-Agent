// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/schematic/format/DefaultSchematicFormats.java
// Notes:
// - Sponge versions accepted are 1 and 2, matching upstream 1.21.4 (version 3 is rejected).
// - Litematica version 7 (1.21+) is accepted; versions 4-6 are rejected as too old.

import { readFileSync } from 'node:fs'
import { LitematicaSchematic } from '../../../schematic/format/defaults/LitematicaSchematic'
import { MCEditSchematic } from '../../../schematic/format/defaults/MCEditSchematic'
import { SpongeSchematic } from '../../../schematic/format/defaults/SpongeSchematic'
import { getInt, parseNbt } from '../../../schematic/nbt'
import type { IStaticSchematic } from '../IStaticSchematic'
import type { ISchematicFormat } from './ISchematicFormat'

function getExtension (filePath: string): string {
  const lastSeparator = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  const baseName = filePath.slice(lastSeparator + 1)
  const dot = baseName.lastIndexOf('.')
  return dot === -1 || dot === baseName.length - 1 ? '' : baseName.slice(dot + 1)
}

abstract class SchematicFormatBase implements ISchematicFormat {
  protected constructor (private readonly extension: string) {}

  abstract parse (input: Uint8Array): IStaticSchematic

  parseFile (file: string): IStaticSchematic {
    return this.parse(readFileSync(file))
  }

  isFileType (file: string): boolean {
    return this.extension === getExtension(file).toLowerCase()
  }

  getFileExtensions (): string[] {
    return [this.extension]
  }
}

class MCEditFormat extends SchematicFormatBase {
  constructor () {
    super('schematic')
  }

  override parse (input: Uint8Array): IStaticSchematic {
    return new MCEditSchematic(parseNbt(input))
  }
}

class SpongeFormat extends SchematicFormatBase {
  constructor () {
    super('schem')
  }

  override parse (input: Uint8Array): IStaticSchematic {
    const nbt = parseNbt(input)
    const version = getInt(nbt, 'Version')
    switch (version) {
      case 1:
      case 2:
        return new SpongeSchematic(nbt)
      default:
        throw new Error('UnsupportedOperationException: Unsupported Version of a Sponge Schematic')
    }
  }
}

class LitematicaFormat extends SchematicFormatBase {
  constructor () {
    super('litematic')
  }

  override parse (input: Uint8Array): IStaticSchematic {
    return LitematicaSchematic.parse(input)
  }
}

const MCEDIT: ISchematicFormat = new MCEditFormat()
const SPONGE: ISchematicFormat = new SpongeFormat()
const LITEMATICA: ISchematicFormat = new LitematicaFormat()

export const DefaultSchematicFormats = Object.freeze({
  /** The MCEdit schematic specification. Commonly denoted by the ".schematic" file extension. */
  MCEDIT,
  /**
   * The SpongePowered Schematic Specification. Commonly denoted by the ".schem" file extension.
   * @see https://github.com/SpongePowered/Schematic-Specification
   */
  SPONGE,
  /** The Litematica schematic specification. Commonly denoted by the ".litematic" file extension. */
  LITEMATICA,

  values (): ISchematicFormat[] {
    return [MCEDIT, SPONGE, LITEMATICA]
  },

  /** Convenience helper: returns the format matching the file extension, or null. */
  forFile (file: string): ISchematicFormat | null {
    for (const format of [MCEDIT, SPONGE, LITEMATICA]) {
      if (format.isFileType(file)) {
        return format
      }
    }
    return null
  }
})
