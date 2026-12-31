import { describe, expect, it } from 'vitest'
import { Settings } from '../../../src/api/Settings'
import { BetterBlockPos } from '../../../src/api/utils/BetterBlockPos'
import { Input } from '../../../src/api/utils/input/Input'
import { Rotation } from '../../../src/api/utils/Rotation'
import { MovementStatus } from '../../../src/api/pathing/movement/MovementStatus'
import { WALK_ONE_BLOCK_COST, SPRINT_MULTIPLIER } from '../../../src/api/pathing/movement/ActionCosts'
import { Moves } from '../../../src/pathing/movement/Moves'
import { MovementState } from '../../../src/pathing/movement/MovementState'
import { CalculationContext } from '../../../src/pathing/movement/CalculationContext'
import { MutableMoveResult } from '../../../src/utils/pathing/MutableMoveResult'
import { MovementTraverse } from '../../../src/pathing/movement/movements/MovementTraverse'
import { MovementDescend } from '../../../src/pathing/movement/movements/MovementDescend'
import { MovementFall } from '../../../src/pathing/movement/movements/MovementFall'
import { MovementDiagonal } from '../../../src/pathing/movement/movements/MovementDiagonal'
import { MovementParkour } from '../../../src/pathing/movement/movements/MovementParkour'
import { TestContext, TestPlayer, TestWorld, fakeWorldData, makeTestBaritone } from './helpers'

function makeEnv () {
  const world = new TestWorld()
  const player = new TestPlayer()
  const settings = new Settings()
  const ctx = new TestContext({ world, player, settings, worldData: fakeWorldData() })
  const baritone = makeTestBaritone(ctx)
  const context = new CalculationContext(baritone)
  return { world, player, settings, ctx, baritone, context }
}

