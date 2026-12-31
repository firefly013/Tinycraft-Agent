// Extended real-server E2E coverage for processes and build inputs not exercised elsewhere:
// litematica file loading through BuilderProcess, mining mixed block types with automatic tool
// switching, carrot/nether wart harvest+replant and farm range/waypoint selection.

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import { ServerHarness } from '../harness/server'
import { compressedNbt, litematicaRoot } from '../../test/schematic/nbtFixtures'
import {
  STAND_Y,
  assertNoCalcFailed,
  assertNoUnhandled,
  blockNameAt,
  blockPropsAt,
  describeBot,
  prepareArena,
  sleep,
  waitForLog
} from './extendedHelpers'
import {
  createTempGameLayout,
  giveItems,
  waitForBuilderDone,
  waitForBlocks
} from './builderE2EHelpers'
import {
  countItem,
  markSession,
  setSettings,
  waitForItemCount,
  withBaritoneSession,
  type BaritoneSession,
  type SessionMark
} from './support'
import { waitFor, waitForBlockName } from './waiters'

interface BlockTransition {
  pos: { x: number, y: number, z: number }
  oldName: string
  newName: string
  oldAge: number | null
  newAge: number | null
}

function trackBlockUpdates (
  bot: Bot,
  accept: (pos: { x: number, y: number, z: number }) => boolean
): { transitions: BlockTransition[]; stop(): void } {
  const transitions: BlockTransition[] = []
  const listener = (oldBlock: unknown, newBlock: unknown): void => {
    const oldTyped = oldBlock as { position?: { x: number, y: number, z: number }; name?: string; getProperties?: () => Record<string, unknown> } | null
    const newTyped = newBlock as { position?: { x: number, y: number, z: number }; name?: string; getProperties?: () => Record<string, unknown> } | null
    const rawPos = newTyped?.position ?? oldTyped?.position
    if (rawPos === undefined || rawPos === null) return
    const pos = { x: rawPos.x, y: rawPos.y, z: rawPos.z }
    if (!accept(pos)) return
    const oldProps = oldTyped?.getProperties?.() ?? {}
    const newProps = newTyped?.getProperties?.() ?? {}
    transitions.push({
      pos,
      oldName: oldTyped?.name ?? 'unknown',
      newName: newTyped?.name ?? 'unknown',
      oldAge: oldProps.age === undefined ? null : Number(oldProps.age),
      newAge: newProps.age === undefined ? null : Number(newProps.age)
    })
  }
  ;(bot as unknown as { on(event: string, fn: (...args: unknown[]) => void): void }).on('blockUpdate', listener)
  return {
    transitions,
    stop: () => {
      ;(bot as unknown as { removeListener(event: string, fn: (...args: unknown[]) => void): void })
        .removeListener('blockUpdate', listener)
    }
  }
}

function sameBlock (a: { x: number, y: number, z: number }, b: { x: number, y: number, z: number }): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z
}

function ageAt (bot: Bot, pos: Vec3): number | null {
  const age = blockPropsAt(bot, pos).age
  return age === undefined ? null : Number(age)
}

function describeCropFarm (session: BaritoneSession, mark: SessionMark, label: string): string {
  return `${label}: logs=[${session.logs.slice(mark.logs).map(l => l.message).slice(-12).join(' | ')}] ` +
    `events=[${session.events.slice(mark.events).join(', ')}] ${describeBot(session)}`
}

