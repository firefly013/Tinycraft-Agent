// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/schematic/SchematicSystem.java

import { Registry } from '../../command/registry/Registry'
import { DefaultSchematicFormats } from './format/DefaultSchematicFormats'
import type { ISchematicFormat } from './format/ISchematicFormat'
import type { ISchematicSystem } from './ISchematicSystem'

export class SchematicSystem implements ISchematicSystem {
  static readonly INSTANCE = new SchematicSystem()

  private readonly registry = new Registry<ISchematicFormat>()

  private constructor () {
    for (const format of DefaultSchematicFormats.values()) {
      this.registry.register(format)
    }
  }

  getRegistry (): Registry<ISchematicFormat> {
    return this.registry
  }

  getByFile (file: string): ISchematicFormat | null {
    for (const format of this.registry.stream()) {
      if (format.isFileType(file)) {
        return format
      }
    }
    return null
  }

  getFileExtensions (): string[] {
    const extensions: string[] = []
    for (const format of this.registry.stream()) {
      extensions.push(...format.getFileExtensions())
    }
    return extensions
  }
}
