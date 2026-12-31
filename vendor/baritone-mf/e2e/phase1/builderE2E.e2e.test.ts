import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { Vec3 } from 'vec3'
import { StaticSchematic } from '../../src/api/schematic/StaticSchematic'
import { Vec3i } from '../../src/api/Settings'
import { BlockState } from '../../src/utils/BlockState'
import { countItem, markSession, withBaritoneSession } from './support'
import {
  createTempGameLayout,
  giveItems,
  prepareBuilderArena,
  setBlockAndWait,
  teleportAndWait,
  waitForBlocks,
  waitForBuilderDone,
  withE2EServer,
  writeSpongeSchematic
} from './builderE2EHelpers'
import { waitFor } from './waiters'

const STONE = BlockState.fromName('stone')
const DIRT = BlockState.fromName('dirt')

function pattern3x1x3 (): StaticSchematic {
  // StaticSchematic states are indexed [x][z][y].
  const states: BlockState[][][] = new Array(3)
  for (let x = 0; x < 3; x++) {
    states[x] = new Array(3)
    for (let z = 0; z < 3; z++) {
      states[x]![z] = [(x + z) % 2 === 0 ? STONE : DIRT]
    }
  }
  return new StaticSchematic(states)
}

function patternChecks (
  originX: number,
  originY: number,
  originZ: number,
  width: number,
  length: number,
  stateFor: (x: number, z: number) => string
): Array<[number, number, number, string]> {
  const checks: Array<[number, number, number, string]> = []
  for (let x = 0; x < width; x++) {
    for (let z = 0; z < length; z++) {
      checks.push([originX + x, originY, originZ + z, stateFor(x, z)])
    }
  }
  return checks
}

