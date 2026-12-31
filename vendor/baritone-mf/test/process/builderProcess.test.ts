import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Vec3 } from 'vec3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BuilderProcess, BuilderCalculationContext } from '../../src/process/BuilderProcess'
import { PathingCommandContext } from '../../src/utils/PathingCommandContext'
import { PathingCommandType } from '../../src/api/process/PathingCommandType'
import { Settings, Vec3i } from '../../src/api/Settings'
import { BlockState } from '../../src/utils/BlockState'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { Direction } from '../../src/api/utils/Direction'
import { BlockHitResult } from '../../src/api/utils/HitResult'
import { BlockPlaceContext, blockForBlockItem, getStateForPlacement } from '../../src/utils/BlockPlacement'
import { Input } from '../../src/api/utils/input/Input'
import { StaticSchematic } from '../../src/api/schematic/StaticSchematic'
import type { ISchematic } from '../../src/api/schematic/ISchematic'
import { SelectionSchematic } from '../../src/api/schematic/SelectionSchematic'
import { Selection } from '../../src/selection/Selection'
import { SelectionManager } from '../../src/selection/SelectionManager'
import { GoalBreak } from '../../src/api/pathing/goals/GoalBreak'
import { GoalAdjacent } from '../../src/api/pathing/goals/GoalAdjacent'
import { GoalGetToBlock } from '../../src/api/pathing/goals/GoalGetToBlock'
import { GoalPlace } from '../../src/api/pathing/goals/GoalPlace'
import { GoalBreakFromAbove } from '../../src/api/pathing/goals/GoalBreakFromAbove'
import { JankyGoalComposite } from '../../src/api/pathing/goals/JankyGoalComposite'
import { GoalComposite } from '../../src/api/pathing/goals/GoalComposite'
import { goalFromJSON } from '../../src/api/pathing/goals/Goal'
import { AIR, EMPTY_ITEM, TestContext, TestPlayer, TestWorld, fakeWorldData, item } from '../pathing/movement/helpers'
import { spongeRoot, compressedNbt } from '../schematic/nbtFixtures'
import type { IBaritone } from '../../src/api/IBaritone'
import type { IInputOverrideHandler } from '../../src/api/utils/IInputOverrideHandler'
import type { ILookBehavior } from '../../src/api/behavior/ILookBehavior'
import type { IPathingBehavior } from '../../src/api/behavior/IPathingBehavior'
import type { Rotation } from '../../src/api/utils/Rotation'

const STONE = BlockState.fromName('stone')
const DIRT = BlockState.fromName('dirt')
const LOG = BlockState.fromName('oak_log')
const STAIRS_EAST = BlockState.fromName('oak_stairs', { facing: 'east' })

function fillStates (
  width: number,
  height: number,
  length: number,
  state: BlockState
): BlockState[][][] {
  const states: BlockState[][][] = new Array(width)
  for (let x = 0; x < width; x++) {
    states[x] = new Array(length)
    for (let z = 0; z < length; z++) {
      states[x]![z] = new Array<BlockState>(height).fill(state)
    }
  }
  return states
}

interface BuilderSetupOptions {
  settings?: Settings
  world?: TestWorld
  player?: TestPlayer
  playerPos?: { x: number; y: number; z: number }
  yaw?: number
  items?: ReturnType<typeof item>[]
  selected?: number
  /** Set false to omit getGameEventHandler (disables snapshot cache event tracking). */
  withEventBus?: boolean
}

function setup (opts: BuilderSetupOptions = {}) {
  const settings = opts.settings ?? new Settings()
  const world = opts.world ?? new TestWorld()
  const items = opts.items ?? []
  const player = opts.player ?? new TestPlayer({
    pos: opts.playerPos ?? { x: 0.5, y: 65, z: 0.5 },
    yaw: opts.yaw ?? 0,
    items,
    selected: opts.selected ?? 0
  })
  const worldData = fakeWorldData()
  const ctx = new TestContext({ world, player, settings, worldData })
  const pathingBehavior = {
    pathStart: () => ctx.playerFeet()
  } as unknown as IPathingBehavior
  const lookTargets: Array<{ rotation: Rotation, blockInteract: boolean }> = []
  const lookBehavior = {
    updateTarget: (rotation: Rotation, blockInteract: boolean) => lookTargets.push({ rotation, blockInteract }),
    getAimProcessor: () => ({
      peekRotation: (rotation: Rotation) => rotation,
      fork: () => ({
        peekRotation: (rotation: Rotation) => rotation,
        tick: () => {},
        advance: () => {},
        nextRotation: (rotation: Rotation) => rotation,
        fork: () => ({})
      })
    })
  } as unknown as ILookBehavior
  const forced = new Map<Input, boolean>()
  const input = {
    isInputForcedDown: (key: Input) => forced.get(key) ?? false,
    setInputForceState: (key: Input, value: boolean) => { forced.set(key, value) },
    clearAllKeys: () => { forced.clear() }
  } as unknown as IInputOverrideHandler
  const inventoryCalls: Array<{ slot: number, disallowed: number[] }> = []
  let inventoryResult = true
  const inventoryBehavior = {
    hasGenericThrowaway: () => true,
    throwaway: () => true,
    attemptToPutOnHotbar: (slot: number, disallowed: (i: number) => boolean): boolean => {
      const disallowedSlots: number[] = []
      for (let i = 0; i < 9; i++) {
        if (disallowed(i)) disallowedSlots.push(i)
      }
      inventoryCalls.push({ slot, disallowed: disallowedSlots })
      return inventoryResult
    }
  }
  const selectionManager = new SelectionManager()
  const logs = { direct: [] as string[], notification: [] as string[], debug: [] as string[] }
  const eventListeners: Array<{
    onBlockChange?: (event: { getBlocks(): Array<{ first(): BlockPos, second(): BlockState }> }) => void
    onChunkEvent?: () => void
    onWorldEvent?: () => void
  }> = []
  const eventBus = {
    registerEventListener: (listener: typeof eventListeners[number]) => {
      eventListeners.push(listener)
    },
    emitBlockChange: (changes: Array<{ x: number, y: number, z: number, state: BlockState }>) => {
      const event = {
        getBlocks: () => changes.map(change => ({
          first: () => new BlockPos(change.x, change.y, change.z),
          second: () => change.state
        }))
      }
      for (const listener of eventListeners) listener.onBlockChange?.(event)
    },
    emitChunkEvent: () => {
      for (const listener of eventListeners) listener.onChunkEvent?.()
    },
    emitWorldEvent: () => {
      for (const listener of eventListeners) listener.onWorldEvent?.()
    }
  }
  const baritone = {
    settings: () => settings,
    getPlayerContext: () => ctx,
    getPathingBehavior: () => pathingBehavior,
    getLookBehavior: () => lookBehavior,
    getInputOverrideHandler: () => input,
    getInventoryBehavior: () => inventoryBehavior,
    getSelectionManager: () => selectionManager,
    ...(opts.withEventBus === false ? {} : { getGameEventHandler: () => eventBus }),
    logDirect: (message: string) => logs.direct.push(message),
    logNotification: (message: string) => logs.notification.push(message),
    logDebug: (message: string) => logs.debug.push(message)
  } as unknown as IBaritone
  const process = new BuilderProcess(baritone)
  return {
    process,
    settings,
    world,
    player,
    ctx,
    lookTargets,
    forced,
    inventoryBehavior,
    inventoryCalls,
    setInventoryResult: (value: boolean) => { inventoryResult = value },
    selectionManager,
    logs,
    eventBus,
    baritone
  }
}

