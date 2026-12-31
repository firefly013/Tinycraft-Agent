import { describe, expect, it } from 'vitest'
import { BuilderCalculationContext } from '../../src/process/BuilderProcess'
import { StaticSchematic } from '../../src/api/schematic/StaticSchematic'
import { Vec3i, Settings } from '../../src/api/Settings'
import { BlockState } from '../../src/utils/BlockState'
import { COST_INF } from '../../src/api/pathing/movement/ActionCosts'
import { buildCalculationContextSnapshot } from '../../src/worker/contextSnapshot'
import { applySettingsSnapshot } from '../../src/worker/settingsSnapshot'
import { createCalculationContext } from '../../src/worker/pathWorker'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import {
  TestContext,
  TestPlayer,
  TestWorld,
  fakeWorldData,
  item,
  makeTestBaritone
} from '../pathing/movement/helpers'
import { makeSearchMessage, makeWorkerState } from '../worker/pathWorkerFixtures'

const STONE = BlockState.fromName('stone')
const DIRT = BlockState.fromName('dirt')
const LOG = BlockState.fromName('oak_log')
const AIR = BlockState.fromName('air')

function makeSchematic (): StaticSchematic {
  // StaticSchematic states are indexed [x][z][y]: 3x1x1 with STONE, DIRT, AIR.
  return new StaticSchematic([
    [[STONE]],
    [[DIRT]],
    [[AIR]]
  ])
}

