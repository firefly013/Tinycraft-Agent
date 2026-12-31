// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/process/PathingCommandType.java

export enum PathingCommandType {
  /** Set the goal and path. With a null goal, continue along the current path and goal. */
  SET_GOAL_AND_PATH = 'SET_GOAL_AND_PATH',
  /** Has no effect on the current goal or path, just requests a pause. */
  REQUEST_PAUSE = 'REQUEST_PAUSE',
  /** Set the goal (regardless of null), and request a cancel of the current path (when safe). */
  CANCEL_AND_SET_GOAL = 'CANCEL_AND_SET_GOAL',
  /** Set the goal and path; revalidate and cancel if no longer valid when cancelOnGoalInvalidation is true. */
  REVALIDATE_GOAL_AND_PATH = 'REVALIDATE_GOAL_AND_PATH',
  /** Set the goal and path; cancel the current path if the goals are not equal. */
  FORCE_REVALIDATE_GOAL_AND_PATH = 'FORCE_REVALIDATE_GOAL_AND_PATH',
  /** Go and ask the next process what to do. */
  DEFER = 'DEFER',
  /** Sets the goal and calculates a path, but pauses instead of immediately starting the path. */
  SET_GOAL_AND_PAUSE = 'SET_GOAL_AND_PAUSE'
}