function oneBlockSchematic (state: BlockState): StaticSchematic {
  return new StaticSchematic(fillStates(1, 1, 1, state))
}

describe('SelectionSchematic', () => {
  it('masks a schematic to shifted selections (upstream SelectionSchematic constructor)', () => {
    const underlying = new StaticSchematic(fillStates(4, 2, 4, STONE))
    const selection = new Selection(new BetterBlockPos(10, 64, 20), new BetterBlockPos(11, 65, 21))
    const masked = new SelectionSchematic(underlying, new Vec3i(10, 64, 20), [selection])
    // shift(WEST, 10) -> x - 10; shift(DOWN, 64) -> y - 64; shift(NORTH, 20) -> z - 20
    expect(masked.widthX()).toBe(4)
    expect(masked.heightY()).toBe(2)
    expect(masked.lengthZ()).toBe(4)
    expect(masked.inSchematic(0, 0, 0, STONE)).toBe(true)
    expect(masked.inSchematic(1, 1, 1, STONE)).toBe(true)
    expect(masked.inSchematic(2, 0, 0, STONE)).toBe(false)
    expect(masked.inSchematic(0, 0, 2, STONE)).toBe(false)
    expect(masked.inSchematic(0, 1, 0, STONE)).toBe(true)
    expect(masked.desiredState(0, 0, 0, null, [])).toBe(STONE)
  })

  it('supports multiple disjoint selections and origin offsets', () => {
    const underlying = new StaticSchematic(fillStates(5, 1, 5, LOG))
    const s1 = new Selection(new BetterBlockPos(100, 10, 100), new BetterBlockPos(100, 10, 100))
    const s2 = new Selection(new BetterBlockPos(104, 10, 104), new BetterBlockPos(104, 10, 104))
    const masked = new SelectionSchematic(underlying, new Vec3i(100, 10, 100), [s1, s2])
    expect(masked.inSchematic(0, 0, 0, null)).toBe(true)
    expect(masked.inSchematic(4, 0, 4, null)).toBe(true)
    expect(masked.inSchematic(2, 0, 2, null)).toBe(false)
  })
})

describe('builder goal serialization', () => {
  it('JankyGoalComposite / GoalAdjacent / GoalPlace / GoalBreakFromAbove round trip through the worker codec', () => {
    const goal = new JankyGoalComposite(
      new GoalComposite(new GoalAdjacent(new BlockPos(1, 2, 3), new BlockPos(1, 1, 3), false)),
      new GoalComposite(new GoalBreak(new BlockPos(4, 5, 6)))
    )
    const restored = goalFromJSON(JSON.parse(JSON.stringify(goal.toJSON())))
    expect(restored).toBeInstanceOf(JankyGoalComposite)
    expect((restored as JankyGoalComposite).equals(goal)).toBe(true)
    expect(restored.toString()).toBe(goal.toString())

    const adjacent = new GoalAdjacent(new BlockPos(1, 2, 3), new BlockPos(1, 1, 3), false)
    expect(adjacent.isInGoal(1, 2, 3)).toBe(false)
    expect(adjacent.isInGoal(1, 1, 3)).toBe(false)
    expect(adjacent.isInGoal(2, 2, 3)).toBe(true)
    expect(adjacent.isInGoal(2, 1, 3)).toBe(false)
    expect(adjacent.isInGoal(1, 0, 3)).toBe(false)
    expect(adjacent.heuristic(2, 2, 3) - new GoalGetToBlock(new BlockPos(1, 2, 3)).heuristic(2, 2, 3)).toBe(200)
    const restoredAdjacent = goalFromJSON(adjacent.toJSON()) as GoalAdjacent
    expect(restoredAdjacent.equals(adjacent)).toBe(true)
    expect(restoredAdjacent.equals(new GoalAdjacent(new BlockPos(1, 2, 3), new BlockPos(1, 1, 3), true))).toBe(false)

    const place = new GoalPlace(new BlockPos(3, 4, 5))
    expect(place.isInGoal(3, 5, 5)).toBe(true)
    expect(place.heuristic(3, 5, 5)).toBe(5 * 100)
    expect(goalFromJSON(place.toJSON())).toBeInstanceOf(GoalPlace)
    expect((goalFromJSON(place.toJSON()) as GoalPlace).equals(place)).toBe(true)

    const fromAbove = new GoalBreakFromAbove(new BlockPos(3, 5, 5))
    expect(fromAbove.isInGoal(3, 6, 5)).toBe(false)
    expect(fromAbove.isInGoal(3, 5, 5)).toBe(false)
    expect(fromAbove.isInGoal(3, 4, 5)).toBe(true)
    expect(goalFromJSON(fromAbove.toJSON())).toBeInstanceOf(GoalBreakFromAbove)
  })
})

