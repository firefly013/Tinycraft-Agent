// Plugin options for baritone-mf (mineflayer plugin form).

import { resolve } from 'node:path'
import type { LoggerSink } from './logger'

export interface BaritonePluginOptions {
  /** Root data directory (settings.txt, per-server world cache and waypoints). Default: <cwd>/baritone */
  dataDir?: string
  /** Optional log sink. Default: writes to console. */
  logger?: LoggerSink
  /**
   * Intercept outbound bot.chat messages as Baritone ChatEvents (prefix/chat control handled by
   * ExampleBaritoneControl per settings). Default: false (programmatic command entry only).
   */
  chatControl?: boolean
  /** Module specifier imported by the path worker at startup (for custom goal codecs). */
  workerSetupModule?: string
}

export interface ResolvedBaritonePluginOptions {
  dataDir: string
  logger?: LoggerSink
  chatControl: boolean
  workerSetupModule?: string
}

export function resolveOptions (options: BaritonePluginOptions = {}): ResolvedBaritonePluginOptions {
  return {
    dataDir: resolve(options.dataDir ?? 'baritone'),
    logger: options.logger,
    chatControl: options.chatControl ?? false,
    workerSetupModule: options.workerSetupModule
  }
}
