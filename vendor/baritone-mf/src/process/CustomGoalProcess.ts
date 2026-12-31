// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/CustomGoalProcess.java

import { BaritoneProcessHelper } from '../utils/BaritoneProcessHelper'
import type { IBaritone } from '../api/IBaritone'
import type { Goal } from '../api/pathing/goals/Goal'
import type { ICustomGoalProcess } from '../api/process/ICustomGoalProcess'
import { PathingCommand } from '../api/process/PathingCommand'
import { PathingCommandType } from '../api/process/PathingCommandType'
import { goalIsInGoal } from '../api/pathing/goals/goalSupport'

/**
 * As set by ExampleBaritoneControl or something idk
 *
 * @author leijurv
 */
export class CustomGoalProcess extends BaritoneProcessHelper implements ICustomGoalProcess {
  private goal: Goal | null = null
  private mostRecent: Goal | null = null
  private state: CustomGoalProcessState = CustomGoalProcessState.NONE

  constructor (baritone: IBaritone) {
    super(baritone)
  }

  setGoal (goal: Goal | null): void {
    this.beginGoalSession()
    this.applyGoal(goal)
  }

  path (): void {
    this.beginGoalSession()
    this.state = CustomGoalProcessState.PATH_REQUESTED
  }

  setGoalAndPath (goal: Goal | null): void {
    this.beginGoalSession()
    this.applyGoal(goal)
    this.state = CustomGoalProcessState.PATH_REQUESTED
  }

  /**
   * Notify PathingBehavior that a new goal/path session starts now (synchronously, before any
   * later tick): advances the goal epoch and clears failure/timeout/error state left over from
   * the previous session. A later automatic retry of the same goal is a new search epoch too.
   */
  private beginGoalSession (): void {
    const behavior = this.baritone.getPathingBehavior?.() as
      | { beginGoalSession?: () => number }
      | undefined
    if (typeof behavior?.beginGoalSession === 'function') {
      behavior.beginGoalSession()
    }
  }

  private applyGoal (goal: Goal | null): void {
    this.goal = goal
    this.mostRecent = goal
    const elytra = this.baritone.getElytraProcess?.()
    if (elytra !== undefined && elytra.isActive()) {
      try {
        elytra.pathTo(goal)
      } catch (e) {
        this.logDirect('Failed to update elytra goal because: ' + (e instanceof Error ? e.message : String(e)))
      }
    }
    if (this.state === CustomGoalProcessState.NONE) {
      this.state = CustomGoalProcessState.GOAL_SET
    }
    if (this.state === CustomGoalProcessState.EXECUTING) {
      this.state = CustomGoalProcessState.PATH_REQUESTED
    }
  }

  getGoal (): Goal | null {
    return this.goal
  }

  mostRecentGoal (): Goal | null {
    return this.mostRecent
  }

  isActive (): boolean {
    return this.state !== CustomGoalProcessState.NONE
  }

  onTick (_calcFailed: boolean, _isSafeToCancel: boolean): PathingCommand {
    switch (this.state) {
      case CustomGoalProcessState.GOAL_SET:
        return new PathingCommand(this.goal, PathingCommandType.CANCEL_AND_SET_GOAL)
      case CustomGoalProcessState.PATH_REQUESTED: {
        // return FORCE_REVALIDATE_GOAL_AND_PATH just once
        const ret = new PathingCommand(this.goal, PathingCommandType.FORCE_REVALIDATE_GOAL_AND_PATH)
        this.state = CustomGoalProcessState.EXECUTING
        return ret
      }
      case CustomGoalProcessState.EXECUTING:
        if (_calcFailed) {
          this.onLostControl()
          return new PathingCommand(this.goal, PathingCommandType.CANCEL_AND_SET_GOAL)
        }
        const feet = this.ctx.playerFeet()
        const start = this.baritone.getPathingBehavior().pathStart()
        if (this.goal === null ||
          (goalIsInGoal(this.goal, feet.x, feet.y, feet.z, this.ctx.world()) &&
            goalIsInGoal(this.goal, start.x, start.y, start.z, this.ctx.world()))) {
          this.onLostControl() // we're there xd
          if (this.baritone.settings().disconnectOnArrival.value) {
            this.ctx.world().disconnect?.()
          }
          if (this.baritone.settings().notificationOnPathComplete.value) {
            this.logNotification('Pathing complete', false)
          }
          return new PathingCommand(this.goal, PathingCommandType.CANCEL_AND_SET_GOAL)
        }
        return new PathingCommand(this.goal, PathingCommandType.SET_GOAL_AND_PATH)
      default:
        throw new Error('Unexpected state ' + this.state)
    }
  }

  onLostControl (): void {
    this.state = CustomGoalProcessState.NONE
    this.goal = null
  }

  displayName0 (): string {
    return 'Custom Goal ' + String(this.goal)
  }
}

export enum CustomGoalProcessState {
  NONE = 'NONE',
  GOAL_SET = 'GOAL_SET',
  PATH_REQUESTED = 'PATH_REQUESTED',
  EXECUTING = 'EXECUTING'
}
