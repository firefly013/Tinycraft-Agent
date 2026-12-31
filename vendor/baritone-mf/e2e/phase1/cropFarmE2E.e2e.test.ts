import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import { PathEvent } from '../../src/api/event/events/PathEvent'
import { ServerHarness } from '../harness/server'
import { FLOOR_Y } from './terrain'
import { wheatCropFarmArena } from './cropFarmE2EHelper'
import {
  countItem,
  markSession,
  prepareStart,
  setSettings,
  waitBlocks,
  waitForItemCount,
  withBaritoneSession,
  type BaritoneSession,
  type SessionMark
} from './support'
import { waitFor } from './waiters'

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

function blockNameAt (bot: Bot, pos: Vec3): string {
  return bot.blockAt(pos)?.name ?? 'unloaded'
}

function blockAgeAt (bot: Bot, pos: Vec3): number | null {
  const block = bot.blockAt(pos)
  if (block === null || block === undefined) return null
  const props = (block as unknown as { getProperties?: () => Record<string, unknown> }).getProperties?.() ?? {}
  return props.age === undefined ? null : Number(props.age)
}

function messagesSince (session: BaritoneSession, mark: SessionMark): string[] {
  return session.logs.slice(mark.logs).map(record => record.message)
}

function assertNoFailedEvents (session: BaritoneSession, mark: SessionMark, label: string): void {
  const events = session.events.slice(mark.events)
  const failed = events.filter(event => event === PathEvent.CALC_FAILED || event === PathEvent.NEXT_CALC_FAILED)
  if (failed.length > 0) {
    throw new Error(
      `${label}: path calculation failed (${failed.join(', ')}); events=[${events.join(', ')}] ` +
      `logs=[${messagesSince(session, mark).slice(-12).join(' | ')}]`
    )
  }
}

function assertNoUnhandled (session: BaritoneSession, mark: SessionMark, label: string): void {
  const bad = messagesSince(session, mark).filter(message =>
    message.includes('An unhandled exception occurred')
  )
  if (bad.length > 0) {
    throw new Error(`${label}: unhandled command exception logged: ${bad.join(' | ')}`)
  }
}

function describeSession (session: BaritoneSession): string {
  const p = session.bot.entity.position
  return `pos=(${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}) onGround=${String(session.bot.entity.onGround)} ` +
    `logs=[${session.logs.slice(-10).map(l => l.message).join(' | ')}]`
}

