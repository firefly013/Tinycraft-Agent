// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/goals/Goal.java
// (toJSON/goalFromJSON and the codec registry are the TypeScript port's worker boundary;
// heuristicAtGoal corresponds to Java's no-arg heuristic() default method.)

import './GoalBlock'
import './GoalTwoBlocks'
import './GoalXZ'
import './GoalYLevel'
import './GoalNear'
import './GoalAxis'
import './GoalGetToBlock'
import './GoalComposite'
import './GoalInverted'
import './GoalRunAway'
import './GoalStrictDirection'
import './GoalThreeBlocks'
import './GoalRunAwayNoGoal'
import './GoalBreak'
import './GoalAdjacent'
import './GoalPlace'
import './GoalBreakFromAbove'
import './JankyGoalComposite'
import './GoalXZMaintainY'
import './GoalPlaceBlock'

/**
 * An abstract Goal for pathing, can be anything from a specific block to just a Y coordinate.
 *
 * @author leijurv
 */
export interface Goal {
  /**
   * Returns whether or not the specified position meets the requirement for this goal.
   */
  isInGoal(x: number, y: number, z: number): boolean

  /**
   * Estimate the number of ticks it will take to get to the goal.
   */
  heuristic(x: number, y: number, z: number): number

  /**
   * Returns the heuristic at the goal, i.e. {@code heuristic() == heuristic(x,y,z)} when
   * {@code isInGoal(x,y,z) == true}. Corresponds to Java's no-arg {@code Goal#heuristic()},
   * whose default is 0.
   */
  heuristicAtGoal?(): number

  toString(): string

  toJSON(): GoalJSON
}

export interface GoalJSON {
  type: string
  [k: string]: unknown
}

export {
  registerGoalCodec,
  goalFromJSON,
  goalIsInGoal,
  setGoalSettings,
  getGoalSettings,
  withGoalSettings
} from './goalSupport'
export type { WorldAwareGoal } from './goalSupport'