describe('builder E2E (real 1.21.4 server)', () => {
  test('BuilderProcess.build places a StaticSchematic and breaks wrong blocks', async () => {
    await withE2EServer(async (server) => {
      await withBaritoneSession(server, {}, async (session) => {
        const bot = session.bot
        await prepareBuilderArena(server, bot)
        await giveItems(server, bot, [['stone', 16], ['dirt', 16]])

        const origin = new Vec3i(2, 100, 1)
        // Two desired-stone cells start with dirt so the builder must break existing blocks.
        await setBlockAndWait(server, bot, origin.x, origin.y, origin.z, 'dirt')
        await setBlockAndWait(server, bot, origin.x + 2, origin.y, origin.z + 2, 'dirt')

        const mark = markSession(session)
        session.baritone.getBuilderProcess().build('e2e-direct', pattern3x1x3(), origin)
        await waitForBuilderDone(session, mark, 'direct builder build')

        await waitForBlocks(bot, patternChecks(origin.x, origin.y, origin.z, 3, 3,
          (x, z) => (x + z) % 2 === 0 ? 'stone' : 'dirt'))
        expect(countItem(bot, 'stone')).toBeLessThan(16)
        expect(countItem(bot, 'dirt')).toBeLessThan(16)
      })
    })
  }, 180_000)

  test('build command loads a Sponge schematic file and builds at the requested origin', async () => {
    const layout = createTempGameLayout()
    try {
      const states: string[] = []
      // Sponge block data order is (y * length + z) * width + x; 2x1x2 checkerboard.
      for (let z = 0; z < 2; z++) {
        for (let x = 0; x < 2; x++) {
          states.push((x + z) % 2 === 0 ? 'minecraft:stone' : 'minecraft:dirt')
        }
      }
      writeSpongeSchematic(join(layout.schematicsDir, 'cmd_pattern.schem'), {
        width: 2,
        height: 1,
        length: 2,
        states
      })
      await withE2EServer(async (server) => {
        await withBaritoneSession(server, { dataDir: layout.dataDir }, async (session) => {
          const bot = session.bot
          await prepareBuilderArena(server, bot)
          await giveItems(server, bot, [['stone', 8], ['dirt', 8]])

          const mark = markSession(session)
          const command = session.baritone.getCommandManager().execute('build cmd_pattern.schem 2 100 2')
          expect(command).not.toBeNull()
          await waitFor(() => session.logs.slice(mark.logs).some(
            record => record.message.includes('Successfully loaded schematic for building')
          ), 5000)
          await waitForBuilderDone(session, mark, 'build command')

          await waitForBlocks(bot, [
            [2, 100, 2, 'stone'],
            [3, 100, 2, 'dirt'],
            [2, 100, 3, 'dirt'],
            [3, 100, 3, 'stone']
          ])
        })
      })
    } finally {
      layout.cleanup()
    }
  }, 180_000)

  test('sel pos1/pos2 + sel fill builds the selected area', async () => {
    await withE2EServer(async (server) => {
      await withBaritoneSession(server, {}, async (session) => {
        const bot = session.bot
        await prepareBuilderArena(server, bot)
        await giveItems(server, bot, [['stone', 12]])

        const mark = markSession(session)
        const manager = session.baritone.getCommandManager()
        expect(manager.execute('sel pos1 2 100 2')).not.toBeNull()
        expect(manager.execute('sel pos2 4 100 4')).not.toBeNull()
        expect(manager.execute('sel fill stone')).not.toBeNull()
        await waitFor(() => session.logs.slice(mark.logs).some(
          record => record.message === 'Filling now'
        ), 5000)
        await waitForBuilderDone(session, mark, 'sel fill')

        const checks: Array<[number, number, number, string]> = []
        for (let x = 2; x <= 4; x++) {
          for (let z = 2; z <= 4; z++) {
            checks.push([x, 100, z, 'stone'])
          }
        }
        await waitForBlocks(bot, checks)
      })
    })
  }, 180_000)

  test('sel copy + sel paste reproduces a copied region at the new origin', async () => {
    await withE2EServer(async (server) => {
      await withBaritoneSession(server, {}, async (session) => {
        const bot = session.bot
        await prepareBuilderArena(server, bot)
        await giveItems(server, bot, [['stone', 8], ['dirt', 8]])

        // Source region x=2..3, y=100, z=0..1.
        await setBlockAndWait(server, bot, 2, 100, 0, 'stone')
        await setBlockAndWait(server, bot, 3, 100, 0, 'dirt')
        await setBlockAndWait(server, bot, 2, 100, 1, 'dirt')
        await setBlockAndWait(server, bot, 3, 100, 1, 'stone')

        const copyMark = markSession(session)
        const manager = session.baritone.getCommandManager()
        expect(manager.execute('sel pos1 2 100 0')).not.toBeNull()
        expect(manager.execute('sel pos2 3 100 1')).not.toBeNull()
        expect(manager.execute('sel copy')).not.toBeNull()
        await waitFor(() => session.logs.slice(copyMark.logs).some(
          record => record.message === 'Selection copied'
        ), 5000)

        // Copy was issued at feet (0,100,0): clipboardOffset = (2,0,0). Pasting at (0,100,4)
        // therefore builds at (2,100,4).
        await teleportAndWait(server, bot, 0, 100, 4)
        const pasteMark = markSession(session)
        expect(manager.execute('sel paste')).not.toBeNull()
        await waitFor(() => session.logs.slice(pasteMark.logs).some(
          record => record.message === 'Building now'
        ), 5000)
        await waitForBuilderDone(session, pasteMark, 'sel paste')

        await waitForBlocks(bot, [
          [2, 100, 4, 'stone'],
          [3, 100, 4, 'dirt'],
          [2, 100, 5, 'dirt'],
          [3, 100, 5, 'stone'],
          // Source region is untouched.
          [2, 100, 0, 'stone'],
          [3, 100, 0, 'dirt'],
          [2, 100, 1, 'dirt'],
          [3, 100, 1, 'stone']
        ])
        expect(bot.blockAt(new Vec3(2, 100, 4))?.name).toBe('stone')
      })
    })
  }, 180_000)
})
