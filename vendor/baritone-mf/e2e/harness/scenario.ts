import { test } from 'vitest'
import type { Bot } from 'mineflayer'
import { BotHarness, disconnectBot } from './bot'
import { ServerHarness, type ServerStartOptions } from './server'

export interface ScenarioContext {
  server: ServerHarness
  bot: Bot
}

export interface ScenarioOptions {
  server?: Omit<ServerStartOptions, 'version'>
  username?: string
  version?: ServerStartOptions['version']
}

/**
 * Registers a vitest e2e scenario backed by a fresh local server and mineflayer bot.
 * The bot is disconnected and the server is stopped in a finally block, so a failed assertion
 * never leaves a java process behind.
 */
export function runScenario(
  name: string,
  fn: (context: ScenarioContext) => Promise<void> | void,
  options: ScenarioOptions = {}
): void {
  const version = options.version ?? '1.21.4'
  test(name, async () => {
    const server = await ServerHarness.start({ ...options.server, version })
    let bot: Bot | undefined
    try {
      bot = await BotHarness.connect({ port: server.port, username: options.username, version })
      await fn({ server, bot })
    } finally {
      try {
        if (bot) await disconnectBot(bot)
      } finally {
        await server.stop()
      }
    }
  })
}
