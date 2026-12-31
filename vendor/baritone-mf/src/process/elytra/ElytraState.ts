// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/ElytraProcess.java (State enum)

export enum State {
  LOCATE_JUMP = 'LOCATE_JUMP',
  PAUSE = 'PAUSE',
  GET_TO_JUMP = 'GET_TO_JUMP',
  START_FLYING = 'START_FLYING',
  FLYING = 'FLYING',
  LANDING = 'LANDING'
}

export const StateDescription: Readonly<Record<State, string>> = {
  [State.LOCATE_JUMP]: 'Finding spot to jump off',
  [State.PAUSE]: 'Waiting for elytra path',
  [State.GET_TO_JUMP]: 'Walking to takeoff',
  [State.START_FLYING]: 'Begin flying',
  [State.FLYING]: 'Flying',
  [State.LANDING]: 'Landing'
}
