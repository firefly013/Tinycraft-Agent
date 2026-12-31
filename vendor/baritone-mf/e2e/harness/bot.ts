import mineflayer, { type Bot } from 'mineflayer'
import type { Block } from 'prismarine-block'
import type { Vec3 } from 'vec3'

export type ClientVersion = '1.21.4'

export interface BotConnectOptions {
  port: number
  username?: string
  version?: ClientVersion
  host?: string
  /** Runs synchronously right after createBot, before login/game/chunk events (e.g. loadPlugin). */
  setup?: (bot: Bot) => void
}

export class BotHarness {
  static async connect(options: BotConnectOptions): Promise<Bot> {
    const version = options.version ?? '1.21.4'
    const bot = mineflayer.createBot({
      host: options.host ?? '127.0.0.1',
      port: options.port,
      username: options.username ?? 'BaritoneMFTest',
      version,
      auth: 'offline'
    })
    try {
      options.setup?.(bot)
      await waitForSpawn(bot)
      await bot.waitForChunksToLoad()
    } catch (error) {
      await disconnectBot(bot)
      throw error
    }
    return bot
  }
}

export async function disconnectBot(bot: Bot): Promise<void> {
  const client = (bot as unknown as { _client?: { ended?: boolean } })._client
  if (!client || client.ended) return
  await new Promise<void>((resolve) => {
    bot.once('end', () => resolve())
    bot.quit()
  })
}

export async function waitForBlock(bot: Bot, position: Vec3, name: string): Promise<Block> {
  for (;;) {
    const block = bot.blockAt(position)
    if (block && block.name === name) return block
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

function describeReason(reason: unknown): string {
  if (typeof reason === 'string') return reason
  try {
    return JSON.stringify(reason) ?? String(reason)
  } catch {
    // Non-serializable reason from the server; fall back to its string form.
    return String(reason)
  }
}

function waitForSpawn(bot: Bot): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false
    const cleanup = (): void => {
      bot.off('spawn', onSpawn)
      bot.off('error', onError)
      bot.off('kicked', onKicked)
      bot.off('end', onEnd)
    }
    const onSpawn = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }
    const onError = (error: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const onKicked = (reason: unknown): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(`bot was kicked before spawn: ${describeReason(reason)}`))
    }
    const onEnd = (reason: unknown): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(`connection ended before spawn: ${describeReason(reason)}`))
    }
    bot.once('spawn', onSpawn)
    bot.once('error', onError)
    bot.once('kicked', onKicked)
    bot.once('end', onEnd)
  })
}
