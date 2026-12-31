// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/SchematicaCommand.java
//
// Upstream DefaultCommands.java comments out SchematicaCommand; registration stays omitted
// here as well. Design adaptation: without the Schematica client mod, a file path argument
// loads a schematic file through BuilderProcess#build (default extension .schematic).

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { Command } from '../Command'
import {
  executeBuildFile,
  requireBuilderProcess,
  schematicsDirectory,
  tabCompleteSchematicFile
} from './buildFileSupport'

export class SchematicaCommand extends Command {
  private readonly schematicsDir: string

  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'schematica')
    this.schematicsDir = schematicsDirectory(baritone)
  }

  execute (_label: string, args: IArgConsumer): void {
    if (!args.hasAny()) {
      args.requireMax(0)
      requireBuilderProcess(this.baritone).buildOpenSchematic()
      return
    }
    const buildOrigin = executeBuildFile(this.baritone, this.ctx, args, this.schematicsDir, 'schematic')
    this.logDirect(`Successfully loaded schematic for building\nOrigin: ${buildOrigin}`)
  }

  tabComplete (_label: string, args: IArgConsumer): string[] {
    return tabCompleteSchematicFile(args, this.schematicsDir)
  }

  getShortDesc (): string {
    return 'Builds the loaded schematic'
  }

  getLongDesc (): string[] {
    return [
      'Builds the schematic currently open in Schematica, or from a file.',
      '',
      'Usage:',
      '> schematica',
      '> schematica <filename> [x y z]'
    ]
  }
}
