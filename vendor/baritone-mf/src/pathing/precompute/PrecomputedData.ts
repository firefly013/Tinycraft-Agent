// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/precompute/PrecomputedData.java
//
// TS adaptation: the shared table is cached per Settings instance in a WeakMap (rather than a
// single static shared instance reading the global settings), so multiple bots with different
// settings never leak precomputed decisions into each other. The table is rebuilt when any of
// the settings it was built with change, matching upstream matchesCurrentSettings().

import type { Settings } from '../../api/Settings'
import type { BlockState } from '../../utils/BlockState'
import type { BlockStateInterface } from '../../utils/BlockStateInterface'
import { MovementHelper } from '../movement/MovementHelper'
import { Ternary } from './Ternary'
import { isInfestedBlockName } from '../../utils/BlockSemantics'

// bit layout (low to high)
// 0 completed, 1 fullyPassable maybe, 2 fullyPassable, 3 canWalkThrough maybe, 4 canWalkThrough,
// 5 canWalkOn maybe, 6 canWalkOn, 7 canPlaceAgainst, 8 never break this
const COMPLETED_MASK = 1
const FULLY_PASSABLE_MAYBE_MASK = 1 << 1
const FULLY_PASSABLE_MASK = 1 << 2
const CAN_WALK_THROUGH_MAYBE_MASK = 1 << 3
const CAN_WALK_THROUGH_MASK = 1 << 4
const CAN_WALK_ON_MAYBE_MASK = 1 << 5
const CAN_WALK_ON_MASK = 1 << 6
const CAN_PLACE_AGAINST_MASK = 1 << 7
const NEVER_BREAK_MASK = 1 << 8

const sharedBySettings = new WeakMap<Settings, PrecomputedData>()

export class PrecomputedData {
  private readonly settings: Settings
  private readonly flagsCache = new WeakMap<BlockState, number>()

  // if any of these change the table is garbage, so remember what it was built with
  private readonly allowWalkOnMagmaBlocks: boolean
  private readonly allowVines: boolean
  private readonly assumeWalkOnLava: boolean
  private readonly allowWalkOnBottomSlab: boolean
  private readonly blocksToAvoid: readonly string[]
  private readonly blocksToDisallowBreaking: readonly string[]

  constructor (settings: Settings) {
    this.settings = settings
    this.allowWalkOnMagmaBlocks = settings.allowWalkOnMagmaBlocks.value
    this.allowVines = settings.allowVines.value
    this.assumeWalkOnLava = settings.assumeWalkOnLava.value
    this.allowWalkOnBottomSlab = settings.allowWalkOnBottomSlab.value
    this.blocksToAvoid = [...settings.blocksToAvoid.value]
    this.blocksToDisallowBreaking = [...settings.blocksToDisallowBreaking.value]
  }

  /** Upstream PrecomputedData.forCurrentSettings() with the bot's settings instance. */
  static forCurrentSettings (settings: Settings): PrecomputedData {
    let existing = sharedBySettings.get(settings)
    if (existing === undefined || !existing.matchesCurrentSettings()) {
      existing = new PrecomputedData(settings)
      sharedBySettings.set(settings, existing)
    }
    return existing
  }

  private matchesCurrentSettings (): boolean {
    const s = this.settings
    return this.allowWalkOnMagmaBlocks === s.allowWalkOnMagmaBlocks.value &&
      this.allowVines === s.allowVines.value &&
      this.assumeWalkOnLava === s.assumeWalkOnLava.value &&
      this.allowWalkOnBottomSlab === s.allowWalkOnBottomSlab.value &&
      arraysEqual(this.blocksToAvoid, s.blocksToAvoid.value) &&
      arraysEqual(this.blocksToDisallowBreaking, s.blocksToDisallowBreaking.value)
  }

  private fillData (state: BlockState): number {
    let blockData = 0

    const canWalkOnState = MovementHelper.canWalkOnBlockState(state, this.settings)
    switch (canWalkOnState) {
      case Ternary.YES:
        blockData |= CAN_WALK_ON_MASK
        break
      case Ternary.MAYBE:
        blockData |= CAN_WALK_ON_MAYBE_MASK
        break
      default:
        break
    }

    const canWalkThroughState = MovementHelper.canWalkThroughBlockState(state, this.settings)
    switch (canWalkThroughState) {
      case Ternary.YES:
        blockData |= CAN_WALK_THROUGH_MASK
        break
      case Ternary.MAYBE:
        blockData |= CAN_WALK_THROUGH_MAYBE_MASK
        break
      default:
        break
    }

    const fullyPassableState = MovementHelper.fullyPassableBlockState(state)
    switch (fullyPassableState) {
      case Ternary.YES:
        blockData |= FULLY_PASSABLE_MASK
        break
      case Ternary.MAYBE:
        blockData |= FULLY_PASSABLE_MAYBE_MASK
        break
      default:
        break
    }

    const block = state.getBlock()
    if (MovementHelper.isBlockNormalCube(state) || block.name === 'glass' ||
      MovementHelper.isStainedGlass(block)) {
      blockData |= CAN_PLACE_AGAINST_MASK
    }

    if (this.blocksToDisallowBreaking.some(name => normalize(name) === block.name) ||
      block.name === 'ice' ||
      isInfestedBlockName(block.name)) {
      blockData |= NEVER_BREAK_MASK
    }

    blockData |= COMPLETED_MASK
    return blockData
  }

  private flags (state: BlockState): number {
    const cached = this.flagsCache.get(state)
    if (cached !== undefined) {
      return cached
    }
    const blockData = this.fillData(state)
    this.flagsCache.set(state, blockData)
    return blockData
  }

  canWalkOn (bsi: BlockStateInterface, x: number, y: number, z: number, state: BlockState): boolean {
    const blockData = this.flags(state)
    if ((blockData & CAN_WALK_ON_MAYBE_MASK) !== 0) {
      return MovementHelper.canWalkOnPosition(bsi, x, y, z, state, this.settings)
    } else {
      return (blockData & CAN_WALK_ON_MASK) !== 0
    }
  }

  canWalkThrough (bsi: BlockStateInterface, x: number, y: number, z: number, state: BlockState): boolean {
    const blockData = this.flags(state)
    if ((blockData & CAN_WALK_THROUGH_MAYBE_MASK) !== 0) {
      return MovementHelper.canWalkThroughPosition(bsi, x, y, z, state, this.settings)
    } else {
      return (blockData & CAN_WALK_THROUGH_MASK) !== 0
    }
  }

  fullyPassable (bsi: BlockStateInterface, x: number, y: number, z: number, state: BlockState): boolean {
    const blockData = this.flags(state)
    if ((blockData & FULLY_PASSABLE_MAYBE_MASK) !== 0) {
      return MovementHelper.fullyPassablePosition(bsi, x, y, z, state)
    } else {
      return (blockData & FULLY_PASSABLE_MASK) !== 0
    }
  }

  canPlaceAgainst (_bsi: BlockStateInterface, state: BlockState): boolean {
    return (this.flags(state) & CAN_PLACE_AGAINST_MASK) !== 0
  }

  neverBreak (_bsi: BlockStateInterface, state: BlockState): boolean {
    return (this.flags(state) & NEVER_BREAK_MASK) !== 0
  }
}

function normalize (name: string): string {
  return name.startsWith('minecraft:') ? name.slice(10) : name
}

function arraysEqual (a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}