describe('extra process E2E (real 1.21.4 server)', () => {
  let server: ServerHarness

  beforeAll(async () => {
    server = await ServerHarness.start({ version: '1.21.4' })
  }, 180_000)

  afterAll(async () => {
    await server.stop()
  })

  test('litematica file command loads a v7 .litematic schematic and BuilderProcess places it', async () => {
    const layout = createTempGameLayout()
    try {
      writeFileSync(
        join(layout.schematicsDir, 'sample.litematic'),
        compressedNbt(litematicaRoot({
          version: 7,
          regions: {
            main: {
              position: { x: 0, y: 0, z: 0 },
              size: { x: 2, y: 1, z: 2 },
              palette: [{ name: 'minecraft:stone' }, { name: 'minecraft:dirt' }],
              indices: [0, 1, 1, 0]
            }
          }
        }))
      )
      await withBaritoneSession(server, { dataDir: layout.dataDir }, async (session) => {
        const bot = session.bot
        await prepareArena(server, bot, { clearEntities: true })
        await giveItems(server, bot, [['stone', 8], ['dirt', 8]])
        const cm = session.baritone.getCommandManager()
        const builder = session.baritone.getBuilderProcess()

        const mark = markSession(session)
        const command = cm.execute('litematica sample.litematic 2 100 2')
        expect(command).not.toBeNull()
        expect(await (async () => {
          await waitForLog(session, mark, 'Successfully loaded schematic for building', 5000, 'litematica command')
          return true
        })()).toBe(true)
        await waitFor(() => builder.isActive(), 5000).catch(() => {
          throw new Error(`BuilderProcess did not activate after litematica command: ${describeBot(session)}`)
        })
        await waitForBuilderDone(session, mark, 'litematica build')

        await waitForBlocks(bot, [
          [2, STAND_Y, 2, 'stone'],
          [3, STAND_Y, 2, 'dirt'],
          [2, STAND_Y, 3, 'dirt'],
          [3, STAND_Y, 3, 'stone']
        ])
        expect(countItem(bot, 'stone')).toBe(6)
        expect(countItem(bot, 'dirt')).toBe(6)
        expect(session.logs.slice(mark.logs).some(record =>
          record.message.includes('Origin: BetterBlockPos{x=2,y=100,z=2}'))).toBe(true)
        assertNoCalcFailed(session, mark, 'litematica build')
        assertNoUnhandled(session, mark, 'litematica build')
      })
    } finally {
      layout.cleanup()
    }
  }, 90_000)

  test('mine 4 with oak_log and cobblestone switches tools automatically and stops at the requested quantity', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot, { clearEntities: true })
      // The arena floor is made of stone, so mine cobblestone instead of stone to keep the
      // scan targets limited to the four placed blocks.
      const logs = [new Vec3(4, STAND_Y + 1, 6), new Vec3(4, STAND_Y + 2, 6)]
      const stones = [new Vec3(5, STAND_Y + 1, 6), new Vec3(5, STAND_Y + 2, 6)]
      for (const pos of logs) server.sendCommand(`setblock ${pos.x} ${pos.y} ${pos.z} oak_log`)
      for (const pos of stones) server.sendCommand(`setblock ${pos.x} ${pos.y} ${pos.z} cobblestone`)
      await waitForBlockName(bot, logs[0]!, 'oak_log')
      await waitForBlockName(bot, stones[1]!, 'cobblestone')
      // Slot 0 starts on dirt; autoTool has to select the axe and pickaxe from the hotbar.
      await giveItems(server, bot, [['dirt', 1], ['iron_axe', 1], ['iron_pickaxe', 1]])

      const heldNames: string[] = []
      const onHeld = (...args: unknown[]): void => {
        const item = args[0] as { name?: string } | null | undefined
        if (item?.name !== undefined) heldNames.push(item.name)
      }
      ;(bot as unknown as { on(event: string, fn: (...args: unknown[]) => void): void })
        .on('heldItemChanged', onHeld)

      const cm = session.baritone.getCommandManager()
      const mineProcess = session.baritone.getMineProcess()
      const pb = session.baritone.getPathingBehavior()
      const mark = markSession(session)
      expect(cm.execute('mine 4 oak_log cobblestone')).not.toBeNull()
      await waitForLog(session, mark, 'Mining [', 5000, 'mixed mine command')
      try {
        await waitFor(() => {
          return !mineProcess.isActive() && !pb.isPathing() && pb.getCurrent() === null && pb.getInProgress() === null
        }, 45_000)
      } catch (error) {
        throw new Error(
          `mixed mine did not finish: oak_log=${countItem(bot, 'oak_log')} cobble=${countItem(bot, 'cobblestone')} ` +
          `held=[${heldNames.join(',')}] ${describeBot(session)}`,
          { cause: error }
        )
      } finally {
        ;(bot as unknown as { removeListener(event: string, fn: (...args: unknown[]) => void): void })
          .removeListener('heldItemChanged', onHeld)
      }

      for (const pos of [...logs, ...stones]) {
        expect(blockNameAt(bot, pos)).toBe('air')
      }
      expect(countItem(bot, 'oak_log')).toBe(2)
      expect(countItem(bot, 'cobblestone')).toBe(2)
      expect(heldNames).toContain('iron_axe')
      expect(heldNames).toContain('iron_pickaxe')
      expect(session.logs.slice(mark.logs).some(record => record.message.startsWith('Have 4 valid items'))).toBe(true)
      const axe = bot.inventory.items().find(item => item.name === 'iron_axe') as unknown as { durabilityUsed?: number } | undefined
      const pickaxe = bot.inventory.items().find(item => item.name === 'iron_pickaxe') as unknown as { durabilityUsed?: number } | undefined
      expect(axe?.durabilityUsed ?? 0).toBeGreaterThan(0)
      expect(pickaxe?.durabilityUsed ?? 0).toBeGreaterThan(0)
      assertNoCalcFailed(session, mark, 'mixed mine')
      assertNoUnhandled(session, mark, 'mixed mine')
    })
  }, 75_000)

  test('farm harvests mature carrots and replants them on the same farmland', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      server.sendCommand('gamerule randomTickSpeed 0')
      await prepareArena(server, bot, { clearEntities: true })
      const cropPos = new Vec3(1, STAND_Y, 1)
      server.sendCommand(`setblock 1 ${STAND_Y - 2} 1 stone`)
      server.sendCommand(`setblock 1 ${STAND_Y - 1} 1 farmland[moisture=7]`)
      server.sendCommand(`setblock 1 ${STAND_Y} 1 carrots[age=7]`)
      server.sendCommand(`give ${bot.username} carrot 8`)
      await waitForBlockName(bot, cropPos, 'carrots')
      await waitForItemCount(bot, 'carrot', 8)
      const tracker = trackBlockUpdates(bot, pos => sameBlock(pos, cropPos))
      const mark = markSession(session)
      const farm = session.baritone.getFarmProcess()
      try {
        expect(session.baritone.getCommandManager().execute('farm')).not.toBeNull()
        await waitForLog(session, mark, 'Farming', 5000, 'carrot farm')
        try {
          await waitFor(() => {
            const replanted = blockNameAt(bot, cropPos) === 'carrots' && ageAt(bot, cropPos) === 0 &&
              tracker.transitions.some(t => t.newName === 'air')
            return replanted && !farm.isActive()
          }, 30_000)
        } catch (error) {
          throw new Error(
            `${describeCropFarm(session, mark, 'carrot farm')} crop=${blockNameAt(bot, cropPos)} ` +
            `age=${String(ageAt(bot, cropPos))} transitions=${JSON.stringify(tracker.transitions)}`,
            { cause: error }
          )
        }
        expect(blockNameAt(bot, cropPos)).toBe('carrots')
        expect(ageAt(bot, cropPos)).toBe(0)
        expect(tracker.transitions.some(t => t.newName === 'air')).toBe(true)
        expect(tracker.transitions.some(t => t.newName === 'carrots' && t.newAge === 0)).toBe(true)
        expect(blockNameAt(bot, new Vec3(1, STAND_Y - 1, 1))).toBe('farmland')
        expect(countItem(bot, 'carrot')).toBeGreaterThanOrEqual(7)
        expect(countItem(bot, 'carrot')).toBeLessThanOrEqual(8)
        assertNoCalcFailed(session, mark, 'carrot farm')
        assertNoUnhandled(session, mark, 'carrot farm')
      } finally {
        tracker.stop()
        server.sendCommand('gamerule randomTickSpeed 3')
      }
    })
  }, 60_000)

  test('farm with replantNetherWart harvests mature nether wart and replants it on soul sand', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      server.sendCommand('gamerule randomTickSpeed 0')
      await prepareArena(server, bot, { clearEntities: true })
      const cropPos = new Vec3(1, STAND_Y, 1)
      server.sendCommand(`setblock 1 ${STAND_Y - 1} 1 soul_sand`)
      server.sendCommand(`setblock 1 ${STAND_Y} 1 nether_wart[age=3]`)
      server.sendCommand(`give ${bot.username} nether_wart 8`)
      await waitForBlockName(bot, cropPos, 'nether_wart')
      await waitForItemCount(bot, 'nether_wart', 8)
      setSettings(session, { replantNetherWart: true })
      const tracker = trackBlockUpdates(bot, pos => sameBlock(pos, cropPos))
      const mark = markSession(session)
      const farm = session.baritone.getFarmProcess()
      try {
        expect(session.baritone.getCommandManager().execute('farm')).not.toBeNull()
        await waitForLog(session, mark, 'Farming', 5000, 'nether wart farm')
        try {
          await waitFor(() => {
            const replanted = blockNameAt(bot, cropPos) === 'nether_wart' && ageAt(bot, cropPos) === 0 &&
              tracker.transitions.some(t => t.newName === 'air')
            return replanted && !farm.isActive()
          }, 30_000)
        } catch (error) {
          throw new Error(
            `${describeCropFarm(session, mark, 'nether wart farm')} crop=${blockNameAt(bot, cropPos)} ` +
            `age=${String(ageAt(bot, cropPos))} transitions=${JSON.stringify(tracker.transitions)}`,
            { cause: error }
          )
        }
        expect(blockNameAt(bot, cropPos)).toBe('nether_wart')
        expect(ageAt(bot, cropPos)).toBe(0)
        expect(tracker.transitions.some(t => t.newName === 'air')).toBe(true)
        expect(blockNameAt(bot, new Vec3(1, STAND_Y - 1, 1))).toBe('soul_sand')
        expect(countItem(bot, 'nether_wart')).toBeGreaterThanOrEqual(7)
        expect(countItem(bot, 'nether_wart')).toBeLessThanOrEqual(8)
        assertNoCalcFailed(session, mark, 'nether wart farm')
        assertNoUnhandled(session, mark, 'nether wart farm')
      } finally {
        tracker.stop()
        server.sendCommand('gamerule randomTickSpeed 3')
      }
    })
  }, 60_000)

  test('farm range and waypoint origin restrict which mature crops are harvested', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      await prepareArena(server, bot, { clearEntities: true })
      const nearPos = new Vec3(1, STAND_Y, 1)
      const farPos = new Vec3(8, STAND_Y, 8)
      server.sendCommand(`setblock ${nearPos.x} ${nearPos.y - 1} ${nearPos.z} dirt`)
      server.sendCommand(`setblock ${farPos.x} ${farPos.y - 1} ${farPos.z} dirt`)
      server.sendCommand(`setblock ${nearPos.x} ${nearPos.y} ${nearPos.z} pumpkin`)
      server.sendCommand(`setblock ${farPos.x} ${farPos.y} ${farPos.z} pumpkin`)
      await waitForBlockName(bot, nearPos, 'pumpkin')
      await waitForBlockName(bot, farPos, 'pumpkin')
      await giveItems(server, bot, [['iron_axe', 1]])
      await waitForItemCount(bot, 'iron_axe', 1)
      setSettings(session, { replantCrops: false })

      const cm = session.baritone.getCommandManager()
      const farm = session.baritone.getFarmProcess()
      const mark = markSession(session)
      expect(cm.execute('farm 5')).not.toBeNull()
      await waitForLog(session, mark, 'Farming', 5000, 'farm 5')
      try {
        await waitFor(() => blockNameAt(bot, nearPos) === 'air' && !farm.isActive(), 30_000)
      } catch (error) {
        throw new Error(
          `${describeCropFarm(session, mark, 'farm 5')} near=${blockNameAt(bot, nearPos)} ` +
          `far=${blockNameAt(bot, farPos)}`, { cause: error }
        )
      }
      expect(blockNameAt(bot, nearPos)).toBe('air')
      expect(blockNameAt(bot, farPos)).toBe('pumpkin')

      // Save a waypoint at the far pumpkin and farm around that waypoint with range 5.
      cm.execute('waypoints save farmbase 8 100 8')
      await sleep(200)
      const secondMark = markSession(session)
      expect(cm.execute('farm 5 farmbase')).not.toBeNull()
      await waitForLog(session, secondMark, 'Farming', 5000, 'farm 5 farmbase')
      try {
        await waitFor(() => blockNameAt(bot, farPos) === 'air' && !farm.isActive(), 30_000)
      } catch (error) {
        throw new Error(
          `${describeCropFarm(session, secondMark, 'farm 5 farmbase')} far=${blockNameAt(bot, farPos)}`,
          { cause: error }
        )
      }
      expect(blockNameAt(bot, farPos)).toBe('air')
      assertNoCalcFailed(session, mark, 'farm range/waypoint')
      assertNoUnhandled(session, mark, 'farm range/waypoint')
    })
  }, 60_000)
})
