import { describe, expect, it } from 'vitest'
import { Settings } from '../../../src/api/Settings'
import { BetterBlockPos } from '../../../src/api/utils/BetterBlockPos'
import { MovementStatus } from '../../../src/api/pathing/movement/MovementStatus'
import { COST_INF } from '../../../src/api/pathing/movement/ActionCosts'
import { Input } from '../../../src/api/utils/input/Input'
import { IPath } from '../../../src/api/pathing/calc/IPath'
import type { Goal } from '../../../src/api/pathing/goals/Goal'
import { GoalBlock } from '../../../src/api/pathing/goals/GoalBlock'
import type { IBaritone } from '../../../src/api/IBaritone'
import type { IInputOverrideHandler } from '../../../src/api/utils/IInputOverrideHandler'
import type { IMovement } from '../../../src/api/pathing/movement/IMovement'
import { Movement, validPositionSet } from '../../../src/pathing/movement/Movement'
import { CalculationContext } from '../../../src/pathing/movement/CalculationContext'
import { PathExecutor, type PathingBehaviorLike } from '../../../src/pathing/path/PathExecutor'
import { SplicedPath } from '../../../src/pathing/path/SplicedPath'
import { CutoffPath } from '../../../src/pathing/path/CutoffPath'
import { TestContext, TestPlayer, TestWorld, fakeWorldData, makeTestBaritone } from '../movement/helpers'

class RecordingInputHandler {
  down = new Set<Input>()
  cleared = 0
  stoppedBreaking = 0

  isInputForcedDown (input: Input): boolean {
    return this.down.has(input)
  }

  setInputForceState (input: Input, forced: boolean): void {
    if (forced) this.down.add(input)
    else this.down.delete(input)
  }

  clearAllKeys (): void {
    this.down.clear()
    this.cleared++
  }

  getBlockBreakHelper (): { stopBreakingBlock (): void } {
    return {
      stopBreakingBlock: () => { this.stoppedBreaking++ }
    }
  }
}

interface FakeMovementOptions {
  cost?: number
  statuses?: MovementStatus[]
  calculatedWhileLoaded?: boolean
  movePlayerOnSuccess?: boolean
}

class FakeMovement extends Movement {
  costValue: number
  calculatedWhileLoadedValue: boolean
  private readonly statuses: MovementStatus[]
  private readonly movePlayerOnSuccess: boolean
  resetCount = 0

  constructor (
    baritone: IBaritone,
    src: BetterBlockPos,
    dest: BetterBlockPos,
    opts: FakeMovementOptions = {}
  ) {
    super(baritone, src, dest, [])
    this.costValue = opts.cost ?? 1
    this.calculatedWhileLoadedValue = opts.calculatedWhileLoaded ?? true
    this.statuses = [...(opts.statuses ?? [MovementStatus.SUCCESS])]
    this.movePlayerOnSuccess = opts.movePlayerOnSuccess ?? false
    this.override(this.costValue)
  }

  override reset (): void {
    super.reset()
    this.resetCount++
  }

  calculateCost (_context: CalculationContext): number {
    return this.costValue
  }

  protected calculateValidPositions (): Set<BetterBlockPos> {
    return validPositionSet(this.src, this.dest)
  }

  calculatedWhileLoaded (): boolean {
    return this.calculatedWhileLoadedValue
  }

  update (): MovementStatus {
    const status = this.statuses.length > 1 ? this.statuses.shift()! : this.statuses[0]!
    if (status === MovementStatus.SUCCESS && this.movePlayerOnSuccess) {
      this.ctx.player().position().set(this.dest.x + 0.5, this.dest.y, this.dest.z + 0.5)
    }
    return status
  }
}

class FakePath extends IPath {
  private readonly positionsList: BetterBlockPos[]
  private readonly movementsList: IMovement[]
  private readonly goal: Goal

  constructor (movements: IMovement[]) {
    super()
    this.movementsList = movements
    this.positionsList = [movements[0]!.getSrc(), ...movements.map(m => m.getDest())]
    this.goal = new GoalBlock(0, 0, 0)
  }

  movements (): IMovement[] {
    return this.movementsList
  }

  positions (): BetterBlockPos[] {
    return this.positionsList
  }

  getGoal (): Goal {
    return this.goal
  }

  getNumNodesConsidered (): number {
    return 1
  }
}

