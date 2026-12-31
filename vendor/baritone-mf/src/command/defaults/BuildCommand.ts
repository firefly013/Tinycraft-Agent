// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/BuildCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { Command } from '../Command'
import {
  executeBuildFile,
  schematicsDirectory,
  tabCompleteSchematicFile
} from './buildFileSupport'

export class BuildCommand extends Command {
  private readonly schematicsDir: string

  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'build')
    this.schematicsDir = schematicsDirectory(baritone)
  }

  execute (_label: string, args: IArgConsumer): void {
    const buildOrigin = executeBuildFile(
      this.baritone,
      this.ctx,
      args,
      this.schematicsDir,
      this.baritone.settings().schematicFallbackExtension.value
    )
    this.logDirect(`Successfully loaded schematic for building\nOrigin: ${buildOrigin}`)
  }

  tabComplete (_label: string, args: IArgConsumer): string[] {
    return tabCompleteSchematicFile(args, this.schematicsDir)
  }

  getShortDesc (): string {
    return 'Build a schematic'
  }

  getLongDesc (): string[] {
    return [
      'Build a schematic from a file.',
      '',
      'Usage:',
      "> build <filename> - Loads and builds '<filename>.schematic'",
      '> build <filename> <x> <y> <z> - Custom position'
    ]
  }
}
