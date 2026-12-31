import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import { FollowProcess } from '../../src/process/FollowProcess'
import { PathingCommandType } from '../../src/api/process/PathingCommandType'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import { GoalComposite } from '../../src/api/pathing/goals/GoalComposite'
import { GoalNear } from '../../src/api/pathing/goals/GoalNear'
import { Settings } from '../../src/api/Settings'
import { TestPlayer } from '../pathing/movement/helpers'
import { MineflayerPlayerContext } from '../../src/mineflayer/MineflayerPlayerContext'
import type { IBaritone } from '../../src/api/IBaritone'
import {
  FakeContext,
  FakeEntity,
  item,
  makeFakeBaritone
} from './processHelpers'

function setup (opts: { settings?: Settings; entities?: FakeEntity[] } = {}) {
  const settings = opts.settings ?? new Settings()
  const player = new TestPlayer({ pos: { x: 0.5, y: 64, z: 0.5 } })
  ;(player as unknown as { getId: () => number }).getId = () => 1
  const entities = opts.entities ?? []
  const ctx = new FakeContext({ player, settings, entities })
  const fake = makeFakeBaritone({ ctx, settings })
  const process = new FollowProcess(fake.baritone)
  return { process, ctx, settings, ...fake }
}

describe('FollowProcess', () => {
  it('starts inactive with upstream defaults', () => {
    const { process } = setup()
    expect(process.isActive()).toBe(false)
    expect(process.isTemporary()).toBe(false)
    expect(process.priority()).toBe(-1)
    expect(process.following()).toBeNull()
    expect(process.currentFilter()).toBeNull()
    expect(process.displayName()).toBe('INACTIVE')
  })

  it('filters dead, self, out-of-range and non-matching entities', () => {
    const settings = new Settings()
    settings.followTargetMaxDistance.value = 5
    const cow = new FakeEntity({ id: 2, x: 3.5, z: 0.5, name: 'cow' })
    const deadCow = new FakeEntity({ id: 3, x: 1.5, z: 0.5, name: 'cow', alive: false })
    const farCow = new FakeEntity({ id: 4, x: 10.5, z: 0.5, name: 'cow' })
    const pig = new FakeEntity({ id: 5, x: 1.5, z: 0.5, name: 'pig' })
    const self = new FakeEntity({ id: 1, x: 0.5, z: 0.5, name: 'cow' })
    const { process, settings: _ } = setup({
      settings,
      entities: [cow, deadCow, farCow, pig, self]
    })

    process.follow(entity => entity.getName() === 'cow')
    expect(process.currentFilter()).not.toBeNull()
    expect(process.isActive()).toBe(true)
    expect(process.following()).toEqual([cow])
  })

  it('follows all matching entities within followTargetMaxDistance (strictly greater is excluded)', () => {
    const settings = new Settings()
    settings.followTargetMaxDistance.value = 5
    const atRange = new FakeEntity({ id: 2, x: 5.5, z: 0.5, name: 'cow' })
    const justOut = new FakeEntity({ id: 3, x: 5.6, z: 0.5, name: 'cow' })
    const { process } = setup({ settings, entities: [atRange, justOut] })
    process.follow(entity => entity.getName() === 'cow')
    expect(process.isActive()).toBe(true)
    expect(process.following()).toEqual([atRange])
  })

  it('deduplicates entities that are equal', () => {
    const cowA = new FakeEntity({ id: 2, x: 2, z: 0, name: 'cow' })
    const cowB = new FakeEntity({ id: 2, x: 4, z: 0, name: 'cow' })
    const { process } = setup({ entities: [cowA, cowB] })
    process.follow(() => true)
    expect(process.isActive()).toBe(true)
    expect(process.following()).toEqual([cowA])
  })

  it('onTick emits REVALIDATE_GOAL_AND_PATH with a GoalNear per target', () => {
    const cow = new FakeEntity({ id: 2, x: 3.5, y: 64, z: 0.5, name: 'cow' })
    const { process } = setup({ entities: [cow] })
    process.follow(entity => entity.getName() === 'cow')
    const cmd = process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.REVALIDATE_GOAL_AND_PATH)
    expect(cmd.goal).toBeInstanceOf(GoalComposite)
    const goals = (cmd.goal as GoalComposite).goals()
    expect(goals).toHaveLength(1)
    expect(goals[0]).toBeInstanceOf(GoalNear)
    // cow blockPosition is (3, 64, 0), default followRadius is 3
    expect(goals[0]!.isInGoal(3, 64, 0)).toBe(true)
    expect(goals[0]!.isInGoal(6, 64, 0)).toBe(true)
    expect(goals[0]!.isInGoal(7, 64, 0)).toBe(false)
  })

  it('uses followOffsetDirection and followOffsetDistance for the GoalNear position', () => {
    const settings = new Settings()
    settings.followOffsetDistance.value = 5
    settings.followOffsetDirection.value = 0
    settings.followRadius.value = 0
    const cow = new FakeEntity({ id: 2, x: 0.5, y: 64, z: 0.5, name: 'cow' })
    const { process } = setup({ settings, entities: [cow] })
    process.follow(entity => entity.getName() === 'cow')
    const cmd = process.onTick(false, true)
    const goals = (cmd.goal as GoalComposite).goals()
    expect(goals[0]).toBeInstanceOf(GoalNear)
    // GoalXZ.fromDirection((0.5, 64, 0.5), yaw=0, dist=5) -> floor(0.5), floor(5.5) = (0, 5)
    expect(goals[0]!.isInGoal(0, 64, 5)).toBe(true)
    expect(goals[0]!.isInGoal(0, 64, 0)).toBe(false)
  })

  it('pickup targets item entities by ItemLike and walks into them with GoalBlock', () => {
    const wheat = item('wheat_seeds', 1)
    const stone = item('stone', 1)
    const wheatEntity = new FakeEntity({ id: 2, x: 5.5, y: 64.5, z: 5.5, name: 'item', item: wheat })
    const stoneEntity = new FakeEntity({ id: 3, x: 2.5, y: 64.5, z: 2.5, name: 'item', item: stone })
    const cow = new FakeEntity({ id: 4, x: 1.5, y: 64, z: 1.5, name: 'cow' })
    const { process } = setup({ entities: [wheatEntity, stoneEntity, cow] })
    process.pickup(stack => stack.name === 'wheat_seeds')
    expect(process.isActive()).toBe(true)
    expect(process.following()).toEqual([wheatEntity])
    const cmd = process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.REVALIDATE_GOAL_AND_PATH)
    const goals = (cmd.goal as GoalComposite).goals()
    expect(goals).toHaveLength(1)
    expect(goals[0]).toBeInstanceOf(GoalBlock)
    expect(goals[0]!.isInGoal(5, 64, 5)).toBe(true)
  })

  it('follow() after pickup() resets the walk-into flag', () => {
    const wheat = item('wheat_seeds', 1)
    const wheatEntity = new FakeEntity({ id: 2, x: 5.5, y: 64.5, z: 5.5, name: 'item', item: wheat })
    const { process } = setup({ entities: [wheatEntity] })
    process.pickup(() => true)
    process.follow(() => true)
    const cmd = process.onTick(false, true)
    const goals = (cmd.goal as GoalComposite).goals()
    expect(goals[0]).toBeInstanceOf(GoalNear)
    // into=false -> blockPosition of the entity is (5, 64, 5), so GoalNear applies
    expect(goals[0]!.isInGoal(5, 64, 5)).toBe(true)
  })

  it('cancel clears filter and cache', () => {
    const cow = new FakeEntity({ id: 2, x: 2, z: 0, name: 'cow' })
    const { process } = setup({ entities: [cow] })
    process.follow(() => true)
    expect(process.isActive()).toBe(true)
    process.cancel()
    expect(process.isActive()).toBe(false)
    expect(process.currentFilter()).toBeNull()
    expect(process.following()).toBeNull()
    expect(process.displayName()).toBe('INACTIVE')
  })

  it('onLostControl clears filter and cache', () => {
    const cow = new FakeEntity({ id: 2, x: 2, z: 0, name: 'cow' })
    const { process } = setup({ entities: [cow] })
    process.follow(() => true)
    process.onTick(false, true)
    expect(process.displayName()).toBe('Following [cow#2]')
    process.onLostControl()
    expect(process.following()).toBeNull()
    expect(process.currentFilter()).toBeNull()
  })

  it('excludes entities equal to the player through MineflayerPlayerContext', () => {
    const settings = new Settings()
    const botEntity = {
      id: 1,
      position: new Vec3(0.5, 64, 0.5),
      velocity: new Vec3(0, 0, 0),
      onGround: true,
      yaw: Math.PI,
      pitch: 0,
      height: 1.8,
      width: 0.6,
      effects: {},
      attributes: {}
    }
    const cow = {
      id: 2,
      name: 'cow',
      position: new Vec3(2.5, 64, 0.5),
      width: 0.9,
      height: 1.4
    }
    const dropped = {
      id: 3,
      name: 'item',
      position: new Vec3(3, 64, 0),
      width: 0.25,
      height: 0.25,
      getDroppedItem: () => ({ type: 0, name: 'wheat_seeds', count: 2 })
    }
    const bot = {
      entity: botEntity,
      entities: { 1: botEntity, 2: cow, 3: dropped },
      world: { getColumn: () => null },
      registry: { effectsByName: {} },
      game: { minY: -64, height: 384, gameMode: 'survival' }
    } as unknown as Bot
    const baritone = {
      settings: () => settings,
      getWorldProvider: () => ({ getCurrentWorld: () => null, ifWorldLoaded: () => {} }),
      getLookBehavior: () => ({ getEffectiveRotation: () => null }),
      getPlayerContext: () => ctx,
      logDirect: () => {},
      logNotification: () => {},
      logDebug: () => {}
    } as unknown as IBaritone
    const ctx = new MineflayerPlayerContext(baritone, bot)
    const process = new FollowProcess(baritone)
    process.follow(entity => entity.getName() === 'cow')
    expect(process.isActive()).toBe(true)
    const following = process.following()!
    expect(following).toHaveLength(1)
    expect(following[0]!.getName()).toBe('cow')
    expect(following[0]!.getId?.()).toBe(2)

    process.pickup(stack => stack.name === 'wheat_seeds')
    expect(process.isActive()).toBe(true)
    const items = process.following()!
    expect(items).toHaveLength(1)
    expect(items[0]!.getId?.()).toBe(3)
    expect(items[0]!.getItem?.()?.name).toBe('wheat_seeds')
    expect(items[0]!.getItem?.()?.count).toBe(2)
  })
})
