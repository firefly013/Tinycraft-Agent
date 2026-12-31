// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/LitematicaCommand.java
//
// Design adaptation (docs/superpowers/specs/2026-12-27-baritone-mf-design.md): Litematica's
// client-side placement list does not exist in Mineflayer, so in addition to the upstream
// placement-index form the command accepts a schematic file path:
//   > litematica <filename> [x y z]
// Loads the file through BuilderProcess#build (default extension .litematic).

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { Command } from '../Command'
import {
  executeBuildFile,
  requireBuilderProcess,
  schematicsDirectory,
  tabCompleteSchematicFile
} from './buildFileSupport'

export class LitematicaCommand extends Command {
  private readonly schematicsDir: string

  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'litematica')
    this.schematicsDir = schematicsDirectory(baritone)
  }

  execute (_label: string, args: IArgConsumer): void {
    // Upstream form: litematica [n] (1-based placement index, defaults to the first).
    if (!args.hasAny() || /^[+-]?\d+$/.test(args.peekString())) {
      args.requireMax(1)
      const schematic = args.hasAny() ? Number(args.getString()) - 1 : 0
      requireBuilderProcess(this.baritone).buildOpenLitematic(schematic)
      return
    }
    const buildOrigin = executeBuildFile(this.baritone, this.ctx, args, this.schematicsDir, 'litematic')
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
      'Build a schematic currently open in Litematica, or from a .litematic file.',
      '',
      'Usage:',
      '> litematica - Build the first schematic placement',
      '> litematica <n> - Build the n-th schematic placement',
      '> litematica <filename> - Build a schematic file',
      '> litematica <filename> <x> <y> <z> - Build a schematic file at a custom position'
    ]
  }
}