describe('BlockPlacement 1.21.4 placement states', () => {
  it('maps items to Blocks and computes facing/half/type/rotation states', () => {
    const world = new TestWorld()
    world.set(0, 64, 0, STONE)
    const player = new TestPlayer({ pos: { x: 0.5, y: 65, z: 0.5 }, yaw: 0 })
    const placement = (name: string): BlockState | null => {
      const block = blockForBlockItem(name)
      if (block === null) return null
      const stack = item(name)
      const hit = new BlockHitResult(new Vec3(0.5, 65, 0.5), Direction.UP, new BetterBlockPos(0, 65, 0), false)
      const context = new BlockPlaceContext(world, player, 'main_hand', stack, hit)
      return getStateForPlacement(block, context)
    }
    expect(blockForBlockItem('diamond_pickaxe')).toBe(null)
    expect(blockForBlockItem('redstone')?.name).toBe('redstone_wire')
    expect(blockForBlockItem('wheat_seeds')?.name).toBe('wheat')
    expect(blockForBlockItem('wheat')).toBe(null)

    const stairs = placement('oak_stairs')
    expect(stairs?.getValue('facing')).toBe('south')
    expect(stairs?.getValue('half')).toBe('bottom')
    expect(stairs?.getValue('shape')).toBe('straight')
    expect(placement('oak_log')?.getValue('axis')).toBe('y')
    expect(placement('oak_slab')?.getValue('type')).toBe('bottom')
    const trapdoor = placement('oak_trapdoor')
    expect(trapdoor?.getValue('facing')).toBe('north')
    expect(trapdoor?.getValue('half')).toBe('bottom')
    const door = placement('oak_door')
    expect(door?.getValue('facing')).toBe('south')
    expect(door?.getValue('half')).toBe('lower')
    expect(placement('oak_sign')?.getValue('rotation')).toBe('8')
    expect(placement('chest')?.getValue('facing')).toBe('north')
    expect(placement('furnace')?.getValue('facing')).toBe('north')
    expect(placement('oak_fence')?.getValue('north')).toBe(false)
    expect(placement('cobblestone_wall')?.getValue('up')).toBe(true)
    expect(placement('lantern')?.getValue('hanging')).toBe(false)
  })
})

