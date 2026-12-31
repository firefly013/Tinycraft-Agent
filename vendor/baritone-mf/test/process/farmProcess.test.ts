import { describe, expect, it } from 'vitest'
import type { BlockOptionalMetaLookup } from '../../src/api/utils/BlockOptionalMetaLookup'
import { Vec3 } from 'vec3'
import { FarmProcess } from '../../src/process/FarmProcess'
import { PathingCommandType } from '../../src/api/process/PathingCommandType'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import { GoalBreak } from '../../src/api/pathing/goals/GoalBreak'
import { GoalComposite } from '../../src/api/pathing/goals/GoalComposite'
import { GoalGetToBlock } from '../../src/api/pathing/goals/GoalGetToBlock'
import { goalFromJSON } from '../../src/api/pathing/goals/Goal'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { Direction } from '../../src/api/utils/Direction'
import { BlockHitResult } from '../../src/api/utils/HitResult'
import { Input } from '../../src/api/utils/input/Input'
import { Settings } from '../../src/api/Settings'
import { TestPlayer, item } from '../pathing/movement/helpers'
import type { ItemLike } from '../../src/api/utils/PlayerLike'
import type { BlockDef } from '../../src/utils/BlockState'
import type { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import type { IWorldScanner } from '../../src/api/cache/IWorldScanner'
import type { HitResult } from '../../src/api/utils/HitResult'
import {
  AIR,
  FakeContext,
  FakeEntity,
  FakeInventoryBehavior,
  FakeWorld,
  block,
  makeFakeBaritone
} from './processHelpers'

class FakeScanner implements IWorldScanner {
  result: BlockPos[] = []
  calls: Array<{
    ctx: IPlayerContext
    filter: readonly BlockDef[]
    max: number
    yLevelThreshold: number
    maxSearchRadius: number
  }> = []

  scanChunkRadius (
    ctx: IPlayerContext,
    filter: BlockOptionalMetaLookup,
    max: number,
    yLevelThreshold: number,
    maxSearchRadius: number
  ): BlockPos[] {
    this.calls.push({
      ctx,
      filter: filter.blocks().map(bom => bom.getBlock()),
      max,
      yLevelThreshold,
      maxSearchRadius
    })
    return this.result
  }

  scanChunk (): BlockPos[] {
    return []
  }

  repack (): number {
    return 0
  }
}

function setup (opts: {
  settings?: Settings
  world?: FakeWorld
  items?: ItemLike[]
  entities?: FakeEntity[]
  scanner?: FakeScanner
  mouseOver?: () => HitResult | null
  playerPos?: { x: number; y: number; z: number }
  interval?: number
} = {}) {
  const settings = opts.settings ?? new Settings()
  settings.mineGoalUpdateInterval.value = opts.interval ?? 0
  const world = opts.world ?? new FakeWorld()
  const items = opts.items ?? []
  const player = new TestPlayer({ pos: opts.playerPos ?? { x: 0.5, y: 64, z: 0.5 }, items })
  const ctx = new FakeContext({
    world,
    player,
    settings,
    entities: opts.entities ?? [],
    mouseOver: opts.mouseOver
  })
  const scanner = opts.scanner ?? new FakeScanner()
  const inventory = new FakeInventoryBehavior(items)
  const fake = makeFakeBaritone({ ctx, settings, inventory, scanner })
  const process = new FarmProcess(fake.baritone)
  return { process, ctx, world, settings, scanner, inventory, player, ...fake }
}

async function primeScan (process: FarmProcess, calcFailed = false): Promise<void> {
  const first = process.onTick(calcFailed, true)
  expect(first.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
  await Promise.resolve()
}

function goalTypes (goal: GoalComposite): string[] {
  return goal.goals().map(g => g.constructor.name)
}

describe('FarmProcess', () => {
  it('starts inactive, activates on farm(), and names itself Farming', () => {
    const { process } = setup()
    expect(process.isActive()).toBe(false)
    expect(process.isTemporary()).toBe(false)
    expect(process.priority()).toBe(-1)
    expect(process.displayName()).toBe('INACTIVE')
    process.farm()
    expect(process.isActive()).toBe(true)
    expect(process.displayName()).toBe('Farming')
    expect(process.displayName0()).toBe('Farming')
    process.onLostControl()
    expect(process.isActive()).toBe(false)
    expect(process.displayName()).toBe('INACTIVE')
  })

  it('schedules the world scan and returns REQUEST_PAUSE while it is pending', async () => {
    const scanner = new FakeScanner()
    const { process } = setup({ scanner })
    process.farm()
    const first = process.onTick(false, true)
    expect(first.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(scanner.calls).toHaveLength(0)
    await Promise.resolve()
    expect(scanner.calls).toHaveLength(1)
  })

  it('scans the harvest blocks plus replant extras with upstream scanner arguments', async () => {
    const { process, scanner, ctx } = setup()
    process.farm()
    await primeScan(process)
    expect(scanner.calls).toHaveLength(1)
    const call = scanner.calls[0]!
    expect(call.ctx).toBe(ctx)
    expect(call.filter.map(b => b.name)).toEqual([
      'wheat', 'carrots', 'potatoes', 'beetroots', 'pumpkin', 'melon',
      'nether_wart', 'cocoa', 'sugar_cane', 'bamboo', 'cactus',
      'farmland', 'jungle_log'
    ])
    expect(call.max).toBe(-1)
    expect(call.yLevelThreshold).toBe(10)
    expect(call.maxSearchRadius).toBe(10)
  })

  it('includes soul_sand in the scan only with replantCrops and replantNetherWart', async () => {
    const settings = new Settings()
    settings.replantNetherWart.value = true
    const { process, scanner } = setup({ settings })
    process.farm()
    await primeScan(process)
    expect(scanner.calls[0]!.filter.map(b => b.name)).toContain('soul_sand')

    const settings2 = new Settings()
    settings2.replantCrops.value = false
    settings2.replantNetherWart.value = true
    const setup2 = setup({ settings: settings2 })
    setup2.process.farm()
    await primeScan(setup2.process)
    const names = setup2.scanner.calls[0]!.filter.map(b => b.name)
    expect(names).not.toContain('farmland')
    expect(names).not.toContain('jungle_log')
    expect(names).not.toContain('soul_sand')
  })

  it('harvests mature crops with GoalBreak goals and ports GoalBreak JSON', async () => {
    const world = new FakeWorld()
    const pos = new BlockPos(10, 64, 0)
    world.set(10, 64, 0, block('wheat', { age: 7 }))
    const scanner = new FakeScanner()
    scanner.result = [pos]
    const { process } = setup({ world, scanner })
    process.farm()
    await primeScan(process)
    const cmd = process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.SET_GOAL_AND_PATH)
    expect(cmd.goal).toBeInstanceOf(GoalComposite)
    const goals = (cmd.goal as GoalComposite).goals()
    expect(goals).toHaveLength(1)
    expect(goals[0]).toBeInstanceOf(GoalBreak)
    expect(goals[0]!.isInGoal(10, 64, 0)).toBe(true)
    expect(goals[0]!.isInGoal(9, 64, 0)).toBe(true)
    expect(goals[0]!.isInGoal(10, 65, 0)).toBe(false)
    expect(goals[0]!.toString()).toBe('GoalBreak{x=10,y=64,z=0}')

    const restored = goalFromJSON(JSON.parse(JSON.stringify(goals[0]!.toJSON())))
    expect(restored).toBeInstanceOf(GoalBreak)
    expect(restored.isInGoal(10, 64, 0)).toBe(true)
    expect(restored.isInGoal(10, 65, 0)).toBe(false)
  })

  it('treats immature crops as no work and fails by default or waits with farmWaitForGrowth', async () => {
    const world = new FakeWorld()
    world.set(10, 64, 0, block('wheat', { age: 2 }))
    const scanner = new FakeScanner()
    scanner.result = [new BlockPos(10, 64, 0)]

    const first = setup({ world, scanner })
    first.process.farm()
    await primeScan(first.process)
    const cmd = first.process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(first.logs.direct).toContain('Farm failed')
    expect(first.logs.notifications).toEqual([{ message: 'Farm failed', error: true }])
    expect(first.process.isActive()).toBe(false)

    const settings = new Settings()
    settings.farmWaitForGrowth.value = true
    const second = setup({ world, scanner, settings })
    second.process.farm()
    await primeScan(second.process)
    const waitCmd = second.process.onTick(false, true)
    expect(waitCmd.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(second.process.isActive()).toBe(true)
    expect(second.logs.direct).not.toContain('Farm failed')
  })

  it('bonemeals immature crops only when bone meal is available', async () => {
    const world = new FakeWorld()
    world.set(10, 64, 0, block('carrots', { age: 0 }))
    const scanner = new FakeScanner()
    scanner.result = [new BlockPos(10, 64, 0)]

    const withBoneMeal = setup({ world, scanner, items: [item('bone_meal')] })
    withBoneMeal.process.farm()
    await primeScan(withBoneMeal.process)
    const cmd = withBoneMeal.process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.SET_GOAL_AND_PATH)
    const goals = (cmd.goal as GoalComposite).goals()
    expect(goals).toHaveLength(1)
    expect(goals[0]).toBeInstanceOf(GoalBlock)
    expect(goals[0]!.isInGoal(10, 64, 0)).toBe(true)

    const withoutBoneMeal = setup({ world, scanner })
    withoutBoneMeal.process.farm()
    await primeScan(withoutBoneMeal.process)
    expect(withoutBoneMeal.process.onTick(false, true).commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(withoutBoneMeal.process.isActive()).toBe(false)
  })

  it('checks age thresholds for nether wart, cocoa and sugar cane/bamboo/cactus replant rules', async () => {
    const world = new FakeWorld()
    const netherPos = new BlockPos(10, 64, 0)
    const cocoaPos = new BlockPos(12, 64, 0)
    const canePos = new BlockPos(14, 64, 0)
    const bambooPos = new BlockPos(16, 64, 0)
    const cactusPos = new BlockPos(18, 64, 0)
    world.set(10, 64, 0, block('nether_wart', { age: 3 }))
    world.set(12, 64, 0, block('cocoa', { age: 2, facing: 'north' }))
    world.set(14, 64, 0, block('sugar_cane'))
    world.set(14, 63, 0, block('sugar_cane'))
    world.set(16, 64, 0, block('bamboo'))
    world.set(16, 63, 0, block('bamboo'))
    world.set(18, 64, 0, block('cactus'))
    world.set(18, 63, 0, block('cactus'))
    const scanner = new FakeScanner()
    scanner.result = [netherPos, cocoaPos, canePos, bambooPos, cactusPos]
    const { process } = setup({ world, scanner })
    process.farm()
    await primeScan(process)
    const cmd = process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.SET_GOAL_AND_PATH)
    const goals = (cmd.goal as GoalComposite).goals()
    expect(goals).toHaveLength(5)
    expect(goals.every(g => g instanceof GoalBreak)).toBe(true)
  })

  it('does not harvest sugar cane/cactus/bamboo when replantCrops requires a matching block below', async () => {
    const world = new FakeWorld()
    world.set(10, 64, 0, block('sugar_cane'))
    const scanner = new FakeScanner()
    scanner.result = [new BlockPos(10, 64, 0)]
    const settings = new Settings()
    settings.farmWaitForGrowth.value = true
    const { process } = setup({ world, scanner, settings })
    process.farm()
    await primeScan(process)
    const cmd = process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(process.isActive()).toBe(true)
    // with replantCrops off the same sugar cane is ready to harvest
    const settings2 = new Settings()
    settings2.replantCrops.value = false
    const second = setup({ world, scanner, settings: settings2 })
    second.process.farm()
    await primeScan(second.process)
    const cmd2 = second.process.onTick(false, true)
    expect(cmd2.commandType).toBe(PathingCommandType.SET_GOAL_AND_PATH)
    expect(goalTypes(cmd2.goal as GoalComposite)).toEqual(['GoalBreak'])
  })

  it('plants on open farmland only when a plantable item is available', async () => {
    const world = new FakeWorld()
    world.set(10, 64, 0, block('farmland', { moisture: 0 }))
    const scanner = new FakeScanner()
    scanner.result = [new BlockPos(10, 64, 0)]

    const withSeeds = setup({ world, scanner, items: [item('wheat_seeds')] })
    withSeeds.process.farm()
    await primeScan(withSeeds.process)
    const cmd = withSeeds.process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.SET_GOAL_AND_PATH)
    const goals = (cmd.goal as GoalComposite).goals()
    expect(goals).toHaveLength(1)
    expect(goals[0]).toBeInstanceOf(GoalBlock)
    expect(goals[0]!.isInGoal(10, 65, 0)).toBe(true)

    const withoutSeeds = setup({ world, scanner })
    withoutSeeds.process.farm()
    await primeScan(withoutSeeds.process)
    expect(withoutSeeds.process.onTick(false, true).commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(withoutSeeds.process.isActive()).toBe(false)
  })

  it('plants nether wart on soul sand and cocoa on jungle log faces', async () => {
    const world = new FakeWorld()
    world.set(10, 64, 0, block('soul_sand'))
    world.set(12, 64, 0, block('jungle_log', { axis: 'y' }))
    world.set(11, 64, 0, block('stone'))
    world.set(12, 64, 1, block('stone'))
    world.set(12, 64, -1, block('stone'))
    // east face (13,64,0) is air, so only one cocoa goal is emitted
    const scanner = new FakeScanner()
    scanner.result = [new BlockPos(10, 64, 0), new BlockPos(12, 64, 0)]
    const settings = new Settings()
    settings.replantNetherWart.value = true
    const { process } = setup({
      world,
      scanner,
      settings,
      items: [item('nether_wart'), item('cocoa_beans')]
    })
    process.farm()
    await primeScan(process)
    const cmd = process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.SET_GOAL_AND_PATH)
    const goals = (cmd.goal as GoalComposite).goals()
    expect(goals.some(g => g instanceof GoalBlock && g.isInGoal(10, 65, 0))).toBe(true)
    const cocoaGoal = goals.find(g => g instanceof GoalGetToBlock)
    expect(cocoaGoal).toBeDefined()
    expect(cocoaGoal!.isInGoal(13, 64, 0)).toBe(true)
  })

  it('picks up dropped farm items lying on the ground', async () => {
    const world = new FakeWorld()
    const scanner = new FakeScanner()
    scanner.result = []
    const wheatDrop = new FakeEntity({
      id: 2,
      x: 20.5,
      y: 64.2,
      z: 3.5,
      name: 'item',
      onGround: true,
      item: item('wheat')
    })
    const stoneDrop = new FakeEntity({
      id: 3,
      x: 18.5,
      y: 64,
      z: 3.5,
      name: 'item',
      onGround: true,
      item: item('stone')
    })
    const airDrop = new FakeEntity({
      id: 4,
      x: 16.5,
      y: 64,
      z: 3.5,
      name: 'item',
      onGround: false,
      item: item('wheat')
    })
    const { process } = setup({
      world,
      scanner,
      entities: [wheatDrop, stoneDrop, airDrop]
    })
    process.farm()
    await primeScan(process)
    const cmd = process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.SET_GOAL_AND_PATH)
    const goals = (cmd.goal as GoalComposite).goals()
    expect(goals).toHaveLength(1)
    expect(goals[0]).toBeInstanceOf(GoalBlock)
    // BetterBlockPos floors x, y+0.1 and z
    expect(goals[0]!.isInGoal(20, 64, 3)).toBe(true)
  })

  it('honours farmMaxScanSize and only counts blocks with work', async () => {
    const world = new FakeWorld()
    const nonWork = new BlockPos(9, 64, 0)
    const first = new BlockPos(10, 64, 0)
    const second = new BlockPos(11, 64, 0)
    world.set(10, 64, 0, block('wheat', { age: 7 }))
    world.set(11, 64, 0, block('wheat', { age: 7 }))
    const scanner = new FakeScanner()
    scanner.result = [nonWork, first, second]
    const settings = new Settings()
    settings.farmMaxScanSize.value = 1
    const { process } = setup({ world, scanner, settings })
    process.farm()
    await primeScan(process)
    const cmd = process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.SET_GOAL_AND_PATH)
    const goals = (cmd.goal as GoalComposite).goals()
    expect(goals).toHaveLength(1)
    expect(goals[0]!.isInGoal(10, 64, 0)).toBe(true)
  })

  it('restricts work to the range around the farm centre', async () => {
    const world = new FakeWorld()
    world.set(10, 64, 0, block('wheat', { age: 7 }))
    world.set(3, 64, 0, block('wheat', { age: 7 }))
    const scanner = new FakeScanner()
    scanner.result = [new BlockPos(10, 64, 0), new BlockPos(3, 64, 0)]
    const { process } = setup({ world, scanner, playerPos: { x: 0.5, y: 64, z: 0.5 } })
    process.farm(5)
    await primeScan(process)
    const cmd = process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.SET_GOAL_AND_PATH)
    const goals = (cmd.goal as GoalComposite).goals()
    expect(goals).toHaveLength(1)
    expect(goals[0]!.isInGoal(3, 64, 0)).toBe(true)

    // explicit center overrides the player feet position
    const world2 = new FakeWorld()
    world2.set(10, 64, 0, block('wheat', { age: 7 }))
    world2.set(3, 64, 0, block('wheat', { age: 7 }))
    scanner.result = [new BlockPos(10, 64, 0), new BlockPos(3, 64, 0)]
    const second = setup({ world: world2, scanner })
    second.process.farm(5, new BlockPos(10, 64, 0))
    await primeScan(second.process)
    const goals2 = (second.process.onTick(false, true).goal as GoalComposite).goals()
    expect(goals2).toHaveLength(1)
    expect(goals2[0]!.isInGoal(10, 64, 0)).toBe(true)
  })

  it('calcFailed logs, notifies, loses control and pauses', async () => {
    const { process, logs } = setup()
    process.farm()
    await primeScan(process)
    const cmd = process.onTick(true, true)
    expect(cmd.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(process.isActive()).toBe(false)
    expect(logs.direct).toContain('Farm failed')
    expect(logs.notifications).toEqual([{ message: 'Farm failed', error: true }])
  })

  it('does not notify on failure when notificationOnFarmFail is false', async () => {
    const settings = new Settings()
    settings.notificationOnFarmFail.value = false
    const { process, logs } = setup({ settings })
    process.farm()
    await primeScan(process)
    process.onTick(false, true)
    expect(logs.direct).toContain('Farm failed')
    expect(logs.notifications).toEqual([])
  })

  it('breaks a mature crop in reach, aims at it and forces CLICK_LEFT', async () => {
    const world = new FakeWorld()
    const pos = new BlockPos(1, 64, 0)
    world.set(1, 64, 0, block('wheat', { age: 7 }))
    world.clipFn = () => new BlockHitResult(new Vec3(1.5, 64.5, 0.5), Direction.UP, pos)
    const scanner = new FakeScanner()
    scanner.result = [pos]
    const { process, look, input } = setup({
      world,
      scanner,
      mouseOver: () => new BlockHitResult(new Vec3(1.5, 64.5, 0.5), Direction.UP, pos)
    })
    process.farm()
    await primeScan(process)
    const cmd = process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(look.targets).toHaveLength(1)
    expect(look.targets[0]!.blockInteract).toBe(true)
    expect(input.isInputForcedDown(Input.CLICK_LEFT)).toBe(true)
  })

  it('plants seeds on nearby open farmland and forces CLICK_RIGHT', async () => {
    const world = new FakeWorld()
    const pos = new BlockPos(1, 64, 0)
    world.set(1, 64, 0, block('farmland', { moisture: 0 }))
    world.clipFn = () => new BlockHitResult(new Vec3(1.5, 65, 0.5), Direction.UP, pos)
    const scanner = new FakeScanner()
    scanner.result = [pos]
    const { process, look, input } = setup({
      world,
      scanner,
      items: [item('wheat_seeds')],
      mouseOver: () => new BlockHitResult(new Vec3(1.5, 65, 0.5), Direction.UP, pos)
    })
    process.farm()
    await primeScan(process)
    const cmd = process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(look.targets).toHaveLength(1)
    expect(input.isInputForcedDown(Input.CLICK_RIGHT)).toBe(true)
  })

  it('bonemeals a nearby immature crop and forces CLICK_RIGHT', async () => {
    const world = new FakeWorld()
    const pos = new BlockPos(1, 64, 0)
    world.set(1, 64, 0, block('wheat', { age: 0 }))
    world.clipFn = () => new BlockHitResult(new Vec3(1.5, 64.5, 0.5), Direction.UP, pos)
    const scanner = new FakeScanner()
    scanner.result = [pos]
    const { process, input } = setup({
      world,
      scanner,
      items: [item('bone_meal')],
      mouseOver: () => new BlockHitResult(new Vec3(1.5, 64.5, 0.5), Direction.UP, pos)
    })
    process.farm()
    await primeScan(process)
    const cmd = process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(input.isInputForcedDown(Input.CLICK_RIGHT)).toBe(true)
  })

  it('treats bamboo with a stage=1 top stalk as not bonemealable', async () => {
    const makeBambooWorld = (topStage: number): FakeWorld => {
      const world = new FakeWorld()
      // single stalk: the stalk itself is the top, so its stage drives validity
      world.set(1, 64, 0, block('bamboo', { age: 0, stage: topStage, leaves: 'large' }))
      world.clipFn = () => new BlockHitResult(new Vec3(1.5, 64.5, 0.5), Direction.UP, pos)
      return world
    }
    const pos = new BlockPos(1, 64, 0)
    const scanner = new FakeScanner()
    scanner.result = [pos]

    const bonemealable = setup({
      world: makeBambooWorld(0),
      scanner,
      items: [item('bone_meal')],
      mouseOver: () => new BlockHitResult(new Vec3(1.5, 64.5, 0.5), Direction.UP, pos)
    })
    bonemealable.process.farm()
    await primeScan(bonemealable.process)
    const cmd = bonemealable.process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(bonemealable.input.isInputForcedDown(Input.CLICK_RIGHT)).toBe(true)

    const stageOne = setup({
      world: makeBambooWorld(1),
      scanner,
      items: [item('bone_meal')],
      mouseOver: () => new BlockHitResult(new Vec3(1.5, 64.5, 0.5), Direction.UP, pos)
    })
    stageOne.process.farm()
    await primeScan(stageOne.process)
    const refused = stageOne.process.onTick(false, true)
    expect(refused.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(stageOne.input.isInputForcedDown(Input.CLICK_RIGHT)).toBe(false)
    expect(stageOne.process.isActive()).toBe(false)
  })

  it('uses the top stalk stage for multi-stalk bamboo bonemeal eligibility', async () => {
    const pos = new BlockPos(1, 64, 0)
    const makeBambooWorld = (topStage: number): FakeWorld => {
      const world = new FakeWorld()
      // 3-high stalk: the lower stalks have stage=0, only the top stalk drives validity
      world.set(1, 64, 0, block('bamboo', { age: 0, stage: 0, leaves: 'large' }))
      world.set(1, 65, 0, block('bamboo', { age: 0, stage: 0, leaves: 'large' }))
      world.set(1, 66, 0, block('bamboo', { age: 0, stage: topStage, leaves: 'large' }))
      world.clipFn = () => new BlockHitResult(new Vec3(1.5, 64.5, 0.5), Direction.UP, pos)
      return world
    }
    const scanner = new FakeScanner()
    scanner.result = [pos]

    const bonemealable = setup({
      world: makeBambooWorld(0),
      scanner,
      items: [item('bone_meal')],
      mouseOver: () => new BlockHitResult(new Vec3(1.5, 64.5, 0.5), Direction.UP, pos)
    })
    bonemealable.process.farm()
    await primeScan(bonemealable.process)
    const cmd = bonemealable.process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(bonemealable.input.isInputForcedDown(Input.CLICK_RIGHT)).toBe(true)

    const stageOne = setup({
      world: makeBambooWorld(1),
      scanner,
      items: [item('bone_meal')],
      mouseOver: () => new BlockHitResult(new Vec3(1.5, 64.5, 0.5), Direction.UP, pos)
    })
    stageOne.process.farm()
    await primeScan(stageOne.process)
    const refused = stageOne.process.onTick(false, true)
    expect(refused.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(stageOne.input.isInputForcedDown(Input.CLICK_RIGHT)).toBe(false)
    expect(stageOne.process.isActive()).toBe(false)
  })

  it('does not rescan when mineGoalUpdateInterval is 0', async () => {
    const world = new FakeWorld()
    world.set(10, 64, 0, block('wheat', { age: 7 }))
    const scanner = new FakeScanner()
    scanner.result = [new BlockPos(10, 64, 0)]
    const { process } = setup({ world, scanner, interval: 0 })
    process.farm()
    await primeScan(process)
    process.onTick(false, true)
    process.onTick(false, true)
    await Promise.resolve()
    expect(scanner.calls).toHaveLength(1)
  })

  it('rescans while active when mineGoalUpdateInterval elapses', async () => {
    const world = new FakeWorld()
    world.set(10, 64, 0, block('wheat', { age: 7 }))
    const scanner = new FakeScanner()
    scanner.result = [new BlockPos(10, 64, 0)]
    const { process } = setup({ world, scanner, interval: 1 })
    process.farm()
    await primeScan(process)
    expect(scanner.calls).toHaveLength(1)
    process.onTick(false, true) // tickCount 0 % 1 === 0 -> schedules another scan
    await Promise.resolve()
    expect(scanner.calls).toHaveLength(2)
  })
})
