// Mineflayer plugin entry for baritone-mf.
//
// Usage: bot.loadPlugin(baritone) -> bot.baritone (Baritone instance).
// createBaritonePlugin(options) returns a plugin function with per-bot options (dataDir,
// logger, chatControl, workerSetupModule). Loading twice on a bot that already has
// bot.baritone is a no-op (mineflayer's hasPlugin only dedupes by function identity, so
// createBaritonePlugin() called twice would otherwise install two Baritones).
//
// Lifecycle: construct Baritone, install the physicsTick tick driver, wire bot events into
// the GameEventHandler/world mirror, and shut everything down on bot 'end'/'kicked'.

import type { Bot, Plugin } from 'mineflayer'
import { Baritone } from '../core/Baritone'
import { ExampleBaritoneControl } from '../command/ExampleBaritoneControl'
import { installTickDriver, type TickDriverBotLike } from './tickDriver'
import { wireBotEvents, wireChatControl } from './events'
import { resolveOptions, type BaritonePluginOptions } from './options'

export type { BaritonePluginOptions, ResolvedBaritonePluginOptions } from './options'

/** Extracts host:port from mineflayer's loadPlugin(bot, botOptions) argument when present. */
function pluginServerKey (botOptions: unknown): string | undefined {
  if (botOptions === null || botOptions === undefined || typeof botOptions !== 'object') {
    return undefined
  }
  const options = botOptions as { host?: unknown; port?: unknown }
  const host = typeof options.host === 'string' && options.host.length > 0 ? options.host : null
  const port = typeof options.port === 'number' && Number.isFinite(options.port)
    ? options.port
    : typeof options.port === 'string' && options.port.length > 0
      ? options.port
      : null
  if (host === null && port === null) {
    return undefined
  }
  return `${host ?? 'localhost'}:${port ?? 25565}`
}

export function createBaritonePlugin (options: BaritonePluginOptions = {}): Plugin {
  const resolved = resolveOptions(options)
  return function loadBaritone (bot: Bot, botOptions?: unknown): void {
    const target = bot as unknown as { baritone?: Baritone }
    if (target.baritone !== undefined) {
      // A Baritone instance is already loaded on this bot.
      return
    }
    const baritone = new Baritone(bot, resolved)
    baritone.getGameEventHandler().registerEventListener(new ExampleBaritoneControl(baritone))

    // PathingControlManager#postTick is private upstream; tickDriver's structural type exposes it
    // so it can install the once-per-tick guard (it already casts when wrapping the method).
    const tickHandle = installTickDriver(baritone as unknown as Parameters<typeof installTickDriver>[0], bot as unknown as TickDriverBotLike)
    const serverKey = pluginServerKey(botOptions)
    const unwireEvents = wireBotEvents(bot, baritone.getGameEventHandler(), {
      dataDir: resolved.dataDir,
      ...(serverKey === undefined ? {} : { serverKey }),
      onWorldChanged: descriptor => baritone.handleWorldChanged(descriptor),
      onChunkColumnLoad: (snapshot, chunkX, chunkZ) => baritone.handleChunkColumnLoad(snapshot, chunkX, chunkZ),
      onChunkColumnUnload: (chunkX, chunkZ) => baritone.handleChunkColumnUnload(chunkX, chunkZ),
      onBlockUpdate: (position, stateId) => baritone.handleBlockUpdate(position.x, position.y, position.z, stateId)
    })
    const unwireChat = resolved.chatControl ? wireChatControl(bot, baritone.getGameEventHandler()) : null

    const onEnd = (): void => {
      baritone.shutdown()
    }
    baritone.onShutdown(() => tickHandle.uninstall())
    baritone.onShutdown(unwireEvents)
    if (unwireChat !== null) {
      baritone.onShutdown(unwireChat)
    }
    baritone.onShutdown(() => {
      bot.removeListener('end', onEnd)
      bot.removeListener('kicked', onEnd)
    })
    bot.once('end', onEnd)
    bot.once('kicked', onEnd)
  }
}

/** Default plugin (default options): `bot.loadPlugin(baritone)`. */
export const baritone: Plugin = createBaritonePlugin()

/** Returns the Baritone instance loaded on the bot, or throws when the plugin is not loaded. */
export function getBaritone (bot: Bot): Baritone {
  const loaded = (bot as unknown as { baritone?: Baritone }).baritone
  if (loaded === undefined) {
    throw new Error('Baritone is not loaded on this bot (call bot.loadPlugin(baritone) first)')
  }
  return loaded
}

declare module 'mineflayer' {
  interface Bot {
    baritone: Baritone
  }
}
