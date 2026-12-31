import { describe, expect, test } from 'vitest'
import { Vec3 } from 'vec3'
import { runScenario } from '../harness/scenario'
import {
  clearArena,
  ladderColumnArena,
  parkourGapArena,
  vineColumnArena,
  waterPoolArena
} from './terrain'
import {
  isWithinBlock,
  waitFor,
  waitForBlockName,
  waitForChunksAround,
  waitUntilGrounded,
  withTimeout
} from './waiters'

describe('phase1 waiters', () => {
  test('withTimeout rejects with the label when the promise never settles', async () => {
    await expect(withTimeout(new Promise(() => {}), 20, 'never')).rejects.toThrow('never timed out after 20ms')
  })

  test('withTimeout resolves with the promise value', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 200, 'fast')).resolves.toBe('ok')
  })

  test('waitFor times out when the predicate stays falsy', async () => {
    await expect(waitFor(() => false, 30, 5)).rejects.toThrow('waitFor timed out')
  })
})

describe('phase1 terrain smoke', () => {
  runScenario('builds parkour, water pool, ladder and vine arenas and clears them', async ({ server, bot }) => {
    const player = bot.username

    const cleared = clearArena(server, player)
    await waitForChunksAround(bot, cleared.start.x, cleared.start.z)
    await waitFor(() => isWithinBlock(bot, cleared.start.x, cleared.start.y, cleared.start.z, 0.2), 5000)
    await waitUntilGrounded(bot)
    expect(await waitForBlockName(bot, new Vec3(0, 99, 0), 'stone')).toBe('stone')
    expect(await waitForBlockName(bot, new Vec3(0, 99, 12), 'stone')).toBe('stone')

    const parkour = parkourGapArena(server, player, 3)
    await waitFor(() => isWithinBlock(bot, parkour.start.x, parkour.start.y, parkour.start.z, 0.2), 5000)
    expect(await waitForBlockName(bot, new Vec3(0, 99, 1), 'air')).toBe('air')
    expect(await waitForBlockName(bot, new Vec3(0, 99, 2), 'air')).toBe('air')
    expect(await waitForBlockName(bot, new Vec3(0, 99, 3), 'stone')).toBe('stone')
    expect(await waitForBlockName(bot, new Vec3(0, 99, parkour.goal.z), 'stone')).toBe('stone')

    const pool = waterPoolArena(server, player)
    await waitFor(() => isWithinBlock(bot, pool.start.x, pool.start.y, pool.start.z, 0.2), 5000)
    expect(await waitForBlockName(bot, new Vec3(0, 98, 5), 'water')).toBe('water')
    expect(await waitForBlockName(bot, new Vec3(0, 99, 5), 'water')).toBe('water')
    expect(await waitForBlockName(bot, new Vec3(-4, 99, 5), 'water')).toBe('water')
    expect(await waitForBlockName(bot, new Vec3(24, 99, 5), 'water')).toBe('water')
    expect(await waitForBlockName(bot, new Vec3(0, 97, 5), 'stone')).toBe('stone')
    expect(await waitForBlockName(bot, new Vec3(0, 99, 3), 'stone')).toBe('stone')
    expect(await waitForBlockName(bot, new Vec3(0, 99, 9), 'stone')).toBe('stone')

    const ladder = ladderColumnArena(server, player)
    await waitFor(() => isWithinBlock(bot, ladder.start.x, ladder.start.y, ladder.start.z, 0.2), 5000)
    const ladderBottom = await waitForBlockName(bot, new Vec3(0, 100, 4), 'ladder')
    expect(ladderBottom).toBe('ladder')
    expect(bot.blockAt(new Vec3(0, 100, 4))?.getProperties().facing).toBe('north')
    expect(await waitForBlockName(bot, new Vec3(0, 104, 4), 'ladder')).toBe('ladder')
    expect(await waitForBlockName(bot, new Vec3(0, 104, 5), 'stone')).toBe('stone')
    expect(await waitForBlockName(bot, new Vec3(0, 99, 5), 'stone')).toBe('stone')

    const vine = vineColumnArena(server, player)
    await waitFor(() => isWithinBlock(bot, vine.start.x, vine.start.y, vine.start.z, 0.2), 5000)
    expect(await waitForBlockName(bot, new Vec3(0, 100, 4), 'vine')).toBe('vine')
    expect(await waitForBlockName(bot, new Vec3(0, 104, 4), 'vine')).toBe('vine')
    expect(await waitForBlockName(bot, new Vec3(0, 104, 5), 'stone')).toBe('stone')
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(bot.blockAt(new Vec3(0, 100, 4))?.name).toBe('vine')
    expect(bot.blockAt(new Vec3(0, 104, 4))?.name).toBe('vine')

    clearArena(server, player)
    expect(await waitForBlockName(bot, new Vec3(0, 100, 4), 'air')).toBe('air')
    expect(await waitForBlockName(bot, new Vec3(0, 104, 5), 'air')).toBe('air')
    expect(await waitForBlockName(bot, new Vec3(0, 99, 0), 'stone')).toBe('stone')
  })
})