describe('crop farming E2E (real 1.21.4 server, vanilla outline shapes)', () => {
  let server: ServerHarness

  beforeAll(async () => {
    server = await ServerHarness.start({ version: '1.21.4' })
  }, 180_000)

  afterAll(async () => {
    await server.stop()
  })

  test('farms mature wheat and bone-meals immature wheat through outline ray traces', async () => {
    await withBaritoneSession(server, {}, async (session) => {
      const bot = session.bot
      const player = bot.username
      let tracker: BlockUpdateTracker | null = null
      let sampler: ReturnType<typeof setInterval> | null = null
      try {
        server.sendCommand('gamerule randomTickSpeed 0')
        const arena = wheatCropFarmArena(server, player)
        const activeTracker = trackBlockUpdates(bot, pos =>
          sameBlock(pos, arena.matureCrop) || sameBlock(pos, arena.immatureCrop))
        tracker = activeTracker
        await prepareStart(bot, arena.start)
        const farmStartPos = bot.entity.position.clone()
        await waitBlocks(bot, [
          [arena.matureFarmland.x, arena.matureFarmland.y, arena.matureFarmland.z, 'farmland'],
          [arena.immatureFarmland.x, arena.immatureFarmland.y, arena.immatureFarmland.z, 'farmland'],
          [arena.matureCrop.x, arena.matureCrop.y, arena.matureCrop.z, 'wheat'],
          [arena.immatureCrop.x, arena.immatureCrop.y, arena.immatureCrop.z, 'wheat']
        ])
        expect(blockNameAt(bot, new Vec3(arena.matureCrop.x, FLOOR_Y - 1, arena.matureCrop.z))).toBe('stone')
        await waitForItemCount(bot, 'wheat_seeds', 8)
        await waitForItemCount(bot, 'bone_meal', 1)
        expect(blockAgeAt(bot, arena.matureCrop)).toBe(7)
        expect(blockAgeAt(bot, arena.immatureCrop)).toBe(0)

        // Keep the initial scan snapshot: farmland cells are in it, so the harvested cell is
        // replanted, and the newly planted wheat is not added as a competing bonemeal target.
        setSettings(session, { mineGoalUpdateInterval: 0 })

        const itemSamples: Array<{ id: number, onGround: boolean, y: number }> = []
        sampler = setInterval(() => {
          for (const entity of session.baritone.getPlayerContext().entities()) {
            if (entity.getItem?.() !== null) {
              itemSamples.push({
                id: entity.getId?.() ?? -1,
                onGround: entity.onGround?.() === true,
                y: entity.getY()
              })
            }
          }
        }, 20)

        const mark = markSession(session)
        const farm = session.baritone.getFarmProcess()
        const command = session.baritone.getCommandManager().execute('farm')
        expect(command).not.toBeNull()
        await waitFor(() => messagesSince(session, mark).some(message => message.includes('Farming')), 5000)
        expect(farm.isActive()).toBe(true)

        try {
          await waitFor(() => {
            const matureTransitions = activeTracker.transitions.filter(t => sameBlock(t.pos, arena.matureCrop))
            const harvested = matureTransitions.some(t =>
              t.oldName === 'wheat' && t.oldAge === 7 && t.newName === 'air')
            const replanted = matureTransitions.some(t =>
              t.oldName === 'air' && t.newName === 'wheat' &&
              t.newAge !== null && t.newAge < 7)
            const immatureAged = activeTracker.transitions.some(t =>
              sameBlock(t.pos, arena.immatureCrop) && t.newName === 'wheat' &&
              t.newAge !== null && t.newAge > 0)
            const boneMealUsed = countItem(bot, 'bone_meal') === 0
            return harvested && replanted && immatureAged && boneMealUsed && !farm.isActive()
          }, 45_000)
        } catch (error) {
          throw new Error(
            `crop farm did not finish: mature=${blockNameAt(bot, arena.matureCrop)}@${String(blockAgeAt(bot, arena.matureCrop))} ` +
            `immature=${blockNameAt(bot, arena.immatureCrop)}@${String(blockAgeAt(bot, arena.immatureCrop))} ` +
            `active=${String(farm.isActive())} seeds=${countItem(bot, 'wheat_seeds')} wheat=${countItem(bot, 'wheat')} ` +
            `boneMeal=${countItem(bot, 'bone_meal')} updates=${JSON.stringify(activeTracker.transitions)} ` +
            `${describeSession(session)}: ${(error as Error).message}\n` +
            `inventory=${bot.inventory.items().map(i => `${i.name}x${i.count}`).join(',')}\n` +
            `rawEntities=${JSON.stringify(Object.values((bot as unknown as { entities: Record<string, any> }).entities).map(e => ({ id: e.id, name: e.name, pos: e.position, vel: e.velocity, onGround: e.onGround, dropped: e.getDroppedItem?.() })))}\n` +
            `baritoneEntities=${JSON.stringify([...session.baritone.getPlayerContext().entities()].map(e => ({ id: e.getId?.(), name: e.getName(), type: e.getType?.(), pos: e.position, onGround: e.onGround?.(), item: e.getItem?.() })))}\n` +
            `events=${JSON.stringify(session.events.slice(mark.events))}\n` +
            `allLogs=${JSON.stringify(session.logs.map(l => l.message))}`
          )
        }

        const matureTransitions = activeTracker.transitions.filter(t => sameBlock(t.pos, arena.matureCrop))
        expect(matureTransitions.some(t => t.oldName === 'wheat' && t.newName === 'air')).toBe(true)
        expect(matureTransitions.some(t =>
          t.oldName === 'air' && t.newName === 'wheat' && t.newAge !== null && t.newAge < 7)).toBe(true)
        expect(blockNameAt(bot, arena.matureCrop)).toBe('wheat')
        expect(blockAgeAt(bot, arena.matureCrop)).toBeLessThan(7)
        expect(blockNameAt(bot, arena.matureFarmland)).toBe('farmland')
        expect(blockNameAt(bot, arena.immatureCrop)).toBe('wheat')
        expect(blockAgeAt(bot, arena.immatureCrop)).toBeGreaterThan(0)
        expect(blockAgeAt(bot, arena.immatureCrop)).toBeLessThanOrEqual(5)
        expect(blockNameAt(bot, arena.immatureFarmland)).toBe('farmland')

        expect(countItem(bot, 'bone_meal')).toBe(0)
        // One seed was consumed replanting the harvested farmland; the dropped items are still
        // airborne (and therefore not pickup goals) when FarmProcess finishes.
        expect(countItem(bot, 'wheat_seeds')).toBe(7)
        expect(countItem(bot, 'wheat')).toBe(0)
        expect(messagesSince(session, mark).some(message => message.includes('Farm failed'))).toBe(true)
        assertNoFailedEvents(session, mark, 'R8-1')
        assertNoUnhandled(session, mark, 'R8-1')

        const ctx = session.baritone.getPlayerContext()
        const itemEntities = (): Array<{ getId?: () => number, getY: () => number, onGround?: () => boolean }> =>
          [...ctx.entities()].filter(entity => entity.getItem?.() !== null)
        // Wait for both drop stacks to exist and be grounded, and for the sampler started
        // before farm() to have observed both airborne and grounded states (avoid checking a
        // snapshot before the 20ms sampler has seen the transition).
        await waitFor(() => {
          const entities = itemEntities()
          return entities.length >= 2 &&
            entities.every(entity => entity.onGround?.() === true) &&
            itemSamples.some(sample => sample.onGround === false && sample.y > 99.94) &&
            itemSamples.some(sample => sample.onGround === true)
        }, 5000)

        expect(itemSamples.some(sample => sample.onGround === false && sample.y > 99.94)).toBe(true)
        expect(itemSamples.some(sample => sample.onGround === true)).toBe(true)
        expect(itemEntities().length).toBeGreaterThanOrEqual(2)
        for (const entity of itemEntities()) {
          expect(entity.onGround?.()).toBe(true)
        }

        // Both drop stacks stayed in the world at the far crops (outside pickup reach); the
        // bot did not move to chase the airborne or landed drops.
        expect(bot.entity.position.distanceTo(farmStartPos)).toBeLessThan(0.05)
        expect(countItem(bot, 'wheat_seeds')).toBe(7)
        expect(countItem(bot, 'wheat')).toBe(0)
      } finally {
        if (sampler !== null) clearInterval(sampler)
        tracker?.stop()
        server.sendCommand('gamerule randomTickSpeed 3')
      }
    })
  }, 75_000)
})