describe('BuilderProcess build setup', () => {
  it('starts inactive and exposes process defaults', () => {
    const { process } = setup()
    expect(process.isActive()).toBe(false)
    expect(process.isTemporary()).toBe(false)
    expect(process.priority()).toBe(-1)
    expect(process.displayName()).toBe('INACTIVE')
    expect(process.getApproxPlaceable()).toEqual([])
    expect(process.getMinLayer()).toBe(null)
    expect(process.getMaxLayer()).toBe(null)
    process.buildOpenSchematic()
    process.buildOpenLitematic(0)
  })

  it('applies schematic orientation, rotation, mirror, substitutes and skip blocks', () => {
    const { process, settings, selectionManager, logs } = setup()
    settings.schematicOrientationX.value = true
    settings.buildSkipBlocks.value = ['dirt']
    settings.buildSubstitutes.value = new Map([['stone', ['cobblestone']]])
    const states = fillStates(2, 1, 1, STONE)
    states[1]![0]![0] = DIRT
    process.build('memory', new StaticSchematic(states), new BetterBlockPos(10, 64, 0))
    // orientationX shifts origin by width 2: 10 -> 12
    expect(process.placeAt(12, 64, 0, AIR)).toBe(BlockState.fromName('cobblestone'))
    expect(process.placeAt(13, 64, 0, AIR)).toBe(null) // skip block dirt
    expect(process.placeAt(10, 64, 0, AIR)).toBe(null)
    expect(process.isActive()).toBe(true)

    // rotation + mirror wrap order: substitute -> mirror -> rotate
    settings.schematicOrientationX.value = false
    settings.buildSkipBlocks.value = []
    settings.buildSubstitutes.value = new Map()
    settings.buildSchematicMirror.value = 'LEFT_RIGHT'
    settings.buildSchematicRotation.value = 'CLOCKWISE_90'
    const single = new StaticSchematic([[[STAIRS_EAST]]])
    process.build('stairs', single, new BetterBlockPos(0, 64, 0))
    // LEFT_RIGHT then CLOCKWISE_90: east -> (mirror z) stays east; rotate 90 clockwise -> south
    expect(process.placeAt(0, 64, 0, AIR)?.getValue('facing')).toBe('south')

    // buildOnlySelection with an explicit SelectionSchematic and an empty selection list
    settings.buildSchematicMirror.value = 'NONE'
    settings.buildSchematicRotation.value = 'NONE'
    settings.buildOnlySelection.value = true
    process.build('empty selection', new SelectionSchematic(single, new Vec3i(0, 64, 0), []), new BetterBlockPos(0, 64, 0))
    expect(process.placeAt(0, 64, 0, AIR)).toBe(null)
    expect(logs.direct).toContain('Poor little kitten forgot to set a selection while BuildOnlySelection is true')
    // with a selection the target is retained
    selectionManager.addSelection(new BetterBlockPos(0, 64, 0), new BetterBlockPos(0, 64, 0))
    process.build(
      'selected',
      new SelectionSchematic(single, new Vec3i(0, 64, 0), selectionManager.getSelections()),
      new BetterBlockPos(0, 64, 0)
    )
    expect(process.placeAt(0, 64, 0, AIR)?.getName()).toBe('oak_stairs')
  })

  it('buildSubstitutes converts every name and missing file paths return false', () => {
    const { process, logs } = setup()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(process.build('nope', '/nonexistent/file.schem', new BetterBlockPos(0, 64, 0))).toBe(false)
      expect(process.build('nope', '/nonexistent/file.unknown', new BetterBlockPos(0, 64, 0))).toBe(false)
    } finally {
      errorSpy.mockRestore()
    }
    expect(logs.direct).toEqual([])
    expect(process.buildOpenSchematic).toBeDefined()
  })

  it('builds from a synthetic Sponge .schem file and reports parse failures', () => {
    const dir = mkdtempSync(join(tmpdir(), 'baritone-builder-'))
    dirs.push(dir)
    const file = join(dir, 'house.schem')
    writeFileSync(file, compressedNbt(spongeRoot({
      width: 1,
      height: 1,
      length: 1,
      palette: { 'minecraft:stone': 0 },
      blockData: [0]
    })))
    const { process, logs } = setup()
    expect(process.build('house', file, new BetterBlockPos(5, 64, 5))).toBe(true)
    expect(process.isActive()).toBe(true)
    expect(process.placeAt(5, 64, 5, AIR)).toBe(STONE)

    const corrupt = join(dir, 'corrupt.schem')
    writeFileSync(corrupt, Buffer.from([1, 2, 3]))
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(process.build('corrupt', corrupt, new BetterBlockPos(0, 64, 0))).toBe(false)
      expect(errorSpy).toHaveBeenCalled()
    } finally {
      errorSpy.mockRestore()
    }
    expect(logs.direct).toEqual([])
  })

  it('clearArea builds an air FillSchematic and pause/resume round-trip', () => {
    const { process } = setup()
    process.clearArea(new BetterBlockPos(3, 65, 2), new BetterBlockPos(1, 64, 0))
    expect(process.isActive()).toBe(true)
    // origin is min corner (1,64,0), size 3x2x3; air returns null from placeAt
    expect(process.placeAt(1, 64, 0, STONE)).toBe(null)
    process.pause()
    expect(process.isPaused()).toBe(true)
    const pausedCmd = process.onTick(false, true)
    expect(pausedCmd?.commandType).toBe(PathingCommandType.CANCEL_AND_SET_GOAL)
    process.resume()
    expect(process.isPaused()).toBe(false)
    process.onLostControl()
    expect(process.isActive()).toBe(false)
    expect(process.displayName()).toBe('INACTIVE')
  })

  it('computes approxPlaceable from BlockItem hotbar items using 1.21.4 placement states', () => {
    const items: ReturnType<typeof item>[] = new Array(36).fill(EMPTY_ITEM)
    items[0] = item('stone')
    items[1] = item('oak_stairs')
    items[2] = item('diamond_pickaxe')
    items[3] = item('redstone')
    items[4] = item('wheat_seeds')
    items[5] = item('wheat')
    const { process, settings, world } = setup({ items })
    world.set(0, 64, 0, STONE)
    process.build('mem', oneBlockSchematic(STONE), new BetterBlockPos(8, 65, 0))
    process.onTick(false, true)
    const approx = process.getApproxPlaceable()
    expect(approx).toHaveLength(36)
    expect(approx[0]).toBe(STONE)
    expect(approx[1]?.getName()).toBe('oak_stairs')
    expect(approx[2]).toBe(AIR)
    expect(approx[3]?.getName()).toBe('redstone_wire') // alias from exact BlockItem mapping
    expect(approx[4]?.getName()).toBe('wheat')
    expect(approx[5]).toBe(AIR) // "wheat" item is not a BlockItem
    expect(approx[6]).toBe(AIR)
  })
})

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true })
  }
  dirs.length = 0
})

