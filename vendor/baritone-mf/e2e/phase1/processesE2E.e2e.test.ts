import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import { PathEvent } from '../../src/api/event/events/PathEvent'
import { GoalBlock } from '../../src/api/pathing/goals'
import { BotHarness, disconnectBot } from '../harness/bot'
import { ServerHarness } from '../harness/server'
import { digThroughWallArena, FLOOR_Y, STAND_Y } from './terrain'
import {
  farmCocoaArena,
  farmPumpkinArena,
  farmWheatPlantingArena,
  giveItem,
  mineOreArena,
  blockTargetArena,
  exploreGroundArena,
  resetProcessArena
} from './processesTerrain'
import {
  countItem,
  feetBlock,
  markSession,
  prepareStart,
  setSettings,
  waitBlocks,
  waitForItemCount,
  withBaritoneSession,
  type BaritoneSession,
  type SessionMark
} from './support'
import {
  isWithinBlock,
  waitFor,
  waitForBlockName,
  waitForChunksAround,
  waitUntilGrounded
} from './waiters'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function blockNameAt (bot: Bot, pos: Vec3): string {
  return bot.blockAt(pos)?.name ?? 'unloaded'
}

function blockAgeAt (bot: Bot, pos: Vec3): number | null {
  const block = bot.blockAt(pos)
  if (block === null || block === undefined) return null
  const props = (block as unknown as { getProperties?: () => Record<string, unknown> }).getProperties?.() ?? {}
  const age = props.age
  return age === undefined ? null : Number(age)
}

function messagesSince (session: BaritoneSession, mark: SessionMark): string[] {
  return session.logs.slice(mark.logs).map(record => record.message)
}

function assertNoUnhandled (session: BaritoneSession, mark: SessionMark, label: string): void {
  const bad = messagesSince(session, mark).filter(message =>
    message.includes('An unhandled exception occurred')
  )
  if (bad.length > 0) {
    throw new Error(`${label}: unhandled command exception logged: ${bad.join(' | ')}`)
  }
}

function assertNoCalcFailed (session: BaritoneSession, mark: SessionMark, label: string): void {
  const events = session.events.slice(mark.events)
  const failed = events.filter(
    event => event === PathEvent.CALC_FAILED || event === PathEvent.NEXT_CALC_FAILED
  )
  if (failed.length > 0) {
    const pb = session.baritone.getPathingBehavior()
    const command = session.baritone.getPathingControlManager().mostRecentCommand()
    throw new Error(
      `${label}: CALC_FAILED/NEXT_CALC_FAILED emitted ${failed.length} time(s); events=[${events.join(', ')}] ` +
      `pathGoal=${String(pb.getGoal())} ` +
      `command=${command === null ? 'null' : `${command.commandType} ${String(command.goal)}`} ` +
      `logs=[${messagesSince(session, mark).slice(-12).join(' | ')}]`
    )
  }
}

async function waitForLog (
  session: BaritoneSession,
  mark: SessionMark,
  substring: string,
  timeoutMs: number,
  label: string
): Promise<void> {
  try {
    await waitFor(() => messagesSince(session, mark).some(message => message.includes(substring)), timeoutMs)
  } catch (error) {
    throw new Error(
      `${label}: log '${substring}' not seen within ${timeoutMs}ms; logs=[${messagesSince(session, mark)
        .slice(-12)
        .join(' | ')}]: ${(error as Error).message}`
    )
  }
}

function describeSession (session: BaritoneSession): string {
  const p = session.bot.entity.position
  return `pos=(${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}) onGround=${String(session.bot.entity.onGround)} ` +
    `logs=[${session.logs.slice(-8).map(l => l.message).join(' | ')}]`
}

interface BlockTransition {
  pos: { x: number; y: number; z: number }
  oldName: string
  newName: string
  oldAge: number | null
  newAge: number | null
}

interface BlockUpdateTracker {
  transitions: BlockTransition[]
  stop(): void
}

