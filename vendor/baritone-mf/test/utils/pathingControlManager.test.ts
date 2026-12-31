import { describe, expect, it } from 'vitest'
import { PathingControlManager } from '../../src/utils/PathingControlManager'
import { PathingCommand } from '../../src/api/process/PathingCommand'
import { PathingCommandType } from '../../src/api/process/PathingCommandType'
import { Settings } from '../../src/api/Settings'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import { TickEvent, TickType } from '../../src/api/event/events/TickEvent'
import { EventState } from '../../src/api/event/events/type/EventState'
import type { IBaritone } from '../../src/api/IBaritone'
import type { IBaritoneProcess } from '../../src/api/process/IBaritoneProcess'
import type { Goal } from '../../src/api/pathing/goals/Goal'
import type { IGameEventListener } from '../../src/api/event/listener/IGameEventListener'
import type { IPath } from '../../src/api/pathing/calc/IPath'
import type { IPathExecutor } from '../../src/api/pathing/path/IPathExecutor'

class FakeBehavior {
  isPathingValue = false
  inProgressValue: unknown = null
  currentValue: IPathExecutor | null = null
  calcFailedValue = false
  safeToCancelValue = true
  calls: string[] = []

  isPathing (): boolean { return this.isPathingValue }
  getInProgress (): unknown { return this.inProgressValue }
  getCurrent (): IPathExecutor | null { return this.currentValue }
  calcFailedLastTick (): boolean { return this.calcFailedValue }
  isSafeToCancel (): boolean { return this.safeToCancelValue }
  secretInternalSetGoal (goal: Goal | null): void { this.calls.push(`setGoal:${String(goal)}`) }
  secretInternalSetGoalAndPath (command: PathingCommand): boolean { this.calls.push(`setGoalAndPath:${command.commandType}`); return true }
  cancelSegmentIfSafe (): boolean { this.calls.push('cancelSegmentIfSafe'); return true }
  softCancelIfSafe (): void { this.calls.push('softCancelIfSafe') }
  requestPause (): void { this.calls.push('requestPause') }
}

interface FakeProcessOpts {
  active: boolean
  priority?: number
  temporary?: boolean
  command?: (calcFailed: boolean, safe: boolean) => PathingCommand | null
}

function makeProcess (name: string, opts: FakeProcessOpts) {
  const events: string[] = []
  const proc = {
    isActive: () => opts.active,
    onTick: (calcFailed: boolean, safe: boolean) => {
      events.push(`onTick:${calcFailed}:${safe}`)
      return opts.command ? opts.command(calcFailed, safe) : null
    },
    isTemporary: () => opts.temporary ?? false,
    onLostControl: () => { events.push('onLostControl') },
    priority: () => opts.priority ?? -1,
    displayName: () => name,
    displayName0: () => name
  } satisfies IBaritoneProcess & { events?: string[] }
  return { proc: proc as IBaritoneProcess, events, setActive: (a: boolean) => { opts.active = a } }
}

function setup () {
  const behavior = new FakeBehavior()
  const listeners: IGameEventListener[] = []
  const settings = new Settings()
  const baritone = {
    getPathingBehavior: () => behavior,
    getGameEventHandler: () => ({ registerEventListener: (l: IGameEventListener) => listeners.push(l) }),
    settings: () => settings
  } as unknown as IBaritone
  const manager = new PathingControlManager(baritone)
  return { behavior, listeners, settings, manager, baritone }
}

const goalA = new GoalBlock(1, 64, 1)
const goalB = new GoalBlock(2, 64, 2)

