// Ported from Baritone (LGPL-3.0): src/main/java/baritone/utils/PathingControlManager.java

import { TickType, type TickEvent } from '../api/event/events/TickEvent'
import type { IBaritone } from '../api/IBaritone'
import type { Goal } from '../api/pathing/goals/Goal'
import type { IPathingControlManager } from '../api/pathing/calc/IPathingControlManager'
import type { IBaritoneProcess } from '../api/process/IBaritoneProcess'
import type { PathingCommand } from '../api/process/PathingCommand'
import { PathingCommandType } from '../api/process/PathingCommandType'
import { goalIsInGoal } from '../api/pathing/goals/goalSupport'
import type { WorldLike } from '../api/utils/WorldLike'
import type { IPathingBehavior } from '../api/behavior/IPathingBehavior'

/**
 * The concrete PathingBehavior methods PathingControlManager calls in upstream Java
 * (the Java manager holds the concrete PathingBehavior type).
 */
export interface PathingBehaviorControl extends IPathingBehavior {
  secretInternalSetGoal(goal: Goal | null): void
  secretInternalSetGoalAndPath(command: PathingCommand): boolean
  isSafeToCancel(): boolean
  cancelSegmentIfSafe(): boolean
  softCancelIfSafe(): void
  requestPause(): void
  calcFailedLastTick(): boolean
}

export class PathingControlManager implements IPathingControlManager {
  private readonly baritone: IBaritone
  private readonly behavior: PathingBehaviorControl
  private readonly processes = new Set<IBaritoneProcess>()
  private readonly active: IBaritoneProcess[] = []
  private inControlLastTick: IBaritoneProcess | null = null
  private inControlThisTick: IBaritoneProcess | null = null
  private command: PathingCommand | null = null

  constructor (baritone: IBaritone) {
    this.baritone = baritone
    this.behavior = baritone.getPathingBehavior() as unknown as PathingBehaviorControl
    // needs to be after all behavior ticks
    baritone.getGameEventHandler().registerEventListener({
      onTick: (event: TickEvent) => {
        if (event.getType() === TickType.IN) {
          this.postTick()
        }
      }
    })
  }

  registerProcess (process: IBaritoneProcess): void {
    process.onLostControl() // make sure it's reset
    this.processes.add(process)
  }

  cancelEverything (): void {
    this.inControlLastTick = null
    this.inControlThisTick = null
    this.command = null
    this.active.length = 0
    for (const proc of this.processes) {
      proc.onLostControl()
      if (proc.isActive() && !proc.isTemporary()) {
        throw new Error(`${proc.displayName()} stayed active after being cancelled`)
      }
    }
  }

  mostRecentInControl (): IBaritoneProcess | null {
    return this.inControlThisTick
  }

  mostRecentCommand (): PathingCommand | null {
    return this.command
  }

  preTick (): void {
    this.inControlLastTick = this.inControlThisTick
    this.inControlThisTick = null
    const p = this.behavior
    this.command = this.executeProcesses()
    if (this.command === null) {
      p.cancelSegmentIfSafe()
      p.secretInternalSetGoal(null)
      return
    }
    if (
      this.inControlThisTick !== this.inControlLastTick &&
      this.command.commandType !== PathingCommandType.REQUEST_PAUSE &&
      this.inControlLastTick !== null &&
      !this.inControlLastTick.isTemporary()
    ) {
      // if control has changed from a real process to another real process, and the new process wants to do something
      p.cancelSegmentIfSafe()
      // get rid of the in progress stuff from the last process
    }
    switch (this.command.commandType) {
      case PathingCommandType.SET_GOAL_AND_PAUSE:
        p.secretInternalSetGoalAndPath(this.command)
      // falls through
      case PathingCommandType.REQUEST_PAUSE:
        p.requestPause()
        break
      case PathingCommandType.CANCEL_AND_SET_GOAL:
        p.secretInternalSetGoal(this.command.goal)
        p.cancelSegmentIfSafe()
        break
      case PathingCommandType.FORCE_REVALIDATE_GOAL_AND_PATH:
      case PathingCommandType.REVALIDATE_GOAL_AND_PATH:
        if (!p.isPathing() && p.getInProgress() === null) {
          p.secretInternalSetGoalAndPath(this.command)
        }
        break
      case PathingCommandType.SET_GOAL_AND_PATH:
        if (this.command.goal !== null) {
          p.secretInternalSetGoalAndPath(this.command)
        }
        break
      default:
        throw new Error('Unexpected command type ' + this.command.commandType)
    }
  }