function trackBlockUpdates (bot: Bot, accept: (pos: { x: number; y: number; z: number }) => boolean): BlockUpdateTracker {
  const transitions: BlockTransition[] = []
  const listener = (oldBlock: unknown, newBlock: unknown): void => {
    const oldTyped = oldBlock as { position?: { x: number; y: number; z: number }; name?: string; getProperties?: () => Record<string, unknown> } | null
    const newTyped = newBlock as { position?: { x: number; y: number; z: number }; name?: string; getProperties?: () => Record<string, unknown> } | null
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

function sameBlock (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z
}

function footBlockDistanceSq (bot: Bot, target: { x: number; y: number; z: number }): number {
  const feet = feetBlock(bot)
  const dx = feet.x - target.x
  const dy = feet.y - target.y
  const dz = feet.z - target.z
  return dx * dx + dy * dy + dz * dz
}

function goalGetToBlockInGoal (feet: { x: number; y: number; z: number }, target: { x: number; y: number; z: number }): boolean {
  const dx = Math.abs(feet.x - target.x)
  const dy = feet.y - target.y
  const dz = Math.abs(feet.z - target.z)
  return dx + Math.abs(dy < 0 ? dy + 1 : dy) + dz <= 1
}

describe('process command E2E scenarios (real 1.21.4 server)', () => {
  let server: ServerHarness

  beforeAll(async () => {
    server = await ServerHarness.start({ version: '1.21.4' })
  }, 180_000)

  afterAll(async () => {
    await server.stop()
  })

  test('process R6-1: mine command mines requested iron ore quantity and stops', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      const player = bot.username
      const arena = mineOreArena(server, player)
      await prepareStart(bot, arena.start)
      await waitBlocks(
        bot,
        arena.orePositions.map(pos => [pos.x, pos.y, pos.z, 'iron_ore'] as const)
      )
      await waitForItemCount(bot, 'iron_pickaxe', 1)

      const mark = markSession(session)
      const mineProcess = session.baritone.getMineProcess()
      const command = session.baritone.getCommandManager().execute('mine 4 iron_ore')
      expect(command).not.toBeNull()
      await waitForLog(session, mark, 'Mining [', 5000, 'R6-1 mine command')

      try {
        await waitFor(() => {
          const pb = session.baritone.getPathingBehavior()
          return !mineProcess.isActive() && !pb.isPathing() && pb.getCurrent() === null && pb.getInProgress() === null
        }, 45_000)
      } catch (error) {
        throw new Error(
          `R6-1 mine did not complete: active=${String(mineProcess.isActive())} ` +
          `pathing=${String(session.baritone.getPathingBehavior().isPathing())} rawIron=${countItem(bot, 'raw_iron')} ` +
          `${describeSession(session)}: ${(error as Error).message}`
        )
      }

      expect(countItem(bot, 'raw_iron')).toBeGreaterThanOrEqual(4)
      for (const pos of arena.orePositions) {
        expect(blockNameAt(bot, pos)).toBe('air')
      }
      // Shaft floor stayed intact under the ore columns.
      expect(blockNameAt(bot, new Vec3(4, FLOOR_Y, 6))).toBe('stone')
      expect(blockNameAt(bot, new Vec3(5, FLOOR_Y, 6))).toBe('stone')
      expect(bot.entity.onGround).toBe(true)
      expect(messagesSince(session, mark).some(message => message.startsWith('Have 4 valid items'))).toBe(true)
      assertNoCalcFailed(session, mark, 'R6-1')
      assertNoUnhandled(session, mark, 'R6-1')
    })
  }, 60_000)

  test('process R6-2a: goto block reaches adjacent and stops', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      const player = bot.username
      const targetPos = new Vec3(8, STAND_Y, 8)
      const arena = blockTargetArena(server, player, 'oak_log', targetPos)
      await prepareStart(bot, arena.start)
      await waitForBlockName(bot, targetPos, 'oak_log')

      const mark = markSession(session)
      const getToBlock = session.baritone.getGetToBlockProcess()
      const command = session.baritone.getCommandManager().execute('goto oak_log')
      expect(command).not.toBeNull()
      await waitFor(() => getToBlock.isActive(), 5000).catch(() => {
        throw new Error(`R6-2a GetToBlockProcess did not activate: ${describeSession(session)}`)
      })

      try {
        await waitFor(() => {
          const pb = session.baritone.getPathingBehavior()
          return !getToBlock.isActive() && !pb.isPathing() && pb.getCurrent() === null &&
            bot.entity.onGround === true && goalGetToBlockInGoal(feetBlock(bot), targetPos)
        }, 30_000)
      } catch (error) {
        throw new Error(
          `R6-2a goto oak_log did not finish adjacent: active=${String(getToBlock.isActive())} ` +
          `feet=${JSON.stringify(feetBlock(bot))} ${describeSession(session)}: ${(error as Error).message}`
        )
      }

      expect(goalGetToBlockInGoal(feetBlock(bot), targetPos)).toBe(true)
      expect(blockNameAt(bot, targetPos)).toBe('oak_log')
      expect(bot.entity.onGround).toBe(true)
      assertNoCalcFailed(session, mark, 'R6-2a')
      assertNoUnhandled(session, mark, 'R6-2a')
    })
  }, 60_000)

  test('process R6-2b: goto chest arrives, right-clicks and opens the container', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      const player = bot.username
      const targetPos = new Vec3(8, STAND_Y, 8)
      const arena = blockTargetArena(server, player, 'chest', targetPos)
      await prepareStart(bot, arena.start)
      await waitForBlockName(bot, targetPos, 'chest')

      let openedWindow: { id?: number; type?: unknown } | null = null
      const onWindowOpen = (...args: unknown[]): void => {
        openedWindow = (args[0] as { id?: number; type?: unknown } | undefined) ?? null
      }
      ;(bot as unknown as { on(event: string, fn: (...args: unknown[]) => void): void }).on('windowOpen', onWindowOpen)

      const mark = markSession(session)
      const getToBlock = session.baritone.getGetToBlockProcess()
      const command = session.baritone.getCommandManager().execute('goto chest')
      expect(command).not.toBeNull()
      try {
        await waitFor(() => {
          const pb = session.baritone.getPathingBehavior()
          return openedWindow !== null && !getToBlock.isActive() && !pb.isPathing() &&
            pb.getCurrent() === null && bot.entity.onGround === true &&
            goalGetToBlockInGoal(feetBlock(bot), targetPos)
        }, 30_000)
      } catch (error) {
        throw new Error(
          `R6-2b goto chest did not open: opened=${String(openedWindow !== null)} active=${String(getToBlock.isActive())} ` +
          `feet=${JSON.stringify(feetBlock(bot))} ${describeSession(session)}: ${(error as Error).message}`
        )
      }

      expect(goalGetToBlockInGoal(feetBlock(bot), targetPos)).toBe(true)
      expect((openedWindow as { id?: number } | null)?.id).not.toBe(0)
      const logs = messagesSince(session, mark)
      expect(logs.some(message => message.includes('Right click timed out'))).toBe(false)
      expect(logs.some(message => message.includes('Arrived but failed to right click open'))).toBe(false)
      assertNoCalcFailed(session, mark, 'R6-2b')
      assertNoUnhandled(session, mark, 'R6-2b')

      ;(bot as unknown as { removeListener(event: string, fn: (...args: unknown[]) => void): void })
        .removeListener('windowOpen', onWindowOpen)
      const currentWindow = (bot as unknown as { currentWindow?: { id: number } | null }).currentWindow
      if (currentWindow !== null && currentWindow !== undefined) {
        ;(bot as unknown as { closeWindow(window: unknown): Promise<void> }).closeWindow(currentWindow)
      }
    })
  }, 60_000)

  test('process R6-3a: follow entity command follows a cow, teleports, and cancels', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      const player = bot.username
      const arena = resetProcessArena(server, player)
      await prepareStart(bot, arena.start)

      const cowEntities = (): Array<{ name?: string; position?: Vec3 }> => {
        const entities = (bot as unknown as { entities: Record<string, { name?: string; position?: Vec3 }> }).entities
        return Object.values(entities).filter(entity => entity.name === 'cow' && entity.position !== undefined)
      }
      // The superflat world can contain naturally spawned cows on the ground below; clear them
      // so `follow entity cow` and the teleport selector address only this scenario's cow.
      await waitFor(() => cowEntities().length === 0, 5000).catch(() => {
        throw new Error(`R6-3a stray cows remained after reset: ${describeSession(session)}`)
      })
      server.sendCommand('summon minecraft:cow 8.5 100 8.5 {NoAI:1b,Tags:["r6cow"]}')
      const cowSpot = new Vec3(8, STAND_Y, 8)
      await waitFor(() => {
        const cow = cowEntities()[0]
        return cow !== undefined && cow.position!.distanceTo(new Vec3(8.5, STAND_Y, 8.5)) < 1
      }, 5000).catch(() => {
        throw new Error(`R6-3a cow did not appear at the arena spot: ${describeSession(session)}`)
      })

      try {
        const mark = markSession(session)
        const follow = session.baritone.getFollowProcess()
        const command = session.baritone.getCommandManager().execute('follow entity cow')
        expect(command).not.toBeNull()
        await waitForLog(session, mark, 'Following these types of entities:', 5000, 'R6-3a follow')
        await waitFor(() => follow.isActive(), 5000).catch(() => {
          throw new Error(`R6-3a FollowProcess did not activate: ${describeSession(session)}`)
        })

        try {
          await waitFor(() => footBlockDistanceSq(bot, cowSpot) <= 9, 30_000)
        } catch (error) {
          throw new Error(
            `R6-3a bot did not approach cow: feet=${JSON.stringify(feetBlock(bot))} ` +
            `cows=${cowEntities().map(cow => cow.position!.toString()).join(',')} ${describeSession(session)}: ${(error as Error).message}`
          )
        }
        const following = follow.following()
        expect(following !== null && following.some(entity => entity.getType?.() === 'minecraft:cow')).toBe(true)
        expect(footBlockDistanceSq(bot, cowSpot)).toBeLessThanOrEqual(9)

        // Teleport the tagged cow and verify the process re-paths toward the new position.
        const secondSpot = new Vec3(16, STAND_Y, 16)
        server.sendCommand('tp @e[tag=r6cow,limit=1] 16.5 100 16.5')
        try {
          await waitFor(() => footBlockDistanceSq(bot, secondSpot) <= 9, 30_000)
        } catch (error) {
          throw new Error(
            `R6-3a bot did not follow teleported cow: feet=${JSON.stringify(feetBlock(bot))} ` +
            `cows=${cowEntities().map(cow => cow.position!.toString()).join(',')} ${describeSession(session)}: ${(error as Error).message}`
          )
        }
        expect(follow.isActive()).toBe(true)

        // Direct cancel clears the FollowProcess; pathing stops and the bot ignores the cow again.
        follow.cancel()
        expect(follow.isActive()).toBe(false)
        const pb = session.baritone.getPathingBehavior()
        await waitFor(() => !pb.isPathing() && pb.getCurrent() === null && pb.getInProgress() === null, 5000)
        await sleep(300)
        const stoppedAt = bot.entity.position.clone()
        server.sendCommand('tp @e[tag=r6cow,limit=1] 4.5 100 20.5')
        await sleep(1500)
        expect(bot.entity.position.distanceTo(stoppedAt)).toBeLessThan(0.5)
        expect(pb.isPathing()).toBe(false)
        assertNoCalcFailed(session, mark, 'R6-3a')
        assertNoUnhandled(session, mark, 'R6-3a')
      } finally {
        server.sendCommand('kill @e[tag=r6cow]')
      }
    })
  }, 60_000)

  test('process R6-3b: follow player command follows a second player and cancel command stops it', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      const player = bot.username
      const arena = resetProcessArena(server, player)
      await prepareStart(bot, arena.start)

      const targetName = `R6Target${Date.now() % 100000}`
      const target = await BotHarness.connect({ port: server.port, username: targetName })
      try {
        server.sendCommand(`tp ${targetName} 8.5 100 8.5`)
        const firstSpot = new Vec3(8, STAND_Y, 8)
        await waitFor(() => {
          const entities = (bot as unknown as { entities: Record<string, { name?: string; username?: string; position?: Vec3 }> }).entities
          const targetEntity = Object.values(entities).find(entity =>
            entity.name === 'player' && entity.username === targetName && entity.position !== undefined)
          return targetEntity?.position !== undefined &&
            targetEntity.position.distanceTo(new Vec3(8.5, STAND_Y, 8.5)) < 1
        }, 10_000).catch(() => {
          throw new Error(`R6-3b target player entity not visible at arena spot: ${describeSession(session)}`)
        })

        const mark = markSession(session)
        const follow = session.baritone.getFollowProcess()
        const command = session.baritone.getCommandManager().execute(`follow player ${targetName}`)
        expect(command).not.toBeNull()
        await waitForLog(session, mark, 'Following these entities:', 5000, 'R6-3b follow player')
        try {
          await waitFor(() => footBlockDistanceSq(bot, firstSpot) <= 9, 30_000)
        } catch (error) {
          throw new Error(
            `R6-3b bot did not approach player: feet=${JSON.stringify(feetBlock(bot))} ` +
            `${describeSession(session)}: ${(error as Error).message}`
          )
        }
        const following = follow.following()
        expect(following !== null && following.some(entity => entity.getName() === targetName)).toBe(true)

        const secondSpot = new Vec3(16, STAND_Y, 16)
        server.sendCommand(`tp ${targetName} 16.5 100 16.5`)
        try {
          await waitFor(() => footBlockDistanceSq(bot, secondSpot) <= 9, 30_000)
        } catch (error) {
          throw new Error(
            `R6-3b bot did not follow teleported player: feet=${JSON.stringify(feetBlock(bot))} ` +
            `${describeSession(session)}: ${(error as Error).message}`
          )
        }

        const cancelCommand = session.baritone.getCommandManager().execute('cancel')
        expect(cancelCommand).not.toBeNull()
        expect(follow.isActive()).toBe(false)
        const pb = session.baritone.getPathingBehavior()
        await waitFor(() => !pb.isPathing() && pb.getCurrent() === null && pb.getInProgress() === null, 5000)
        const stoppedAt = bot.entity.position.clone()
        server.sendCommand(`tp ${targetName} 4.5 100 20.5`)
        await sleep(1500)
        expect(bot.entity.position.distanceTo(stoppedAt)).toBeLessThan(0.5)
        expect(pb.isPathing()).toBe(false)
        assertNoCalcFailed(session, mark, 'R6-3b')
        assertNoUnhandled(session, mark, 'R6-3b')
      } finally {
        await disconnectBot(target)
      }
    })
  }, 60_000)

  test('process R6-3c: pickup command walks to a dropped item and collects it', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      const player = bot.username
      const arena = resetProcessArena(server, player)
      await prepareStart(bot, arena.start)

      server.sendCommand('summon minecraft:item 8.5 100.5 4.5 {Item:{id:"minecraft:diamond",count:1}}')
      await waitFor(() => {
        const entities = (bot as unknown as { entities: Record<string, { name?: string; position?: Vec3 }> }).entities
        return Object.values(entities).some(entity => entity.name === 'item' && entity.position !== undefined)
      }, 5000).catch(() => {
        throw new Error(`R6-3c item entity did not appear: ${describeSession(session)}`)
      })

      const mark = markSession(session)
      const follow = session.baritone.getFollowProcess()
      const command = session.baritone.getCommandManager().execute('pickup diamond')
      expect(command).not.toBeNull()
      await waitForLog(session, mark, 'Picking up these items:', 5000, 'R6-3c pickup')

      try {
        await waitFor(() => countItem(bot, 'diamond') === 1, 30_000)
      } catch (error) {
        throw new Error(
          `R6-3c diamond not picked up: feet=${JSON.stringify(feetBlock(bot))} ${describeSession(session)}: ${(error as Error).message}`
        )
      }
      await waitFor(() => !follow.isActive(), 5000).catch(() => {
        throw new Error(`R6-3c FollowProcess stayed active after pickup: ${describeSession(session)}`)
      })
      expect(countItem(bot, 'diamond')).toBe(1)
      const pb = session.baritone.getPathingBehavior()
      await waitFor(() => !pb.isPathing() && pb.getCurrent() === null, 5000)
      assertNoCalcFailed(session, mark, 'R6-3c')
      assertNoUnhandled(session, mark, 'R6-3c')
    })
  }, 60_000)

  test('process R6-4a: farm command harvests a mature pumpkin and replants a stem', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      const player = bot.username
      const arena = farmPumpkinArena(server, player)
      const tracker = trackBlockUpdates(
        bot,
        pos => sameBlock(pos, arena.matureCrop) || sameBlock(pos, arena.openCrop)
      )
      try {
        await prepareStart(bot, arena.start)
        await waitForBlockName(bot, arena.matureCrop, 'pumpkin')
        await waitForBlockName(bot, arena.openFarmland, 'farmland')
        await waitForBlockName(bot, arena.openCrop, 'air')
        await waitForItemCount(bot, 'pumpkin_seeds', 8)
        await waitForItemCount(bot, 'iron_axe', 1)
        expect(blockNameAt(bot, arena.matureCrop)).toBe('pumpkin')
        expect(blockNameAt(bot, arena.harvestedFarmland)).toBe('dirt')

        const mark = markSession(session)
        const farm = session.baritone.getFarmProcess()
        const command = session.baritone.getCommandManager().execute('farm')
        expect(command).not.toBeNull()
        await waitForLog(session, mark, 'Farming', 5000, 'R6-4a farm')
        expect(farm.isActive()).toBe(true)

        try {
          await waitFor(() => {
            const harvested = blockNameAt(bot, arena.matureCrop) === 'air'
            const stemPlanted = blockNameAt(bot, arena.openCrop) === 'pumpkin_stem'
            return harvested && stemPlanted && !farm.isActive()
          }, 30_000)
        } catch (error) {
          throw new Error(
            `R6-4a farm did not harvest+replant pumpkin: mature=${blockNameAt(bot, arena.matureCrop)} ` +
            `open=${blockNameAt(bot, arena.openCrop)} active=${String(farm.isActive())} ` +
            `seeds=${countItem(bot, 'pumpkin_seeds')} pumpkins=${countItem(bot, 'pumpkin')} ` +
            `updates=${JSON.stringify(tracker.transitions)} ${describeSession(session)}: ${(error as Error).message}`
          )
        }

        // The harvested pumpkin drop falls for a few ticks before it is picked up (tracked entity
        // onGround is velocity/support-derived, so an airborne drop is not treated as grounded).
        // The harvested pumpkin drop either gets auto-picked when it lands within the player's
        // pickup box or stays on the ground near the harvested cell (its random spawn drift can
        // put it just outside the 1.3-block box while the bot stands at the arena start).
        const hasLandedPumpkinDrop = (): boolean => {
          const entities = Object.values(
            (bot as unknown as { entities?: Record<string, any> }).entities ?? {}
          )
          return entities.some((e: any) => {
            if (e.name !== 'item' || typeof e.getDroppedItem !== 'function') return false
            const stack = e.getDroppedItem()
            if (stack === null || stack === undefined || stack.name !== 'pumpkin') return false
            return Math.abs(e.position.x - (arena.matureCrop.x + 0.5)) < 1.5 &&
              Math.abs(e.position.z - (arena.matureCrop.z + 0.5)) < 1.5 &&
              Math.abs(e.position.y - arena.matureCrop.y) < 1.5 &&
              Math.abs(e.velocity?.y ?? 0) < 0.05
          })
        }
        await waitFor(() => countItem(bot, 'pumpkin') >= 1 || hasLandedPumpkinDrop(), 5000)

        // The mature pumpkin was broken and replanted as a stem on the open farmland.
        const matureTransitions = tracker.transitions.filter(update => sameBlock(update.pos, arena.matureCrop))
        expect(matureTransitions.some(update => update.newName === 'air')).toBe(true)
        expect(tracker.transitions.some(update =>
          sameBlock(update.pos, arena.openCrop) && update.newName === 'pumpkin_stem')).toBe(true)
        expect(blockNameAt(bot, arena.matureCrop)).toBe('air')
        expect(blockNameAt(bot, arena.harvestedFarmland)).toBe('dirt')
        expect(blockNameAt(bot, arena.openCrop)).toBe('pumpkin_stem')
        expect(blockAgeAt(bot, arena.openCrop)).toBe(0)
        expect(countItem(bot, 'pumpkin_seeds')).toBe(7)
        expect(countItem(bot, 'pumpkin') >= 1 || hasLandedPumpkinDrop()).toBe(true)
        expect(messagesSince(session, mark).some(message => message.includes('Farm failed'))).toBe(true)
        assertNoCalcFailed(session, mark, 'R6-4a')
        assertNoUnhandled(session, mark, 'R6-4a')
      } finally {
        tracker.stop()
        server.sendCommand('gamerule randomTickSpeed 3')
      }
    })
  }, 60_000)

  test('process R6-4b: farm command plants wheat seeds on open farmland', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      const player = bot.username
      const arena = farmWheatPlantingArena(server, player)
      const tracker = trackBlockUpdates(bot, pos => sameBlock(pos, arena.openCrop))
      try {
        await prepareStart(bot, arena.start)
        await waitForBlockName(bot, arena.openFarmland, 'farmland')
        await waitForBlockName(bot, arena.openCrop, 'air')
        await waitForItemCount(bot, 'wheat_seeds', 4)

        const mark = markSession(session)
        const farm = session.baritone.getFarmProcess()
        const command = session.baritone.getCommandManager().execute('farm')
        expect(command).not.toBeNull()
        await waitForLog(session, mark, 'Farming', 5000, 'R6-4b farm')
        expect(farm.isActive()).toBe(true)

        try {
          await waitFor(() => {
            const planted = blockNameAt(bot, arena.openCrop) === 'wheat'
            return planted && !farm.isActive()
          }, 30_000)
        } catch (error) {
          throw new Error(
            `R6-4b farm did not plant wheat: crop=${blockNameAt(bot, arena.openCrop)} ` +
            `active=${String(farm.isActive())} seeds=${countItem(bot, 'wheat_seeds')} ` +
            `updates=${JSON.stringify(tracker.transitions)} ${describeSession(session)}: ${(error as Error).message}`
          )
        }

        expect(tracker.transitions.some(update => update.newName === 'wheat' && update.newAge === 0)).toBe(true)
        expect(blockNameAt(bot, arena.openCrop)).toBe('wheat')
        expect(blockAgeAt(bot, arena.openCrop)).toBe(0)
        expect(countItem(bot, 'wheat_seeds')).toBe(3)
        expect(messagesSince(session, mark).some(message => message.includes('Farm failed'))).toBe(true)
        assertNoCalcFailed(session, mark, 'R6-4b')
        assertNoUnhandled(session, mark, 'R6-4b')
      } finally {
        tracker.stop()
        server.sendCommand('gamerule randomTickSpeed 3')
      }
    })
  }, 60_000)

  test('process R6-4c: farm command bonemeals an immature cocoa pod until mature and harvests it', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      const player = bot.username
      const arena = farmCocoaArena(server, player)
      const cropPos = arena.matureCrop
      const tracker = trackBlockUpdates(bot, pos => sameBlock(pos, cropPos))
      try {
        await prepareStart(bot, arena.start)
        await waitForBlockName(bot, cropPos, 'cocoa')
        await waitForItemCount(bot, 'bone_meal', 4)
        setSettings(session, { replantCrops: false })

        const mark = markSession(session)
        const farm = session.baritone.getFarmProcess()
        const command = session.baritone.getCommandManager().execute('farm')
        expect(command).not.toBeNull()
        await waitForLog(session, mark, 'Farming', 5000, 'R6-4c farm')
        expect(farm.isActive()).toBe(true)

        try {
          await waitFor(() => {
            const aged = tracker.transitions.some(update =>
              update.newName === 'cocoa' && update.newAge !== null && update.newAge > 0)
            const harvested = tracker.transitions.some(update => update.newName === 'air')
            const bonemealUsed = countItem(bot, 'bone_meal') < 4
            return aged && harvested && bonemealUsed && !farm.isActive()
          }, 45_000)
        } catch (error) {
          throw new Error(
            `R6-4c bonemeal farm did not progress: crop=${blockNameAt(bot, cropPos)} ` +
            `age=${String(blockAgeAt(bot, cropPos))} active=${String(farm.isActive())} ` +
            `boneMeal=${countItem(bot, 'bone_meal')} updates=${JSON.stringify(tracker.transitions)} ` +
            `${describeSession(session)}: ${(error as Error).message}`
          )
        }

        expect(tracker.transitions.some(update =>
          update.newName === 'cocoa' && update.newAge !== null && update.newAge > 0)).toBe(true)
        expect(tracker.transitions.some(update => update.newAge === 2)).toBe(true)
        expect(tracker.transitions.some(update => update.newName === 'air')).toBe(true)
        expect(countItem(bot, 'bone_meal')).toBeLessThan(4)
        expect(blockNameAt(bot, cropPos)).toBe('air')
        expect(messagesSince(session, mark).some(message => message.includes('Farm failed'))).toBe(true)
        assertNoCalcFailed(session, mark, 'R6-4c')
        assertNoUnhandled(session, mark, 'R6-4c')
      } finally {
        tracker.stop()
        server.sendCommand('gamerule randomTickSpeed 3')
      }
    })
  }, 60_000)

  test('process R6-5: explore command starts pathing, moves, and cancels cleanly', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      const player = bot.username
      const arena = exploreGroundArena(server, player)
      await waitForChunksAround(bot, 0, 0)
      await waitFor(() => isWithinBlock(bot, arena.start.x, arena.start.y, arena.start.z, 0.2), 5000)
      await waitForBlockName(bot, arena.groundBlock, 'grass_block')
      await waitUntilGrounded(bot)

      const mark = markSession(session)
      const explore = session.baritone.getExploreProcess()
      const command = session.baritone.getCommandManager().execute('explore')
      expect(command).not.toBeNull()
      await waitForLog(session, mark, 'Exploring from', 5000, 'R6-5 explore')
      await waitFor(() => explore.isActive(), 5000).catch(() => {
        throw new Error(`R6-5 ExploreProcess did not activate: ${describeSession(session)}`)
      })

      const start = bot.entity.position.clone()
      try {
        await waitFor(() => {
          const p = bot.entity.position
          const dx = p.x - start.x
          const dz = p.z - start.z
          return dx * dx + dz * dz >= 8 * 8
        }, 45_000)
      } catch (error) {
        const moved = bot.entity.position.distanceTo(start)
        throw new Error(
          `R6-5 bot did not explore far enough: moved=${moved.toFixed(2)} active=${String(explore.isActive())} ` +
          `${describeSession(session)}: ${(error as Error).message}`
        )
      }
      expect(explore.isActive()).toBe(true)
      expect(bot.entity.position.distanceTo(start)).toBeGreaterThanOrEqual(8)

      const cancelCommand = session.baritone.getCommandManager().execute('cancel')
      expect(cancelCommand).not.toBeNull()
      const pb = session.baritone.getPathingBehavior()
      await waitFor(() => !explore.isActive() && !pb.isPathing() && pb.getCurrent() === null && pb.getInProgress() === null, 10_000)
      await sleep(300)
      const stoppedAt = bot.entity.position.clone()
      await sleep(1000)
      expect(bot.entity.position.distanceTo(stoppedAt)).toBeLessThan(0.5)
      expect(pb.isPathing()).toBe(false)
      expect(bot.entity.onGround).toBe(true)
      assertNoCalcFailed(session, mark, 'R6-5')
      assertNoUnhandled(session, mark, 'R6-5')
    })
  }, 75_000)

  test('process R6-6: backfill fills wall blocks broken during pathing', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      const player = bot.username
      const arena = digThroughWallArena(server, player)
      giveItem(server, player, 'dirt', 64)
      const tracker = trackBlockUpdates(
        bot,
        pos => pos.z === arena.wall.min.z && pos.x >= arena.wall.min.x && pos.x <= arena.wall.max.x &&
          pos.y >= arena.wall.min.y && pos.y <= arena.wall.max.y
      )
      try {
        await prepareStart(bot, arena.start)
        await waitBlocks(bot, [
          [arena.wall.min.x, arena.wall.min.y, arena.wall.min.z, 'stone'],
          [0, STAND_Y, 5, 'stone'],
          [0, STAND_Y + 1, 5, 'stone'],
          [arena.goal.x, FLOOR_Y, arena.goal.z, 'stone']
        ])
        await waitForItemCount(bot, 'iron_pickaxe', 1)
        await waitForItemCount(bot, 'dirt', 64)
        setSettings(session, { backfill: true, allowParkour: false })
        const backfill = session.baritone.backfillProcess
        expect(backfill.isActive()).toBe(false)

        const mark = markSession(session)
        const pb = session.baritone.getPathingBehavior()
        const cgp = session.baritone.getCustomGoalProcess()
        session.baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(arena.goal.x, arena.goal.y, arena.goal.z))

        try {
          await waitFor(() => {
            return isWithinBlock(bot, arena.goal.x, arena.goal.y, arena.goal.z, 0.2) &&
              bot.entity.onGround === true && !pb.isPathing() && pb.getCurrent() === null && !cgp.isActive()
          }, 45_000)
        } catch (error) {
          const wallDirt = tracker.transitions.filter(update => update.newName === 'dirt').length
          throw new Error(
            `R6-6 dig+backfill did not reach goal: feet=${JSON.stringify(feetBlock(bot))} ` +
            `pathing=${String(pb.isPathing())} backfillActive=${String(backfill.isActive())} ` +
            `dirtTransitions=${wallDirt} dirtLeft=${countItem(bot, 'dirt')} ` +
            `updates=${JSON.stringify(tracker.transitions)} ${describeSession(session)}: ${(error as Error).message}`
          )
        }

        // At least one wall block was broken to air and then filled with dirt by BackfillProcess.
        const broken = tracker.transitions.filter(update => update.newName === 'air')
        const filled = tracker.transitions.filter(update => update.oldName === 'air' && update.newName === 'dirt')
        expect(broken.length).toBeGreaterThanOrEqual(2)
        expect(filled.length).toBeGreaterThanOrEqual(1)
        // Cross-check the final world state at a filled cell.
        const filledCell = filled[0]!.pos
        expect(blockNameAt(bot, new Vec3(filledCell.x, filledCell.y, filledCell.z))).toBe('dirt')
        expect(countItem(bot, 'dirt')).toBeLessThan(64)
        expect(backfill.isActive()).toBe(false)
        expect(session.baritone.settings().backfill.value).toBe(true)
        assertNoCalcFailed(session, mark, 'R6-6')
        assertNoUnhandled(session, mark, 'R6-6')
      } finally {
        tracker.stop()
      }
    })
  }, 60_000)
})