function makeEnv (opts: { settings?: Settings; world?: TestWorld; player?: TestPlayer } = {}) {
  const world = opts.world ?? new TestWorld()
  const player = opts.player ?? new TestPlayer({ pos: { x: 0.5, y: 0, z: 0.5 } })
  const settings = opts.settings ?? new Settings()
  const ctx = new TestContext({ world, player, settings, worldData: fakeWorldData() })
  const inputs = new RecordingInputHandler()
  const baritone = makeTestBaritone(ctx, { inputHandler: inputs as unknown as IInputOverrideHandler })
  const context = new CalculationContext(baritone)
  const behavior: PathingBehaviorLike = {
    baritone,
    ctx,
    getInProgress: () => null,
    secretInternalGetCalculationContext: () => context
  }
  return { world, player, settings, ctx, baritone, context, behavior, inputs }
}

type Env = ReturnType<typeof makeEnv>

function pos (x: number, y: number, z: number): BetterBlockPos {
  return new BetterBlockPos(x, y, z)
}

function straightPath (env: Env, fromX: number, count: number, opts: FakeMovementOptions = {}): { path: FakePath; movements: FakeMovement[] } {
  const movements: FakeMovement[] = []
  for (let i = 0; i < count; i++) {
    movements.push(new FakeMovement(
      env.baritone,
      pos(fromX + i, 0, 0),
      pos(fromX + i + 1, 0, 0),
      opts
    ))
  }
  return { path: new FakePath(movements), movements }
}

