// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/BuilderProcess.java
//
// State comparison and validity helpers shared by the main-thread BuilderCalculationContext
// and the worker-side builder calculation context (breakCorrectBlockPenaltyMultiplier).

import type { Settings } from '../api/Settings'
import type { BlockState } from './BlockState'
import { MovementHelper } from '../pathing/movement/MovementHelper'

const ORIENTATION_PROPS: ReadonlySet<string> = new Set([
  'axis', 'facing', 'half', 'shape', 'north', 'east', 'south', 'west', 'up', 'open'
])

export function statesEqual (a: BlockState, b: BlockState): boolean {
  return a.stateId === b.stateId
}

export function sameBlockstate (settings: Settings, first: BlockState, second: BlockState): boolean {
  if (first.getBlock().id !== second.getBlock().id) {
    return false
  }
  const ignoreDirection = settings.buildIgnoreDirection.value
  const ignoredProps = settings.buildIgnoreProperties.value
  if (!ignoreDirection && ignoredProps.length === 0) {
    return statesEqual(first, second)
  }
  const map1 = first.getProperties()
  const map2 = second.getProperties()
  for (const prop of Object.keys(map1)) {
    if (
      map1[prop] !== map2[prop] &&
      !(ignoreDirection && ORIENTATION_PROPS.has(prop)) &&
      !ignoredProps.includes(prop)
    ) {
      return false
    }
  }
  return true
}

export function containsBlockState (settings: Settings, states: readonly BlockState[], state: BlockState): boolean {
  for (const testee of states) {
    if (sameBlockstate(settings, testee, state)) {
      return true
    }
  }
  return false
}

export function valid (settings: Settings, current: BlockState, desired: BlockState | null, itemVerify: boolean): boolean {
  if (desired === null) {
    return true
  }
  if (MovementHelper.isLiquidBlock(current) && settings.okIfWater.value) {
    return true
  }
  if (current.isAir() && desired.isAir()) {
    return true
  }
  if (current.isAir() && settings.okIfAir.value.includes(desired.getBlock().name)) {
    return true
  }
  if (desired.isAir() && settings.buildIgnoreBlocks.value.includes(current.getBlock().name)) {
    return true
  }
  if (!current.isAir() && settings.buildIgnoreExisting.value && !itemVerify) {
    return true
  }
  const substitutes = settings.buildValidSubstitutes.value.get(desired.getBlock().name) ?? []
  if (substitutes.includes(current.getBlock().name) && !itemVerify) {
    return true
  }
  if (statesEqual(current, desired)) {
    return true
  }
  return sameBlockstate(settings, current, desired)
}