describe('BuilderCalculationContext worker snapshot', () => {
  it('copies builder placement/break costs and jump/backtrack overrides into the worker context', () => {
    const settings = new Settings()
    settings.blockPlacementPenalty.value = 7
    settings.breakCorrectBlockPenaltyMultiplier.value = 13
    settings.placeIncorrectBlockPenaltyMultiplier.value = 3
    settings.jumpPenalty.value = 5
    settings.backtrackCostFavoringCoefficient.value = 0.25

    const world = new TestWorld()
    world.set(5, 64, 5, STONE)
    world.set(6, 64, 5, LOG)
    world.set(7, 64, 5, STONE)
    const player = new TestPlayer({ items: [item('cobblestone')] })
    const ctx = new TestContext({
      world,
      player,
      settings,
      worldData: fakeWorldData({ dimension: { name: 'overworld', logicalHeight: 128, minY: 0 } })
    })
    const baritone = makeTestBaritone(ctx)
    const schematic = makeSchematic()
    const origin = new Vec3i(5, 64, 5)
    const bcc = new BuilderCalculationContext(baritone, schematic, origin, [STONE], () => [STONE])

    // Main-thread reference values.
    expect(bcc.placeBlockCost).toBe(7)
    expect(bcc.jumpPenalty).toBe(15)
    expect(bcc.backtrackCostFavoringCoefficient).toBe(1)
    expect(bcc.costOfPlacingAt(5, 64, 5, STONE)).toBe(0)
    expect(bcc.costOfPlacingAt(6, 64, 5, LOG)).toBeCloseTo(7 * 1.5 * 3)
    expect(bcc.costOfPlacingAt(7, 64, 5, STONE)).toBe(7 * 3)
    expect(bcc.costOfPlacingAt(8, 64, 5, AIR)).toBe(7)
    expect(bcc.breakCostMultiplierAt(5, 64, 5, STONE)).toBe(13)
    expect(bcc.breakCostMultiplierAt(6, 64, 5, LOG)).toBe(1)
    expect(bcc.breakCostMultiplierAt(7, 64, 5, STONE)).toBe(1)

    const snapshot = buildCalculationContextSnapshot(
      baritone,
      { minX: -100, maxX: 100, minZ: -100, maxZ: 100 },
      bcc
    )
    expect(snapshot.jumpPenalty).toBe(15)
    expect(snapshot.backtrackCostFavoringCoefficient).toBe(1)
    expect(snapshot.builder).toBeDefined()
    const builder = snapshot.builder!
    expect(builder.origin).toEqual([5, 64, 5])
    expect(builder.widthX).toBe(3)
    expect(builder.heightY).toBe(1)
    expect(builder.lengthZ).toBe(1)
    expect(Array.from(builder.schematicStates)).toEqual([STONE.stateId, DIRT.stateId, AIR.stateId])
    expect(builder.placeableStateIds).toEqual([STONE.stateId])
    expect(builder.placeBlockCost).toBe(7)
    expect(builder.hasThrowaway).toBe(true)
    expect(builder.breakCorrectBlockPenaltyMultiplier).toBe(13)
    expect(builder.placeIncorrectBlockPenaltyMultiplier).toBe(3)

    // structuredClone mirrors the postMessage boundary to the path worker.
    const cloned = structuredClone(snapshot)
    expect(ArrayBuffer.isView(cloned.builder!.schematicStates)).toBe(true)

    const workerState = makeWorkerState([[0, 0]], (x, y, z) => {
      if (y !== 64) return null
      if (x === 5 && z === 5) return STONE.stateId
      if (x === 6 && z === 5) return LOG.stateId
      if (x === 7 && z === 5) return STONE.stateId
      return null
    })
    applySettingsSnapshot(workerState.settings, cloned.settings)
    const message = makeSearchMessage(1, [5, 64, 5], new GoalBlock(5, 64, 5), { context: cloned })
    const { context } = createCalculationContext(message, workerState)

    expect(context.placeBlockCost).toBe(7)
    expect(context.jumpPenalty).toBe(15)
    expect(context.backtrackCostFavoringCoefficient).toBe(1)
    expect(context.hasThrowaway).toBe(true)
    expect(context.costOfPlacingAt(5, 64, 5, STONE)).toBe(0)
    expect(context.costOfPlacingAt(6, 64, 5, LOG)).toBeCloseTo(7 * 1.5 * 3)
    expect(context.costOfPlacingAt(7, 64, 5, STONE)).toBe(7 * 3)
    expect(context.costOfPlacingAt(8, 64, 5, AIR)).toBe(7)
    expect(context.breakCostMultiplierAt(5, 64, 5, STONE)).toBe(13)
    expect(context.breakCostMultiplierAt(6, 64, 5, LOG)).toBe(1)
    expect(context.breakCostMultiplierAt(7, 64, 5, STONE)).toBe(1)

    // A custom allowBreak=false setting is honored by the worker builder context too.
    settings.allowBreak.value = false
    const noBreakBcc = new BuilderCalculationContext(baritone, schematic, origin, [STONE], () => [STONE])
    const noBreakSnapshot = buildCalculationContextSnapshot(
      baritone,
      { minX: -100, maxX: 100, minZ: -100, maxZ: 100 },
      noBreakBcc
    )
    const noBreakState = makeWorkerState([[0, 0]], (x, y, z) => {
      return y === 64 && x === 5 && z === 5 ? STONE.stateId : null
    })
    applySettingsSnapshot(noBreakState.settings, noBreakSnapshot.settings)
    const noBreakMessage = makeSearchMessage(2, [5, 64, 5], new GoalBlock(5, 64, 5), {
      context: noBreakSnapshot
    })
    const { context: noBreakContext } = createCalculationContext(noBreakMessage, noBreakState)
    expect(noBreakContext.breakCostMultiplierAt(5, 64, 5, STONE)).toBe(COST_INF)
  })

  it('omits builder fields for a plain CalculationContext snapshot', () => {
    const world = new TestWorld()
    const settings = new Settings()
    const ctx = new TestContext({
      world,
      settings,
      worldData: fakeWorldData({ dimension: { name: 'overworld', logicalHeight: 128, minY: 0 } })
    })
    const snapshot = buildCalculationContextSnapshot(
      makeTestBaritone(ctx),
      { minX: -100, maxX: 100, minZ: -100, maxZ: 100 }
    )
    expect('builder' in snapshot).toBe(false)
    expect('jumpPenalty' in snapshot).toBe(false)
    expect('backtrackCostFavoringCoefficient' in snapshot).toBe(false)
  })
})
