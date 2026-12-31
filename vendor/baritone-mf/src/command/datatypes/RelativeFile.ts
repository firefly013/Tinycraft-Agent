// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/datatypes/RelativeFile.java

import { readdirSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import type { IDatatypeContext } from '../../api/command/datatypes/IDatatypeContext'
import type { IDatatypePost } from '../../api/command/datatypes/IDatatypePost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'

export class RelativeFile implements IDatatypePost<string, string | null> {
  static readonly INSTANCE = new RelativeFile()

  apply (ctx: IDatatypeContext, original: string | null): string {
    const base = original ?? './'
    const raw = ctx.getConsumer().getString()
    if (raw.includes('\u0000')) {
      throw new Error('invalid path')
    }
    return resolve(base, raw)
  }

  tabComplete (_ctx: IDatatypeContext): string[] {
    return []
  }

  static gameDir (gameDirectory: string): string {
    const trailingDot = gameDirectory === '.' ||
      gameDirectory.endsWith('/.') ||
      gameDirectory.endsWith('\\.')
    const absolute = trailingDot ? resolve(gameDirectory) + sep + '.' : resolve(gameDirectory)
    return basename(absolute) === '.' ? dirname(absolute) : absolute
  }

  static tabComplete (consumer: IArgConsumer, base0: string): string[] {
    const base = resolve(base0)
    const raw = consumer.getString()
    if (raw.includes('\u0000')) {
      return []
    }
    const currentIsAbsolute = isAbsolute(raw)
    const useParent = raw.length > 0 && !raw.endsWith(sep)
    const currentPath = resolve(base, raw)
    const listDir = useParent ? dirname(currentPath) : currentPath
    const root = currentIsAbsolute ? parse(raw).root : base
    const entries = readdirSync(listDir, { withFileTypes: true })
    const results: string[] = []
    for (const entry of entries) {
      const full = join(listDir, entry.name)
      const mapped = currentIsAbsolute ? full : relative(root, full)
      const withSlash = mapped + (entry.isDirectory() ? sep : '')
      if (withSlash.toLowerCase().startsWith(raw.toLowerCase()) && !withSlash.includes(' ')) {
        results.push(withSlash)
      }
    }
    return results
  }
}
