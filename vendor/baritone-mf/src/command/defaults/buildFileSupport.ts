// Shared file-path schematic loading for BuildCommand and the file-path forms of the
// Litematica/Schematica commands (Baritone 1.21.4 BuildCommand semantics).

import { existsSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import type { IPlayerContext } from '../../api/utils/IPlayerContext'
import type { IBuilderProcess } from '../../api/process/IBuilderProcess'
import { SchematicSystem } from '../../api/schematic/SchematicSystem'
import type { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import { RelativeBlockPos } from '../datatypes/RelativeBlockPos'
import { RelativeFile } from '../datatypes/RelativeFile'

export function schematicsDirectory (baritone: IBaritoneCommandHost): string {
  const gameDirectory = baritone.getGameDirectory?.() ?? dirname(baritone.settingsFile())
  return join(gameDirectory, 'schematics')
}

export function requireBuilderProcess (baritone: IBaritoneCommandHost): IBuilderProcess {
  const builderProcess = baritone.getBuilderProcess?.()
  if (builderProcess === undefined) {
    throw new CommandInvalidStateException('BuilderProcess is not available')
  }
  return builderProcess
}

/** Apache Commons IO FilenameUtils.getExtension equivalent for platform paths. */
export function filenameExtension (filePath: string): string {
  const separator = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  const baseName = filePath.slice(separator + 1)
  const extensionPos = baseName.lastIndexOf('.')
  if (extensionPos === -1) {
    return ''
  }
  return baseName.slice(extensionPos + 1)
}

/**
 * Resolves the schematic file argument and validates existence/format. Returns the resolved
 * absolute path (with fallback extension appended when absent).
 */
export function resolveSchematicFile (
  args: IArgConsumer,
  schematicsDir: string,
  fallbackExtension: string
): string {
  const file0 = resolve(args.getDatatypePost(RelativeFile.INSTANCE, schematicsDir))
  let file = file0
  if (filenameExtension(file) === '') {
    file = file + '.' + fallbackExtension
  }
  if (!existsSync(file)) {
    if (existsSync(file0)) {
      throw new CommandInvalidStateException(
        `Cannot load ${file} because I do not know which schematic format ` +
        'that is. Please rename the file to include the correct ' +
        'file extension.'
      )
    }
    throw new CommandInvalidStateException(`Cannot find ${file}`)
  }
  const format = SchematicSystem.INSTANCE.getByFile(file)
  if (format === null) {
    const formats = SchematicSystem.INSTANCE.getFileExtensions().join(', ')
    throw new CommandInvalidStateException(
      `Unsupported schematic format. Reckognized file extensions are: ${formats}`
    )
  }
  return file
}

export function resolveBuildOrigin (args: IArgConsumer, origin: BetterBlockPos): BetterBlockPos {
  if (args.hasAny()) {
    args.requireMax(3)
    return args.getDatatypePost(RelativeBlockPos.INSTANCE, origin)
  }
  args.requireMax(0)
  return origin
}

export function executeBuildFile (
  baritone: IBaritoneCommandHost,
  ctx: IPlayerContext,
  args: IArgConsumer,
  schematicsDir: string,
  fallbackExtension: string
): BetterBlockPos {
  const file = resolveSchematicFile(args, schematicsDir, fallbackExtension)
  const origin = ctx.playerFeet()
  const buildOrigin = resolveBuildOrigin(args, origin)
  const builderProcess = requireBuilderProcess(baritone)
  const success = builderProcess.build(basename(file), file, buildOrigin)
  if (!success) {
    throw new CommandInvalidStateException(
      "Couldn't load the schematic. Either your schematic is corrupt or this is a bug."
    )
  }
  return buildOrigin
}

export function tabCompleteSchematicFile (
  args: IArgConsumer,
  schematicsDir: string
): string[] {
  if (args.hasExactlyOne()) {
    return RelativeFile.tabComplete(args, schematicsDir)
  }
  if (args.has(2)) {
    args.get()
    return args.tabCompleteDatatype(RelativeBlockPos.INSTANCE)
  }
  return []
}