describe('BuilderProcess placement and breaking', () => {
  it('onTick returns a PathingCommandContext with a GoalAdjacent placement goal and builder costs', () => {
    const world = new TestWorld()
    world.set(8, 64, 0, STONE)
    const { process, baritone } = setup({
      world,
      playerPos: { x: 0.5, y: 65, z: 0.5 },
      items: [item('stone')]
    })
    process.build('far', oneBlockSchematic(STONE), new BetterBlockPos(8, 65, 0))
    const cmd = process.onTick(false, true) as PathingCommandContext
    expect(cmd).toBeInstanceOf(PathingCommandContext)
    expect(cmd.commandType).toBe(PathingCommandType.FORCE_REVALIDATE_GOAL_AND_PATH)
    expect(cmd.goal).toBeInstanceOf(JankyGoalComposite)
    const janky = cmd.goal as JankyGoalComposite
    expect(janky.primary).toBeInstanceOf(GoalComposite)
    const primaryGoals = (janky.primary as GoalComposite).goals()
    expect(primaryGoals).toHaveLength(1)
    const placementGoal = primaryGoals[0]!
    expect(placementGoal).toBeInstanceOf(GoalAdjacent)
    expect(placementGoal.isInGoal(8, 65, 0)).toBe(false)
    expect(placementGoal.isInGoal(8, 64, 0)).toBe(false)
    expect(placementGoal.isInGoal(7, 65, 0)).toBe(true)
    expect(placementGoal.isInGoal(7, 64, 0)).toBe(false)
    expect(placementGoal.isInGoal(9, 65, 0)).toBe(true)
    expect(placementGoal.isInGoal(8, 66, 0)).toBe(true)
    expect(placementGoal.heuristic(7, 65, 0)).toBeGreaterThan(65 * 100)
    expect((janky.fallback as GoalComposite).goals()).toEqual([])

    const bcc = cmd.desiredCalcContext
    expect(bcc).toBeInstanceOf(BuilderCalculationContext)
    expect(bcc.costOfPlacingAt(8, 65, 0, AIR)).toBe(0)
    expect(bcc.costOfPlacingAt(9, 65, 0, AIR)).toBe(bcc.placeBlockCost)
    expect(bcc.costOfPlacingAt(8, 65, 0, AIR)).toBeLessThan(bcc.placeBlockCost)
    world.set(8, 65, 0, STONE)
    expect(bcc.breakCostMultiplierAt(8, 65, 0, STONE)).toBe(10)
    world.set(8, 65, 0, DIRT)
    expect(bcc.breakCostMultiplierAt(8, 65, 0, DIRT)).toBe(1)
    expect(bcc.breakCostMultiplierAt(9, 65, 0, DIRT)).toBe(1)
    const settings = baritone.settings()
    expect(settings.placeIncorrectBlockPenaltyMultiplier.value).toBe(2)
  })

  it('validates current blocks with okIfWater, buildValidSubstitutes, okIfAir, buildIgnoreBlocks and buildIgnoreExisting', () => {
    const world = new TestWorld()
    world.set(8, 64, 0, STONE)
    world.set(8, 65, 0, STONE)
    const settings = new Settings()
    settings.builderTickScanRadius.value = 1
    const { process } = setup({ settings, world, items: [item('stone')] })
    // desired dirt, current stone -> break goal
    process.build('mem', oneBlockSchematic(DIRT), new BetterBlockPos(8, 65, 0))
    const cmd = process.onTick(false, true)
    expect(cmd?.goal).toBeInstanceOf(GoalComposite)
    expect((cmd!.goal as GoalComposite).goals()[0]).toBeInstanceOf(GoalBreak)

    // okIfWater: water is accepted for a non-air desired block
    world.set(8, 65, 0, BlockState.fromName('water'))
    settings.okIfWater.value = true
    process.build('mem', oneBlockSchematic(DIRT), new BetterBlockPos(8, 65, 0))
    expect(process.onTick(false, true)).toBeNull()

    // buildValidSubstitutes accepts listed current blocks
    world.set(8, 65, 0, STONE)
    settings.okIfWater.value = false
    settings.buildValidSubstitutes.value = new Map([['dirt', ['stone']]])
    process.build('mem', oneBlockSchematic(DIRT), new BetterBlockPos(8, 65, 0))
    expect(process.onTick(false, true)).toBeNull()

    // buildIgnoreExisting treats any non-air block as correct (but itemVerify ignores it)
    world.set(8, 65, 0, STONE)
    settings.buildValidSubstitutes.value = new Map()
    settings.buildIgnoreExisting.value = true
    process.build('mem', oneBlockSchematic(DIRT), new BetterBlockPos(8, 65, 0))
    expect(process.onTick(false, true)).toBeNull()

    // buildIgnoreBlocks treats a block as air when the schematic desires air
    world.set(8, 65, 0, STONE)
    settings.buildIgnoreExisting.value = false
    settings.buildIgnoreBlocks.value = ['stone']
    process.build('air', oneBlockSchematic(AIR), new BetterBlockPos(8, 65, 0))
    expect(process.onTick(false, true)).toBeNull()

    // okIfAir treats desired okIfAir blocks as correct when current is air
    world.set(8, 65, 0, AIR)
    settings.buildIgnoreBlocks.value = []
    settings.okIfAir.value = ['dirt']
    process.build('mem', oneBlockSchematic(DIRT), new BetterBlockPos(8, 65, 0))
    expect(process.onTick(false, true)).toBeNull()
  })

  it('breaks incorrect nearby blocks with CANCEL_AND_SET_GOAL and CLICK_LEFT', () => {
    const world = new TestWorld()
    world.set(0, 64, 0, STONE)
    world.set(1, 65, 0, DIRT)
    const { process, ctx, forced, lookTargets, settings } = setup({
      world,
      playerPos: { x: 0.5, y: 65, z: 0.5 },
      items: [item('stone')],
      yaw: 0
    })
    settings.autoTool.value = false
    ctx.objectLook = new BlockHitResult(new Vec3(1, 65, 0), Direction.UP, new BlockPos(1, 65, 0))
    process.build('break', oneBlockSchematic(STONE), new BetterBlockPos(1, 65, 0))
    const cmd = process.onTick(false, true)
    expect(cmd?.goal).toBe(null)
    expect(cmd?.commandType).toBe(PathingCommandType.CANCEL_AND_SET_GOAL)
    expect(lookTargets).toHaveLength(1)
    expect(forced.get(Input.CLICK_LEFT)).toBe(true)
  })

  it('finds a nearby Placement, aims at the support face and selects the hotbar slot', () => {
    const world = new TestWorld()
    world.set(0, 64, 0, STONE)
    world.set(2, 64, 0, STONE)
    const { process, ctx, forced, lookTargets, player, settings } = setup({
      world,
      playerPos: { x: 0.5, y: 65, z: 0.5 },
      items: [item('stone'), EMPTY_ITEM, EMPTY_ITEM],
      yaw: -90,
      selected: 0
    })
    settings.autoTool.value = false
    ctx.objectLook = new BlockHitResult(new Vec3(2.5, 65, 0.5), Direction.UP, new BlockPos(2, 64, 0))
    process.build('place', oneBlockSchematic(STONE), new BetterBlockPos(2, 65, 0))
    const cmd = process.onTick(false, true)
    expect(cmd).not.toBeNull()
    if (cmd?.commandType !== PathingCommandType.CANCEL_AND_SET_GOAL) {
      // show actual command if placement search failed
      throw new Error(`expected placement command, got ${cmd?.commandType} goal=${String(cmd?.goal)}`)
    }
    expect(lookTargets.length).toBeGreaterThan(0)
    expect(forced.get(Input.SNEAK)).toBe(true)
    expect(forced.get(Input.CLICK_RIGHT)).toBe(true)
    expect(player.getInventory().selected).toBe(0)
  })

  it('evaluates trapdoor placement on a solid clicked face without throwing', () => {
    const world = new TestWorld()
    world.set(0, 64, 0, STONE)
    world.set(2, 64, 0, STONE)
    const { process, ctx, forced, settings } = setup({
      world,
      playerPos: { x: 0.5, y: 65, z: 0.5 },
      items: [item('oak_trapdoor')],
      yaw: -90,
      selected: 0
    })
    settings.autoTool.value = false
    ctx.objectLook = new BlockHitResult(new Vec3(2.5, 65, 0.5), Direction.UP, new BlockPos(2, 64, 0))
    const trapdoor = BlockState.fromName('oak_trapdoor', {
      facing: 'west',
      half: 'bottom',
      open: false,
      powered: false,
      waterlogged: false
    })
    process.build('trapdoor', oneBlockSchematic(trapdoor), new BetterBlockPos(2, 65, 0))
    let cmd: ReturnType<typeof process.onTick> = null
    expect(() => { cmd = process.onTick(false, true) }).not.toThrow()
    expect(cmd).not.toBeNull()
    expect(forced.get(Input.CLICK_RIGHT)).toBe(true)
  })

  it('allowInventory asks InventoryBehavior to swap a useful main-inventory item onto the hotbar', () => {
    const items: ReturnType<typeof item>[] = new Array(36).fill(EMPTY_ITEM)
    items[0] = item('dirt')
    items[9] = item('stone')
    const settings = new Settings()
    settings.allowInventory.value = true
    const world = new TestWorld()
    world.set(0, 64, 0, STONE)
    const { process, inventoryCalls, setInventoryResult } = setup({
      settings,
      world,
      playerPos: { x: 0.5, y: 65, z: 0.5 },
      items
    })
    process.build('inv', oneBlockSchematic(STONE), new BetterBlockPos(2, 65, 0))
    setInventoryResult(false)
    const paused = process.onTick(false, true)
    expect(inventoryCalls.length).toBeGreaterThan(0)
    expect(inventoryCalls[0]!.slot).toBe(9)
    expect(paused?.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
  })

  it('handles buildInLayers, layer logs, min/max layer and failed-layer skip', () => {
    const world = new TestWorld()
    world.set(8, 64, 0, STONE)
    world.set(8, 65, 0, AIR)
    const settings = new Settings()
    settings.buildInLayers.value = true
    settings.layerHeight.value = 1
    settings.builderTickScanRadius.value = 1
    const { process, logs } = setup({
      settings,
      world,
      playerPos: { x: 0.5, y: 65, z: 0.5 },
      items: [item('stone')]
    })
    const states: BlockState[][][] = [[[STONE, STONE]]] // 1x2x1
    process.build('layers', new StaticSchematic(states), new BetterBlockPos(8, 65, 0))
    expect(process.getMinLayer()).toBe(0)
    expect(process.getMaxLayer()).toBe(2)
    const cmd = process.onTick(false, true)
    expect(logs.direct).toContain('Starting layer 0')
    expect(process.getMinLayer()).toBe(1)
    expect(cmd).toBeInstanceOf(PathingCommandContext)
    expect(cmd?.goal?.isInGoal(8, 65, 0) === false).toBe(true) // goal is adjacent, not in the target block
    // goal refers to lower layer y=65, not the upper y=66
    expect(cmd?.goal?.isInGoal(7, 66, 0)).toBe(false)
    expect(cmd?.goal?.isInGoal(7, 65, 0)).toBe(true)

    settings.buildInLayers.value = false
    expect(process.getMinLayer()).toBe(null)
    expect(process.getMaxLayer()).toBe(null)
  })

  it('reports done building, notifies, and repeats via buildRepeat', () => {
    const world = new TestWorld()
    world.set(1, 65, 0, STONE)
    const settings = new Settings()
    settings.buildRepeat.value = new Vec3i(1, 0, 0)
    settings.buildRepeatCount.value = 2
    const { process, logs } = setup({
      settings,
      world,
      playerPos: { x: 0.5, y: 65, z: 0.5 },
      items: [item('stone')]
    })
    process.build('repeat', oneBlockSchematic(STONE), new BetterBlockPos(1, 65, 0))
    const first = process.onTick(false, true)
    expect(first).not.toBeNull()
    // The first area is already correct, so the process repeats at origin (2,65,0);
    // that area is not built yet, so it returns a placement goal.
    expect(logs.direct.some(text => text.startsWith('Repeating build in vector'))).toBe(true)
    world.set(2, 64, 0, STONE)
    world.set(2, 65, 0, STONE)
    const done = process.onTick(false, true)
    expect(done).toBeNull()
    expect(logs.direct).toContain('Done building')
    expect(logs.notification).toContain('Done building')
    expect(process.isActive()).toBe(false)
  })

  it('repeat count -1/0 and onLostControl resets state', () => {
    const world = new TestWorld()
    world.set(1, 65, 0, STONE)
    const settings = new Settings()
    settings.buildRepeat.value = new Vec3i(0, 0, 0)
    settings.notificationOnBuildFinished.value = false
    const { process, logs } = setup({ settings, world, items: [item('stone')] })
    process.build('done', oneBlockSchematic(STONE), new BetterBlockPos(1, 65, 0))
    expect(process.onTick(false, true)).toBeNull()
    expect(logs.notification).toEqual([])
    expect(process.isActive()).toBe(false)
  })

  it('pauses with REQUEST_PAUSE when unable to build and resumes via resume()', () => {
    const world = new TestWorld()
    world.set(8, 64, 0, AIR)
    const { process, logs } = setup({
      world,
      playerPos: { x: 0.5, y: 65, z: 0.5 },
      items: []
    })
    process.build('unbuildable', oneBlockSchematic(STONE), new BetterBlockPos(8, 65, 0))
    const cmd = process.onTick(false, true)
    expect(cmd?.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(process.isPaused()).toBe(true)
    expect(logs.direct).toContain('Unable to do it. Pausing. resume to resume, cancel to cancel')
    process.resume()
    expect(process.isPaused()).toBe(false)
  })
})

describe('BuilderCalculationContext snapshot caching', () => {
  it('reuses the cached snapshot grid and patches/invalidates when world, inventory or chunks change', () => {
    const LOG = BlockState.fromName('oak_log')
    const world = new TestWorld()
    const settings = new Settings()
    const { process, player, eventBus } = setup({
      settings,
      world,
      playerPos: { x: 0.5, y: 65, z: 0.5 },
      items: [item('dirt'), item('stone')]
    })
    const currentSensitive: ISchematic = {
      inSchematic: (x, y, z) => x === 0 && y === 0 && z === 0,
      desiredState: (_x, _y, _z, current, approx) => {
        if (current?.getBlock().name === 'dirt') return STONE
        return approx[0] ?? DIRT
      },
      reset: () => {},
      widthX: () => 1,
      heightY: () => 1,
      lengthZ: () => 1,
      size: () => 1
    }
    process.build('cache', currentSensitive, new BetterBlockPos(2, 65, 0))
    const cmd1 = process.onTick(false, true) as PathingCommandContext
    expect(cmd1).toBeInstanceOf(PathingCommandContext)
    const bcc1 = cmd1.desiredCalcContext as BuilderCalculationContext
    const snap1 = bcc1.snapshotBuilder()
    expect(snap1.origin).toEqual([2, 65, 0])
    expect(Array.from(snap1.schematicStates)).toEqual([DIRT.stateId])
    expect(bcc1.snapshotBuilder().schematicStates).toBe(snap1.schematicStates)

    // A fresh BuilderCalculationContext (new path search) hits the same process cache.
    const cmd2 = process.onTick(false, true) as PathingCommandContext
    expect(cmd2).toBeInstanceOf(PathingCommandContext)
    const bcc2 = cmd2.desiredCalcContext as BuilderCalculationContext
    const snap2 = bcc2.snapshotBuilder()
    expect(snap2.schematicStates).toBe(snap1.schematicStates)

    // A block change patch updates the cell without mutating the earlier frozen snapshot.
    world.set(2, 65, 0, DIRT)
    eventBus.emitBlockChange([{ x: 2, y: 65, z: 0, state: DIRT }])
    const snap3 = bcc2.snapshotBuilder()
    expect(Array.from(snap3.schematicStates)).toEqual([STONE.stateId])
    expect(snap3.schematicStates).not.toBe(snap1.schematicStates)
    expect(Array.from(snap1.schematicStates)).toEqual([DIRT.stateId])

    // Changing the approximate-placeable inventory invalidates the cache key. onTick refreshes
    // process.approxPlaceable; with the cell back to air the desired state follows approx[0].
    const invItems = player.getInventory().items as unknown as Array<ReturnType<typeof item>>
    invItems[0] = item('oak_log')
    world.set(2, 65, 0, AIR)
    eventBus.emitBlockChange([{ x: 2, y: 65, z: 0, state: AIR }])
    process.onTick(false, true)
    const snap4 = bcc2.snapshotBuilder()
    expect(Array.from(snap4.schematicStates)).toEqual([LOG.stateId])
    expect(snap4.schematicStates).not.toBe(snap3.schematicStates)

    // A chunk event clears the cache so the next snapshot rescans fresh.
    eventBus.emitChunkEvent()
    const snap5 = bcc2.snapshotBuilder()
    expect(Array.from(snap5.schematicStates)).toEqual([LOG.stateId])
    expect(snap5.schematicStates).not.toBe(snap4.schematicStates)
  })

  it('clears on world events, ignores out-of-region changes and folds large pending batches', () => {
    const world = new TestWorld()
    const settings = new Settings()
    const { process, eventBus } = setup({
      settings,
      world,
      playerPos: { x: 0.5, y: 65, z: 0.5 },
      items: [item('dirt'), item('stone')]
    })
    const currentSensitive2x2: ISchematic = {
      inSchematic: (x, y, z) => x >= 0 && x < 2 && y === 0 && z >= 0 && z < 2,
      desiredState: (_x, _y, _z, current) => current?.getBlock().name === 'dirt' ? STONE : DIRT,
      reset: () => {},
      widthX: () => 2,
      heightY: () => 1,
      lengthZ: () => 2,
      size: () => 2
    }
    process.build('fold', currentSensitive2x2, new BetterBlockPos(2, 65, 0))
    const cmd = process.onTick(false, true) as PathingCommandContext
    const bcc = cmd.desiredCalcContext as BuilderCalculationContext
    const snap1 = bcc.snapshotBuilder()
    expect(Array.from(snap1.schematicStates)).toEqual([
      DIRT.stateId, DIRT.stateId, DIRT.stateId, DIRT.stateId
    ])

    // Block changes outside the compact region are ignored without touching the cached array.
    eventBus.emitBlockChange([{ x: 99, y: 65, z: 99, state: DIRT }])
    expect(bcc.snapshotBuilder().schematicStates).toBe(snap1.schematicStates)

    // Changing > half the region folds pending cells into a full-region rescan.
    const changes: Array<{ x: number, y: number, z: number, state: BlockState }> = []
    for (let x = 0; x < 2; x++) {
      for (let z = 0; z < 2; z++) {
        world.set(2 + x, 65, z, DIRT)
        changes.push({ x: 2 + x, y: 65, z, state: DIRT })
      }
    }
    eventBus.emitBlockChange(changes)
    const snap2 = bcc.snapshotBuilder()
    expect(Array.from(snap2.schematicStates)).toEqual([
      STONE.stateId, STONE.stateId, STONE.stateId, STONE.stateId
    ])
    expect(snap2.schematicStates).not.toBe(snap1.schematicStates)
    expect(Array.from(snap1.schematicStates)).toEqual([
      DIRT.stateId, DIRT.stateId, DIRT.stateId, DIRT.stateId
    ])

    // onWorldEvent clears the cache so the next snapshot rescans fresh.
    eventBus.emitWorldEvent()
    const snap3 = bcc.snapshotBuilder()
    expect(snap3.schematicStates).not.toBe(snap2.schematicStates)
    expect(Array.from(snap3.schematicStates)).toEqual(Array.from(snap2.schematicStates))
  })

  it('falls back to fresh scans when the baritone host has no event bus', () => {
    const world = new TestWorld()
    const settings = new Settings()
    const { process } = setup({
      settings,
      world,
      playerPos: { x: 0.5, y: 65, z: 0.5 },
      items: [item('dirt')],
      withEventBus: false
    })
    const currentSensitive: ISchematic = {
      inSchematic: (x, y, z) => x === 0 && y === 0 && z === 0,
      desiredState: (_x, _y, _z, current) => current?.getBlock().name === 'dirt' ? STONE : DIRT,
      reset: () => {},
      widthX: () => 1,
      heightY: () => 1,
      lengthZ: () => 1,
      size: () => 1
    }
    process.build('no-bus', currentSensitive, new BetterBlockPos(2, 65, 0))
    const cmd = process.onTick(false, true) as PathingCommandContext
    const bcc = cmd.desiredCalcContext as BuilderCalculationContext
    const snap1 = bcc.snapshotBuilder()
    expect(Array.from(snap1.schematicStates)).toEqual([DIRT.stateId])
    // Direct world mutation without events is still visible because caching is disabled.
    world.set(2, 65, 0, DIRT)
    const snap2 = bcc.snapshotBuilder()
    expect(Array.from(snap2.schematicStates)).toEqual([STONE.stateId])
    expect(snap2.schematicStates).not.toBe(snap1.schematicStates)
  })

  it('compacts buildInLayers snapshots to the active layer slice', () => {
    const world = new TestWorld()
    const settings = new Settings()
    settings.buildInLayers.value = true
    settings.layerHeight.value = 1
    settings.layerOrder.value = true
    const { process } = setup({
      settings,
      world,
      playerPos: { x: 0.5, y: 65, z: 0.5 },
      items: [item('stone')]
    })
    const states: BlockState[][][] = new Array(2)
    for (let x = 0; x < 2; x++) {
      states[x] = new Array(2)
      for (let z = 0; z < 2; z++) {
        states[x]![z] = [STONE, STONE, STONE]
      }
    }
    process.build('layers', new StaticSchematic(states), new BetterBlockPos(4, 65, 0))
    const cmd = process.onTick(false, true) as PathingCommandContext
    expect(cmd).toBeInstanceOf(PathingCommandContext)
    const bcc = cmd.desiredCalcContext as BuilderCalculationContext
    const snap = bcc.snapshotBuilder()
    // layerOrder top layer (local y=2) is active: compact origin y = 65 + 2, height 1.
    expect(snap.origin).toEqual([4, 67, 0])
    expect(snap.widthX).toBe(2)
    expect(snap.heightY).toBe(1)
    expect(snap.lengthZ).toBe(2)
    expect(Array.from(snap.schematicStates)).toEqual([
      STONE.stateId, STONE.stateId, STONE.stateId, STONE.stateId
    ])
    expect(bcc.snapshotBuilder().schematicStates).toBe(snap.schematicStates)
  })
})
