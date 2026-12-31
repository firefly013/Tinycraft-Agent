// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/utils/input/Input.java

/**
 * An enum representing the inputs that control the player's behavior.
 * This includes moving, interacting with blocks, jumping, sneaking, and sprinting.
 */
export enum Input {
  MOVE_FORWARD = 'MOVE_FORWARD',
  MOVE_BACK = 'MOVE_BACK',
  MOVE_LEFT = 'MOVE_LEFT',
  MOVE_RIGHT = 'MOVE_RIGHT',
  CLICK_LEFT = 'CLICK_LEFT',
  CLICK_RIGHT = 'CLICK_RIGHT',
  JUMP = 'JUMP',
  SNEAK = 'SNEAK',
  SPRINT = 'SPRINT'
}