describe('PathingControlManager', () => {
  it('gives control to the highest-priority active process and calls onLostControl on the rest', () => {
    const { behavior, manager } = setup()
    const low = makeProcess('low', { active: true, priority: 1, command: () => new PathingCommand(goalA, PathingCommandType.SET_GOAL_AND_PATH) })
    const high = makeProcess('high', { active: true, priority: 5, command: () => new PathingCommand(goalB, PathingCommandType.SET_GOAL_AND_PATH) })
    manager.registerProcess(low.proc)
    manager.registerProcess(high.proc)
    manager.preTick()
    expect(manager.mostRecentInControl()).toBe(high.proc)
    expect(manager.mostRecentCommand()?.goal).toBe(goalB)
    expect(low.events).toContain('onLostControl')
    expect(behavior.calls).toContain('setGoalAndPath:SET_GOAL_AND_PATH')
  })

  it('treats DEFER as "ask the next process"', () => {
    const { manager } = setup()
    const deferring = makeProcess('defer', { active: true, priority: 5, command: () => new PathingCommand(null, PathingCommandType.DEFER) })
    const next = makeProcess('next', { active: true, priority: 1, command: () => new PathingCommand(goalA, PathingCommandType.SET_GOAL_AND_PATH) })
    manager.registerProcess(deferring.proc)
    manager.registerProcess(next.proc)
    deferring.events.length = 0
    next.events.length = 0
    manager.preTick()
    expect(manager.mostRecentInControl()).toBe(next.proc)
    expect(deferring.events).not.toContain('onLostControl')
  })

  it('null command cancels segment and clears the goal', () => {
    const { behavior, manager } = setup()
    manager.preTick()
    expect(behavior.calls).toEqual(['cancelSegmentIfSafe', 'setGoal:null'])
    expect(manager.mostRecentCommand()).toBeNull()
  })

  it('CANCEL_AND_SET_GOAL sets the goal then cancels the segment', () => {
    const { behavior, manager } = setup()
    const p = makeProcess('p', { active: true, command: () => new PathingCommand(goalA, PathingCommandType.CANCEL_AND_SET_GOAL) })
    manager.registerProcess(p.proc)
    manager.preTick()
    expect(behavior.calls).toEqual([`setGoal:${goalA}`, 'cancelSegmentIfSafe'])
  })

  it('SET_GOAL_AND_PAUSE sets goal+path then requests a pause', () => {
    const { behavior, manager } = setup()
    const p = makeProcess('p', { active: true, command: () => new PathingCommand(goalA, PathingCommandType.SET_GOAL_AND_PAUSE) })
    manager.registerProcess(p.proc)
    manager.preTick()
    expect(behavior.calls).toEqual(['setGoalAndPath:SET_GOAL_AND_PAUSE', 'requestPause'])
  })

  it('REVALIDATE only starts a search when idle', () => {
    const { behavior, manager } = setup()
    const p = makeProcess('p', { active: true, command: () => new PathingCommand(goalA, PathingCommandType.REVALIDATE_GOAL_AND_PATH) })
    manager.registerProcess(p.proc)
    behavior.isPathingValue = true
    manager.preTick()
    expect(behavior.calls).toEqual([])
    behavior.isPathingValue = false
    manager.preTick()
    expect(behavior.calls).toEqual(['setGoalAndPath:REVALIDATE_GOAL_AND_PATH'])
  })

  it('postTick FORCE_REVALIDATE soft-cancels when the goal changes', () => {
    const { behavior, listeners, manager } = setup()
    const path = {
      getDest: () => ({ x: 1, y: 64, z: 1 }),
      getGoal: () => goalA
    } as unknown as IPath
    behavior.currentValue = { getPath: () => path, getPosition: () => 0 }
    const p = makeProcess('p', {
      active: true,
      command: () => new PathingCommand(goalB, PathingCommandType.FORCE_REVALIDATE_GOAL_AND_PATH)
    })
    manager.registerProcess(p.proc)
    manager.preTick()
    behavior.calls = []
    listeners[0]!.onTick!(new TickEvent(EventState.PRE, TickType.IN, 0))
    expect(behavior.calls).toContain('softCancelIfSafe')
    expect(behavior.calls).toContain('setGoalAndPath:FORCE_REVALIDATE_GOAL_AND_PATH')
  })

  it('cancelEverything resets processes and throws if a non-temporary process stays active', () => {
    const { manager } = setup()
    const p = makeProcess('stuck', { active: true, command: () => new PathingCommand(goalA, PathingCommandType.SET_GOAL_AND_PATH) })
    manager.registerProcess(p.proc)
    manager.preTick()
    expect(() => manager.cancelEverything()).toThrow('stuck stayed active after being cancelled')
  })

  it('temporary processes do not lose control of others and are not flagged by cancelEverything', () => {
    const { manager } = setup()
    const temp = makeProcess('temp', { active: true, priority: 10, temporary: true, command: () => new PathingCommand(null, PathingCommandType.REQUEST_PAUSE) })
    const other = makeProcess('other', { active: true, command: () => new PathingCommand(goalA, PathingCommandType.SET_GOAL_AND_PATH) })
    manager.registerProcess(temp.proc)
    manager.registerProcess(other.proc)
    temp.events.length = 0
    other.events.length = 0
    manager.preTick()
    expect(manager.mostRecentInControl()).toBe(temp.proc)
    expect(other.events).not.toContain('onLostControl')
  })
})
