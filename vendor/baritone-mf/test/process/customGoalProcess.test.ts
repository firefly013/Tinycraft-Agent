import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import { CustomGoalProcess } from '../../src/process/CustomGoalProcess'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import { PathingCommandType } from '../../src/api/process/PathingCommandType'
import { Settings } from '../../src/api/Settings'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { BlockState } from '../../src/utils/BlockState'
import { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import { IPathingBehavior } from '../../src/api/behavior/IPathingBehavior'
import { MissHitResult, type HitResult } from '../../src/api/utils/HitResult'
import type { LoadedChunkSource } from '../../src/utils/WorldView'
import type { WorldLike } from '../../src/api/utils/WorldLike'
import type { IBaritone } from '../../src/api/IBaritone'
import type { IPlayerController } from '../../src/api/utils/IPlayerController'
import type { IWorldData } from '../../src/api/cache/IWorldData'
import type { PlayerLike } from '../../src/api/utils/PlayerLike'
import type { Goal } from '../../src/api/pathing/goals/Goal'

const AIR = BlockState.fromName('air')

class FakeWorld implements WorldLike, LoadedChunkSource {
  readonly minY = -64
  readonly height = 384
  getState (): BlockState {
    return AIR
  }

  hasChunk (): boolean {
    return true
  }

  getBlockState (): BlockState {
    return AIR
  }

  getMinY (): number {
    return this.minY
  }

  getMaxY (): number {
    return this.minY + this.height - 1
  }

  getHeight (): number {
    return this.height
  }

  isLoaded (): boolean {
    return true
  }

  clip (): HitResult {
    return new MissHitResult()
  }
}

function makeContext (feet: BetterBlockPos): IPlayerContext {
  const world = new FakeWorld()
  const player = {
    position: () => new Vec3(feet.x + 0.5, feet.y, feet.z + 0.5),
    getEyeHeight: () => 1.62,
    getYRot: () => 0,
    getXRot: () => 0
  } as unknown as PlayerLike
  const controller = {} as unknown as IPlayerController
  const worldData = {} as unknown as IWorldData
  class TestContext extends IPlayerContext {
    player (): PlayerLike { return player }
    playerController (): IPlayerController { return controller }
    world (): WorldLike { return world }
    worldData (): IWorldData { return worldData }
    objectMouseOver (): HitResult | null { return null }
    viewerPos (): BetterBlockPos { return feet }
    entities (): Iterable<never> { return [] }
  }
  return new TestContext()
}

class FakePathingBehavior extends IPathingBehavior {
  start: BetterBlockPos
  constructor (start: BetterBlockPos) {
    super()
    this.start = start
  }

  estimatedTicksToGoal (): number | null { return null }
  getGoal (): Goal | null { return null }
  isPathing (): boolean { return false }
  cancelEverything (): boolean { return true }
  forceCancel (): void {}
  getInProgress (): null { return null }
  getCurrent (): null { return null }
  getNext (): null { return null }
  pathStart (): BetterBlockPos { return this.start }
}

function makeBaritone (ctx: IPlayerContext, behavior: FakePathingBehavior) {
  const settings = new Settings()
  const logs: { type: string; message: string }[] = []
  const baritone = {
    settings: () => settings,
    getPlayerContext: () => ctx,
    getPathingBehavior: () => behavior,
    logDirect: (m: string) => logs.push({ type: 'direct', message: m }),
    logNotification: (m: string) => logs.push({ type: 'notification', message: m }),
    logDebug: (m: string) => logs.push({ type: 'debug', message: m })
  }
  return { baritone: baritone as unknown as IBaritone, settings, logs }
}

describe('CustomGoalProcess', () => {
  const goal = new GoalBlock(10, 64, 10)

  it('starts inactive with the upstream display name', () => {
    const ctx = makeContext(new BetterBlockPos(0, 64, 0))
    const behavior = new FakePathingBehavior(new BetterBlockPos(0, 64, 0))
    const { baritone } = makeBaritone(ctx, behavior)
    const process = new CustomGoalProcess(baritone)
    expect(process.isActive()).toBe(false)
    expect(process.displayName()).toBe('INACTIVE')
    expect(process.displayName0()).toBe('Custom Goal null')
    expect(process.isTemporary()).toBe(false)
    expect(process.priority()).toBe(-1)
  })

  it('setGoal emits CANCEL_AND_SET_GOAL first', () => {
    const ctx = makeContext(new BetterBlockPos(0, 64, 0))
    const behavior = new FakePathingBehavior(new BetterBlockPos(0, 64, 0))
    const { baritone } = makeBaritone(ctx, behavior)
    const process = new CustomGoalProcess(baritone)
    process.setGoal(goal)
    expect(process.isActive()).toBe(true)
    expect(process.getGoal()).toBe(goal)
    expect(process.displayName()).toBe(`Custom Goal ${goal}`)
    const cmd = process.onTick(false, true)!
    expect(cmd.commandType).toBe(PathingCommandType.CANCEL_AND_SET_GOAL)
    expect(cmd.goal).toBe(goal)
  })

  it('setGoalAndPath requests FORCE_REVALIDATE once then SET_GOAL_AND_PATH', () => {
    const ctx = makeContext(new BetterBlockPos(0, 64, 0))
    const behavior = new FakePathingBehavior(new BetterBlockPos(0, 64, 0))
    const { baritone } = makeBaritone(ctx, behavior)
    const process = new CustomGoalProcess(baritone)
    process.setGoalAndPath(goal)
    const first = process.onTick(false, true)!
    expect(first.commandType).toBe(PathingCommandType.FORCE_REVALIDATE_GOAL_AND_PATH)
    const second = process.onTick(false, true)!
    expect(second.commandType).toBe(PathingCommandType.SET_GOAL_AND_PATH)
    expect(second.goal).toBe(goal)
  })

  it('arrival loses control, logs notification, keeps mostRecentGoal', () => {
    const ctx = makeContext(new BetterBlockPos(10, 64, 10))
    const behavior = new FakePathingBehavior(new BetterBlockPos(10, 64, 10))
    const { baritone, logs } = makeBaritone(ctx, behavior)
    const process = new CustomGoalProcess(baritone)
    process.setGoalAndPath(goal)
    process.onTick(false, true) // FORCE_REVALIDATE -> EXECUTING
    const cmd = process.onTick(false, true)!
    expect(cmd.commandType).toBe(PathingCommandType.CANCEL_AND_SET_GOAL)
    expect(process.isActive()).toBe(false)
    expect(process.getGoal()).toBeNull()
    expect(process.mostRecentGoal()).toBe(goal)
    expect(logs.some(l => l.type === 'notification' && l.message === 'Pathing complete')).toBe(true)
  })

  it('calcFailed cancels and loses control', () => {
    const ctx = makeContext(new BetterBlockPos(0, 64, 0))
    const behavior = new FakePathingBehavior(new BetterBlockPos(0, 64, 0))
    const { baritone } = makeBaritone(ctx, behavior)
    const process = new CustomGoalProcess(baritone)
    process.setGoalAndPath(goal)
    process.onTick(false, true) // FORCE_REVALIDATE -> EXECUTING
    const cmd = process.onTick(true, true)!
    expect(cmd.commandType).toBe(PathingCommandType.CANCEL_AND_SET_GOAL)
    expect(process.isActive()).toBe(false)
  })

  it('setGoal while executing re-requests the path', () => {
    const ctx = makeContext(new BetterBlockPos(0, 64, 0))
    const behavior = new FakePathingBehavior(new BetterBlockPos(0, 64, 0))
    const { baritone } = makeBaritone(ctx, behavior)
    const process = new CustomGoalProcess(baritone)
    process.setGoalAndPath(goal)
    process.onTick(false, true) // -> EXECUTING
    const other = new GoalBlock(20, 64, 20)
    process.setGoal(other)
    expect(process.onTick(false, true)!.commandType).toBe(PathingCommandType.FORCE_REVALIDATE_GOAL_AND_PATH)
    expect(process.getGoal()).toBe(other)
    expect(process.mostRecentGoal()).toBe(other)
  })

  it('forwards goal changes to an active elytra process', () => {
    const ctx = makeContext(new BetterBlockPos(0, 64, 0))
    const behavior = new FakePathingBehavior(new BetterBlockPos(0, 64, 0))
    const { baritone } = makeBaritone(ctx, behavior)
    const calls: (Goal | null)[] = []
    ;(baritone as unknown as { getElytraProcess?: () => { isActive(): boolean; pathTo(g: Goal | null): void } }).getElytraProcess = () => ({
      isActive: () => true,
      pathTo: (g: Goal | null) => calls.push(g)
    })
    const process = new CustomGoalProcess(baritone)
    process.setGoal(goal)
    expect(calls).toEqual([goal])
  })
})
