import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import { MineflayerPlayerContext } from '../../src/mineflayer/MineflayerPlayerContext'
import { BlockState } from '../../src/utils/BlockState'
import { Settings } from '../../src/api/Settings'
import { FarmProcess } from '../../src/process/FarmProcess'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import { GoalComposite } from '../../src/api/pathing/goals/GoalComposite'
import { PathingCommandType } from '../../src/api/process/PathingCommandType'
import type { IBaritone } from '../../src/api/IBaritone'
import type { IWorldData } from '../../src/api/cache/IWorldData'
import type { IWorldScanner } from '../../src/api/cache/IWorldScanner'
import type { BlockDef } from '../../src/utils/BlockState'
import type { BlockOptionalMetaLookup } from '../../src/api/utils/BlockOptionalMetaLookup'
import type { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import { FakeContext, FakeInventoryBehavior, FakeWorld, block, item, makeFakeBaritone } from '../process/processHelpers'
import { TestPlayer } from '../pathing/movement/helpers'

function makeColumn (placements: Record<string, BlockState>) {
  return {
    minY: -64,
    worldHeight: 384,
    getBlockStateId (pos: Vec3): number {
      return placements[`${pos.x},${pos.y},${pos.z}`]?.stateId ?? 0
    }
  }
}

function makeBot (placements: Record<string, BlockState> = {}): Bot {
  const column = makeColumn(placements)
  return {
    entity: {
      position: new Vec3(5.5, 65, 5.5),
      velocity: new Vec3(0, 0, 0),
      onGround: true,
      yaw: Math.PI,
      pitch: 0,
      height: 1.8,
      width: 0.6,
      effects: {},
      attributes: {}
    },
    game: { minY: -64, height: 384, gameMode: 'survival' },
    world: { getColumn: (cx: number, cz: number) => (cx === 0 && cz === 0 ? column : null) },
    registry: { effectsByName: {}, entitiesByName: {} },
    entities: {},
    inventory: { slots: new Array(46).fill(null) },
    quickBarSlot: 0,
    blockAt: () => ({ stateId: 0 }),
    getControlState: () => false,
    swingArm: () => {}
  } as unknown as Bot
}

function makeBaritone (): IBaritone {
  const settings = new Settings()
  return {
    settings: () => settings,
    getWorldProvider: () => ({ getCurrentWorld: () => ({} as IWorldData) }),
    getLookBehavior: () => ({ getEffectiveRotation: () => null }),
    logDirect: () => {},
    logNotification: () => {},
    logDebug: () => {}
  } as unknown as IBaritone
}

function droppedItem (
  id: number,
  position: Vec3,
  velocity: Vec3,
  onGround: boolean,
  name: string = 'wheat'
): Record<string, any> {
  return {
    id,
    name: 'item',
    type: 'other',
    position,
    velocity,
    onGround,
    width: 0.25,
    height: 0.25,
    tickCount: 10,
    metadata: [],
    getDroppedItem: () => ({ name, type: 1, count: 1 })
  }
}

describe('MineflayerEntity onGround derivation', () => {
  it('reports falling tracked items as not on ground even though prismarine defaults onGround to true', () => {
    const bot = makeBot()
    bot.entities = {
      10: droppedItem(10, new Vec3(5.5, 70, 5.5), new Vec3(0, -0.2, 0), true)
    } as unknown as Bot['entities']
    const ctx = new MineflayerPlayerContext(makeBaritone(), bot)
    const [entity] = [...ctx.entities()]
    expect(entity!.onGround?.()).toBe(false)
  })

  it('reports a tracked item resting on a solid top as grounded', () => {
    const bot = makeBot({ '5,64,5': BlockState.fromName('stone') })
    bot.entities = {
      10: droppedItem(10, new Vec3(5.5, 65, 5.5), new Vec3(0, 0, 0), false)
    } as unknown as Bot['entities']
    const ctx = new MineflayerPlayerContext(makeBaritone(), bot)
    const [entity] = [...ctx.entities()]
    expect(entity!.onGround?.()).toBe(true)
  })

  it('reports an unsupported entity in air as not on ground and respects partial collision tops', () => {
    const bot = makeBot({ '5,64,5': BlockState.fromName('farmland', { moisture: 7 }) })
    bot.entities = {
      10: droppedItem(10, new Vec3(5.5, 70, 5.5), new Vec3(0, 0, 0), true),
      11: droppedItem(11, new Vec3(5.5, 64.9375, 5.5), new Vec3(0, 0, 0), false),
      // 1/16 above the farmland top is still airborne.
      12: droppedItem(12, new Vec3(5.5, 65, 5.5), new Vec3(0, 0, 0), true),
      // 2/16 above the solid stone top is airborne.
      13: droppedItem(13, new Vec3(5.5, 65.125, 5.5), new Vec3(0, 0, 0), true)
    } as unknown as Bot['entities']
    const ctx = new MineflayerPlayerContext(makeBaritone(), bot)
    const values = [...ctx.entities()].map(entity => entity.onGround?.())
    expect(values).toEqual([false, true, false, false])
  })

  it('reports a standing mob on a solid top as grounded regardless of its onGround flag', () => {
    const bot = makeBot({ '5,64,5': BlockState.fromName('stone') })
    bot.entities = {
      20: {
        id: 20,
        name: 'cow',
        type: 'animal',
        kind: 'Passive mobs',
        position: new Vec3(5.5, 65, 5.5),
        velocity: new Vec3(0, 0, 0),
        onGround: false,
        width: 0.9,
        height: 1.4
      }
    } as unknown as Bot['entities']
    const ctx = new MineflayerPlayerContext(makeBaritone(), bot)
    const [mob] = [...ctx.entities()]
    expect(mob!.onGround?.()).toBe(true)

    // Upward velocity (jumping) is airborne even while resting at the top.
    ;(bot.entities as Record<string, { velocity: Vec3 }>)[20]!.velocity = new Vec3(0, 0.42, 0)
    expect([...ctx.entities()][0]!.onGround?.()).toBe(false)
  })

  it('keeps the local bot player onGround behavior unchanged for both MineflayerPlayer and MineflayerEntity', () => {
    const bot = makeBot({ '5,64,5': BlockState.fromName('stone') })
    ;(bot.entity as unknown as { onGround: boolean }).onGround = false
    ;(bot.entity as unknown as { id: number }).id = 99
    const ctx = new MineflayerPlayerContext(makeBaritone(), bot)
    expect(ctx.player().onGround()).toBe(false)

    // The local player is also preserved if enumerated through entities() (world support is ignored).
    bot.entities = { 99: bot.entity as unknown as Record<string, any> } as unknown as Bot['entities']
    const [local] = [...ctx.entities()]
    expect(local!.onGround?.()).toBe(false)
    ;(bot.entity as unknown as { onGround: boolean }).onGround = true
    expect(ctx.player().onGround()).toBe(true)
    expect([...ctx.entities()][0]!.onGround?.()).toBe(true)
  })
})

describe('FarmProcess pickup filter with mineflayer-derived onGround', () => {
  class EmptyScanner implements IWorldScanner {
    scanChunkRadius (_ctx: IPlayerContext, _filter: BlockOptionalMetaLookup, _max: number, _yLevelThreshold: number, _maxSearchRadius: number): ReturnType<IWorldScanner['scanChunkRadius']> {
      return [] as unknown as ReturnType<IWorldScanner['scanChunkRadius']>
    }

    scanChunk (): [] { return [] }
    repack (): number { return 0 }
  }

  it('includes the grounded item goal and excludes the falling item goal', async () => {
    const stone = BlockState.fromName('stone')
    const bot = makeBot({ '5,64,5': stone })
    bot.entities = {
      10: droppedItem(10, new Vec3(5.5, 70, 5.5), new Vec3(0, -0.2, 0), true, 'wheat'),
      11: droppedItem(11, new Vec3(5.5, 65, 5.5), new Vec3(0, 0, 0), false, 'wheat_seeds')
    } as unknown as Bot['entities']
    const adapterCtx = new MineflayerPlayerContext(makeBaritone(), bot)
    const entities = [...adapterCtx.entities()]
    expect(entities.map(e => e.onGround?.())).toEqual([false, true])

    const world = new FakeWorld()
    world.set(5, 64, 5, stone)
    const settings = new Settings()
    settings.mineGoalUpdateInterval.value = 0
    const player = new TestPlayer({ pos: { x: 0.5, y: 64, z: 0.5 }, items: [] })
    const ctx = new FakeContext({ world, player, settings, entities })
    const scanner = new EmptyScanner()
    const inventory = new FakeInventoryBehavior([])
    const fake = makeFakeBaritone({ ctx, settings, inventory, scanner })
    const process = new FarmProcess(fake.baritone)
    process.farm()
    const first = process.onTick(false, true)
    expect(first.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    await Promise.resolve()
    const command = process.onTick(false, true)
    expect(command.commandType).toBe(PathingCommandType.SET_GOAL_AND_PATH)
    const goals = (command.goal as GoalComposite).goals()
    expect(goals).toHaveLength(1)
    expect(goals[0]).toBeInstanceOf(GoalBlock)
    expect(goals[0]!.isInGoal(5, 65, 5)).toBe(true)
  })
})