describe('Moves enum', () => {
  it('values() returns 22 entries in upstream order', () => {
    const names = Moves.values().map(m => m.name)
    expect(names).toEqual([
      'DOWNWARD', 'PILLAR',
      'TRAVERSE_NORTH', 'TRAVERSE_SOUTH', 'TRAVERSE_EAST', 'TRAVERSE_WEST',
      'ASCEND_NORTH', 'ASCEND_SOUTH', 'ASCEND_EAST', 'ASCEND_WEST',
      'DESCEND_EAST', 'DESCEND_WEST', 'DESCEND_NORTH', 'DESCEND_SOUTH',
      'DIAGONAL_NORTHEAST', 'DIAGONAL_NORTHWEST', 'DIAGONAL_SOUTHEAST', 'DIAGONAL_SOUTHWEST',
      'PARKOUR_NORTH', 'PARKOUR_SOUTH', 'PARKOUR_EAST', 'PARKOUR_WEST'
    ])
    expect(Moves.valueOf('TRAVERSE_NORTH')).toBe(Moves.TRAVERSE_NORTH)
    expect(Moves.byName('PARKOUR_WEST')).toBe(Moves.PARKOUR_WEST)
    expect(() => Moves.valueOf('NOPE')).toThrow()
  })

  it('exposes upstream offsets and dynamic flags', () => {
    const check = (m: Moves, x: number, y: number, z: number, dx: boolean, dy: boolean) => {
      expect([m.xOffset, m.yOffset, m.zOffset]).toEqual([x, y, z])
      expect(m.dynamicXZ).toBe(dx)
      expect(m.dynamicY).toBe(dy)
    }
    check(Moves.DOWNWARD, 0, -1, 0, false, false)
    check(Moves.PILLAR, 0, 1, 0, false, false)
    check(Moves.TRAVERSE_NORTH, 0, 0, -1, false, false)
    check(Moves.TRAVERSE_SOUTH, 0, 0, 1, false, false)
    check(Moves.TRAVERSE_EAST, 1, 0, 0, false, false)
    check(Moves.TRAVERSE_WEST, -1, 0, 0, false, false)
    check(Moves.ASCEND_NORTH, 0, 1, -1, false, false)
    check(Moves.DESCEND_EAST, 1, -1, 0, false, true)
    check(Moves.DIAGONAL_NORTHEAST, 1, 0, -1, false, true)
    check(Moves.PARKOUR_NORTH, 0, 0, -4, true, true)
  })

  it('apply0 builds the right Movement instances', () => {
    const { world, context } = makeEnv()
    world.fill(0, -1, 0, 3, -1, 3, 'stone')
    const src = new BetterBlockPos(0, 0, 0)
    expect(Moves.TRAVERSE_EAST.apply0(context, src)).toBeInstanceOf(MovementTraverse)
    expect(Moves.DOWNWARD.apply0(context, src).getDest().equals(new BetterBlockPos(0, -1, 0))).toBe(true)
    expect(Moves.ASCEND_EAST.apply0(context, src).getDest().equals(new BetterBlockPos(1, 1, 0))).toBe(true)
    const eDesc = makeEnv()
    eDesc.world.set(0, -1, 0, 'stone')
    eDesc.world.set(1, -2, 0, 'stone')
    expect(Moves.DESCEND_EAST.apply0(eDesc.context, src)).toBeInstanceOf(MovementDescend)
    expect(Moves.DIAGONAL_NORTHEAST.apply0(context, src)).toBeInstanceOf(MovementDiagonal)
    expect(Moves.DIAGONAL_NORTHEAST.apply0(context, src).getDest().equals(new BetterBlockPos(1, 0, -1))).toBe(true)

    // fall: floor 3 lower at x=1
    const w2 = new TestWorld()
    w2.set(0, 2, 0, 'stone')
    w2.set(1, -1, 0, 'stone')
    const e2 = makeEnv()
    e2.world.set(0, 2, 0, 'stone')
    e2.world.set(1, -1, 0, 'stone')
    const fall = Moves.DESCEND_EAST.apply0(e2.context, new BetterBlockPos(0, 3, 0))
    expect(fall).toBeInstanceOf(MovementFall)
    expect(fall.getDest().equals(new BetterBlockPos(1, 0, 0))).toBe(true)

    // parkour
    const eParkour = makeEnv()
    eParkour.settings.allowParkour.value = true
    const eParkourCtx = new CalculationContext(makeTestBaritone(new TestContext({
      world: eParkour.world,
      player: eParkour.player,
      settings: eParkour.settings,
      worldData: fakeWorldData()
    })))
    eParkour.world.set(0, -1, 0, 'stone')
    eParkour.world.set(3, -1, 0, 'stone')
    const parkour = Moves.PARKOUR_EAST.apply0(eParkourCtx, new BetterBlockPos(0, 0, 0))
    expect(parkour).toBeInstanceOf(MovementParkour)
    expect(parkour.getDest().equals(new BetterBlockPos(3, 0, 0))).toBe(true)
  })

  it('apply fills the result and cost works for offset moves; dynamic moves require apply', () => {
    const { world, context } = makeEnv()
    world.fill(0, -1, 0, 1, -1, 0, 'stone')
    const res = new MutableMoveResult()
    Moves.TRAVERSE_EAST.apply(context, 0, 0, 0, res)
    expect([res.x, res.y, res.z]).toEqual([1, 0, 0])
    expect(res.cost).toBeCloseTo(WALK_ONE_BLOCK_COST * SPRINT_MULTIPLIER, 10)
    expect(Moves.TRAVERSE_EAST.cost(context, 0, 0, 0)).toBeCloseTo(res.cost, 10)
    expect(() => Moves.DESCEND_EAST.cost(context, 0, 0, 0)).toThrow()
    expect(() => Moves.TRAVERSE_EAST.apply(context, 0, 0, 0, res)).not.toThrow()
  })
})

describe('MovementState', () => {
  it('holds status, target rotation/force flag and inputs', () => {
    const state = new MovementState().setStatus(MovementStatus.RUNNING)
    expect(state.getStatus()).toBe(MovementStatus.RUNNING)
    expect(state.getTarget().getRotation()).toBeNull()
    expect(state.getTarget().hasToForceRotations()).toBe(false)
    const rot = new Rotation(90, 10)
    state.setTarget(new MovementState.MovementTarget(rot, true))
    expect(state.getTarget().getRotation()).toBe(rot)
    expect(state.getTarget().rotation).toBe(rot)
    expect(state.getTarget().hasToForceRotations()).toBe(true)
    state.setInput(Input.MOVE_FORWARD, true).setInput(Input.JUMP, false)
    expect(state.getInputStates().get(Input.MOVE_FORWARD)).toBe(true)
    expect(state.getInputStates().get(Input.JUMP)).toBe(false)
    state.getInputStates().clear()
    expect(state.getInputStates().size).toBe(0)
    expect(MovementStatus.SUCCESS.isComplete()).toBe(true)
    expect(MovementStatus.RUNNING.isComplete()).toBe(false)
  })
})
