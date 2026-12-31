// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/ExploreFilterCommand.java

import { dirname, resolve, sep } from 'node:path'
import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import { CommandInvalidTypeException } from '../../api/command/exception/CommandInvalidTypeException'
import { RelativeFile } from '../datatypes/RelativeFile'
import { Command } from '../Command'

function isNoSuchFileException (error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false
  }
  const code = (error as NodeJS.ErrnoException).code
  const name = (error as { name?: unknown }).name
  return code === 'ENOENT' || name === 'NoSuchFileException'
}

function isJsonSyntaxException (error: unknown): boolean {
  return error instanceof SyntaxError ||
    (typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'JsonSyntaxException')
}

function parentOfGameDirectory (gameDirectory: string): string {
  const trailingDot = gameDirectory === '.' ||
    gameDirectory.endsWith('/.') ||
    gameDirectory.endsWith('\\.')
  const absolute = trailingDot ? resolve(gameDirectory) + sep + '.' : resolve(gameDirectory)
  return dirname(absolute)
}

export class ExploreFilterCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'explorefilter')
  }

  private gameDirectory (): string {
    const configured = this.baritone.getGameDirectory?.()
    if (configured !== undefined) {
      return configured
    }
    // Headless fallback without the gameDirectory hook: the data directory stands in for
    // Minecraft's game directory. The trailing `/.` makes exec's parent-of-game-dir base and
    // tab completion's RelativeFile.gameDir() agree on the same directory.
    return dirname(this.baritone.settingsFile()) + sep + '.'
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(2)
    const file = args.getDatatypePost(
      RelativeFile.INSTANCE,
      parentOfGameDirectory(this.gameDirectory())
    )
    let invert = false
    if (args.hasAny()) {
      if (args.getString().toLowerCase() === 'invert') {
        invert = true
      } else {
        throw new CommandInvalidTypeException(args.consumed(), 'either "invert" or nothing')
      }
    }
    const exploreProcess = this.baritone.getExploreProcess?.()
    if (exploreProcess === undefined) {
      throw new CommandInvalidStateException('ExploreProcess is not available')
    }
    try {
      exploreProcess.applyJsonFilter(resolve(file), invert)
    } catch (e) {
      if (isNoSuchFileException(e)) {
        throw new CommandInvalidStateException('File not found')
      }
      if (isJsonSyntaxException(e)) {
        throw new CommandInvalidStateException('Invalid JSON syntax')
      }
      // Upstream catches Exception and throws IllegalStateException(e); a non-command Error
      // produces the same unhandled-command path in CommandManager.
      throw e instanceof Error ? new Error(e.message, { cause: e }) : new Error(String(e))
    }
    this.logDirect(`Explore filter applied. Inverted: ${String(invert)}`)
  }

  tabComplete (_label: string, args: IArgConsumer): string[] {
    if (args.hasExactlyOne()) {
      return RelativeFile.tabComplete(args, RelativeFile.gameDir(this.gameDirectory()))
    }
    return []
  }

  getShortDesc (): string {
    return 'Explore chunks from a json'
  }

  getLongDesc (): string[] {
    return [
      'Apply an explore filter before using explore, which tells the explore process which chunks have been explored/not explored.',
      '',
      'The JSON file will follow this format: [{"x":0,"z":0},...]',
      '',
      'If \'invert\' is specified, the chunks listed will be considered NOT explored, rather than explored.',
      '',
      'Usage:',
      '> explorefilter <path> [invert] - Load the JSON file referenced by the specified path. If invert is specified, it must be the literal word \'invert\'.'
    ]
  }
}