  private postTick (): void {
    // if we did this in pretick, it would suck
    // we use the time between ticks as calculation time
    // therefore, we only cancel and recalculate after the tick for the current path has executed
    // "it would suck" means it would actually execute a path every other tick
    const command = this.command
    if (command === null) {
      return
    }
    const p = this.behavior
    switch (command.commandType) {
      case PathingCommandType.FORCE_REVALIDATE_GOAL_AND_PATH:
        if (command.goal === null || this.forceRevalidate(command.goal) || this.revalidateGoal(command.goal)) {
          // pwnage
          p.softCancelIfSafe()
        }
        p.secretInternalSetGoalAndPath(command)
        break
      case PathingCommandType.REVALIDATE_GOAL_AND_PATH:
        if (this.baritone.settings().cancelOnGoalInvalidation.value && (command.goal === null || this.revalidateGoal(command.goal))) {
          p.softCancelIfSafe()
        }
        p.secretInternalSetGoalAndPath(command)
        break
      default:
    }
  }

  private goalWorld (): WorldLike | null {
    const host = this.baritone as Partial<IBaritone>
    if (typeof host.getPlayerContext !== 'function') {
      return null
    }
    return host.getPlayerContext().world()
  }

  forceRevalidate (newGoal: Goal): boolean {
    const current = this.behavior.getCurrent()
    if (current !== null) {
      const dest = current.getPath().getDest()
      if (goalIsInGoal(newGoal, dest.x, dest.y, dest.z, this.goalWorld())) {
        return false
      }
      return !this.goalsEqual(newGoal, current.getPath().getGoal())
    }
    return false
  }

  revalidateGoal (newGoal: Goal): boolean {
    const current = this.behavior.getCurrent()
    if (current !== null) {
      const intended = current.getPath().getGoal()
      const end = current.getPath().getDest()
      const world = this.goalWorld()
      if (goalIsInGoal(intended, end.x, end.y, end.z, world) &&
        !goalIsInGoal(newGoal, end.x, end.y, end.z, world)) {
        // this path used to end in the goal
        // but the goal has changed, so there's no reason to continue...
        return true
      }
    }
    return false
  }

  private goalsEqual (a: Goal, b: Goal): boolean {
    if (a === b) return true
    const equals = (a as { equals?: (o: unknown) => boolean }).equals
    if (typeof equals === 'function') {
      return equals.call(a, b)
    }
    return false
  }

  executeProcesses (): PathingCommand | null {
    for (const process of this.processes) {
      if (process.isActive()) {
        if (!this.active.includes(process)) {
          // put a newly active process at the very front of the queue
          this.active.unshift(process)
        }
      } else {
        const idx = this.active.indexOf(process)
        if (idx !== -1) this.active.splice(idx, 1)
      }
    }
    // ties are broken by which was added to the beginning of the list first
    this.active.sort((a, b) => b.priority() - a.priority())

    const snapshot = [...this.active]
    for (let i = 0; i < snapshot.length; i++) {
      const proc = snapshot[i]!
      const exec = proc.onTick(
        proc === this.inControlLastTick && this.behavior.calcFailedLastTick(),
        this.behavior.isSafeToCancel()
      )
      if (exec === null) {
        if (proc.isActive()) {
          throw new Error(proc.displayName() + ' actively returned null PathingCommand')
        }
        // no need to call onLostControl; they are reporting inactive.
      } else if (exec.commandType !== PathingCommandType.DEFER) {
        this.inControlThisTick = proc
        if (!proc.isTemporary()) {
          for (let j = i + 1; j < snapshot.length; j++) {
            snapshot[j]!.onLostControl()
          }
        }
        return exec
      }
    }
    return null
  }
}