describe('PathExecutor', () => {
  it('advances through movements and finishes the path', () => {
    const env = makeEnv()
    const m0 = new FakeMovement(env.baritone, pos(0, 0, 0), pos(1, 0, 0), {
      statuses: [MovementStatus.RUNNING, MovementStatus.SUCCESS],
      movePlayerOnSuccess: true
    })
    const m1 = new FakeMovement(env.baritone, pos(1, 0, 0), pos(2, 0, 0), {
      statuses: [MovementStatus.RUNNING, MovementStatus.SUCCESS],
      movePlayerOnSuccess: true
    })
    const executor = new PathExecutor(env.behavior, new FakePath([m0, m1]))

    expect(executor.getPosition()).toBe(0)
    expect(executor.finished()).toBe(false)

    expect(executor.onTick()).toBe(true)
    expect(executor.getPosition()).toBe(0)
    expect(executor.finished()).toBe(false)

    expect(executor.onTick()).toBe(true)
    expect(executor.getPosition()).toBe(1)
    expect(executor.finished()).toBe(false)

    expect(executor.onTick()).toBe(true)
    expect(executor.getPosition()).toBe(3)
    expect(executor.finished()).toBe(true)
    expect(executor.failed()).toBe(false)
    expect(executor.onTick()).toBe(true)
  })

  it('fails and clears keys when a movement returns FAILED or UNREACHABLE', () => {
    for (const status of [MovementStatus.FAILED, MovementStatus.UNREACHABLE]) {
      const env = makeEnv()
      const { path } = straightPath(env, 0, 1, { statuses: [status] })
      const executor = new PathExecutor(env.behavior, path)

      expect(executor.onTick()).toBe(true)
      expect(executor.failed()).toBe(true)
      expect(executor.finished()).toBe(true)
      expect(executor.getPosition()).toBe(path.length() + 3)
      expect(env.inputs.stoppedBreaking).toBe(1)
      expect(env.inputs.cleared).toBeGreaterThan(0)
    }
  })

  it('cancels when the current movement becomes impossible', () => {
    const env = makeEnv()
    const { path } = straightPath(env, 0, 1, { cost: COST_INF })
    const executor = new PathExecutor(env.behavior, path)

    expect(executor.onTick()).toBe(true)
    expect(executor.failed()).toBe(true)
    expect(env.inputs.stoppedBreaking).toBe(1)
  })

  it('cancels when a movement cost increases past maxCostIncrease', () => {
    const env = makeEnv()
    const movement = new FakeMovement(env.baritone, pos(0, 0, 0), pos(1, 0, 0), {
      cost: 100,
      statuses: [MovementStatus.RUNNING],
      calculatedWhileLoaded: false
    })
    // Pretend the path was calculated with the original cost of 1.
    movement.override(1)
    const executor = new PathExecutor(env.behavior, new FakePath([movement]))

    expect(executor.onTick()).toBe(true)
    expect(executor.failed()).toBe(true)
  })

  it('splices onto the next executor with SplicedPath', () => {
    const env = makeEnv()
    const m0 = new FakeMovement(env.baritone, pos(0, 0, 0), pos(1, 0, 0), {
      statuses: [MovementStatus.RUNNING, MovementStatus.SUCCESS],
      movePlayerOnSuccess: true
    })
    const m1 = new FakeMovement(env.baritone, pos(1, 0, 0), pos(2, 0, 0), {
      statuses: [MovementStatus.RUNNING],
      movePlayerOnSuccess: true
    })
    const first = new PathExecutor(env.behavior, new FakePath([m0, m1]))
    expect(first.onTick()).toBe(true)
    expect(first.onTick()).toBe(true)
    expect(first.getPosition()).toBe(1)

    const b0 = new FakeMovement(env.baritone, pos(2, 0, 0), pos(3, 0, 0), {
      statuses: [MovementStatus.RUNNING]
    })
    const b1 = new FakeMovement(env.baritone, pos(3, 0, 0), pos(4, 0, 0), {
      statuses: [MovementStatus.RUNNING]
    })
    const next = new PathExecutor(env.behavior, new FakePath([b0, b1]))

    const spliced = first.trySplice(next)
    expect(spliced).not.toBe(first)
    expect(spliced.getPath()).toBeInstanceOf(SplicedPath)
    expect(spliced.getPath().positions().map(p => p.x)).toEqual([0, 1, 2, 3, 4])
    expect(spliced.getPath().getDest().equals(first.getPath().getDest())).toBe(false)
    expect(spliced.getPath().getDest().equals(next.getPath().getDest())).toBe(true)
    expect(spliced.getPosition()).toBe(1)

    expect(spliced.trySplice(null)).toBe(spliced)
  })

  it('cuts off the start of a long path when maxPathHistoryLength is exceeded', () => {
    const settings = new Settings()
    settings.maxPathHistoryLength.value = 1
    settings.pathHistoryCutoffAmount.value = 1
    const env = makeEnv({ settings })
    const m0 = new FakeMovement(env.baritone, pos(0, 0, 0), pos(1, 0, 0), {
      statuses: [MovementStatus.SUCCESS], movePlayerOnSuccess: true
    })
    const m1 = new FakeMovement(env.baritone, pos(1, 0, 0), pos(2, 0, 0), {
      statuses: [MovementStatus.SUCCESS], movePlayerOnSuccess: true
    })
    const m2 = new FakeMovement(env.baritone, pos(2, 0, 0), pos(3, 0, 0), {
      statuses: [MovementStatus.RUNNING]
    })
    const m3 = new FakeMovement(env.baritone, pos(3, 0, 0), pos(4, 0, 0), {
      statuses: [MovementStatus.RUNNING]
    })
    const executor = new PathExecutor(env.behavior, new FakePath([m0, m1, m2, m3]))
    expect(executor.onTick()).toBe(true)
    expect(executor.getPosition()).toBe(2)

    const cut = executor.trySplice(null)
    expect(cut).not.toBe(executor)
    expect(cut.getPath()).toBeInstanceOf(CutoffPath)
    expect(cut.getPath().positions().map(p => p.x)).toEqual([1, 2, 3, 4])
    expect(cut.getPath().getDest().equals(executor.getPath().getDest())).toBe(true)
    expect(cut.getPosition()).toBe(1)
    expect(cut.failed()).toBe(false)
  })

  it('snaps to the current position when grounded and on the path', () => {
    const env = makeEnv({ player: new TestPlayer({ pos: { x: 1.5, y: 0, z: 0.5 } }) })
    const { path } = straightPath(env, 0, 2, { statuses: [MovementStatus.RUNNING] })
    const executor = new PathExecutor(env.behavior, path)

    expect(executor.snipsnapifpossible()).toBe(true)
    expect(executor.getPosition()).toBe(1)
    expect(env.inputs.cleared).toBeGreaterThan(0)

    const offPathEnv = makeEnv({ player: new TestPlayer({ pos: { x: 5.5, y: 0, z: 0.5 } }) })
    const offPath = new PathExecutor(offPathEnv.behavior, straightPath(offPathEnv, 0, 2).path)
    expect(offPath.snipsnapifpossible()).toBe(false)

    const fallingEnv = makeEnv({
      player: new TestPlayer({ pos: { x: 1.5, y: 0, z: 0.5 }, delta: { x: 0, y: -0.5, z: 0 } })
    })
    const falling = new PathExecutor(fallingEnv.behavior, straightPath(fallingEnv, 0, 2).path)
    expect(falling.snipsnapifpossible()).toBe(false)
  })
})
