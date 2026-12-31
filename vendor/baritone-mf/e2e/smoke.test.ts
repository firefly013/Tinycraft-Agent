import { describe, expect, test } from 'vitest'
import { Vec3 } from 'vec3'
import { ServerHarness } from './harness/server'
import { BotHarness, disconnectBot, waitForBlock } from './harness/bot'
import { runScenario } from './harness/scenario'

describe('e2e smoke', () => {
  test('server boots, bot joins offline, setblock is visible, server stops cleanly', async () => {
    const server = await ServerHarness.start({ version: '1.21.4' })
    try {
      expect(server.port).toBeGreaterThan(0)
      const bot = await BotHarness.connect({
        port: server.port,
        username: 'BaritoneMFTest',
        version: '1.21.4'
      })
      try {
        expect(bot.username).toBe('BaritoneMFTest')
        expect(bot.entity).toBeTruthy()
        await bot.waitForChunksToLoad()

        server.sendCommand('setblock 0 100 0 stone')
        const block = await waitForBlock(bot, new Vec3(0, 100, 0), 'stone')
        expect(block.name).toBe('stone')

        const joinLine = await server.waitForConsoleLine(/joined the game/)
        expect(joinLine).toContain('BaritoneMFTest')

        const stopping = server.waitForConsoleLine(/Stopping the server/)
        await server.stop()
        expect(await stopping).toContain('Stopping the server')
        expect(server.isRunning).toBe(false)
        expect(() => server.sendCommand('list')).toThrow()
      } finally {
        await disconnectBot(bot)
      }
    } finally {
      await server.stop()
    }
  })

  let scenarioServer: ServerHarness | undefined

  runScenario('runScenario wires server + bot', async ({ server, bot }) => {
    scenarioServer = server
    expect(bot.username).toBe('BaritoneMFTest')
    expect(server.isRunning).toBe(true)
    server.sendCommand('setblock 1 100 1 dirt')
    const block = await waitForBlock(bot, new Vec3(1, 100, 1), 'dirt')
    expect(block.name).toBe('dirt')
  })

  test('runScenario cleaned up the server after the scenario', () => {
    expect(scenarioServer).toBeDefined()
    expect(scenarioServer!.isRunning).toBe(false)
  })
})
