// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/FarmProcess.java

import { Vec3 } from 'vec3'
import { BlockOptionalMetaLookup } from '../api/utils/BlockOptionalMetaLookup'
import { BaritoneProcessHelper } from '../utils/BaritoneProcessHelper'
import type { IBaritone } from '../api/IBaritone'
import type { IWorldScanner } from '../api/cache/IWorldScanner'
import type { Goal } from '../api/pathing/goals/Goal'
import { GoalBlock } from '../api/pathing/goals/GoalBlock'
import { GoalBreak } from '../api/pathing/goals/GoalBreak'
import { GoalComposite } from '../api/pathing/goals/GoalComposite'
import { GoalGetToBlock } from '../api/pathing/goals/GoalGetToBlock'
import type { IFarmProcess } from '../api/process/IFarmProcess'
import { PathingCommand } from '../api/process/PathingCommand'
import { PathingCommandType } from '../api/process/PathingCommandType'
import type { Settings } from '../api/Settings'
import { BetterBlockPos } from '../api/utils/BetterBlockPos'
import type { BlockPos } from '../api/utils/BlockPos'
import { Direction } from '../api/utils/Direction'
import { BlockHitResult } from '../api/utils/HitResult'
import { Input } from '../api/utils/input/Input'
import type { ItemLike } from '../api/utils/PlayerLike'
import type { WorldLike } from '../api/utils/WorldLike'
import { BlockState, type BlockDef } from '../utils/BlockState'
import { Blocks } from '../utils/Blocks'
import { entityItem, entityOnGround } from '../utils/EntityUtils'
import { MovementHelper } from '../pathing/movement/MovementHelper'
import { RayTraceUtils } from '../utils/RayTraceUtils'
import { RotationUtils } from '../utils/RotationUtils'

// Direction.Plane.HORIZONTAL values in vanilla enum order.
const HORIZONTALS: readonly Direction[] = [
  Direction.NORTH,
  Direction.SOUTH,
  Direction.WEST,
  Direction.EAST
]

const FARMLAND_PLANTABLE: readonly string[] = [
  'beetroot_seeds',
  'melon_seeds',
  'wheat_seeds',
  'pumpkin_seeds',
  'potato',
  'carrot'
]

const PICKUP_DROPPED: readonly string[] = [
  'beetroot_seeds',
  'beetroot',
  'melon_seeds',
  'melon_slice',
  'melon',
  'wheat_seeds',
  'wheat',
  'pumpkin_seeds',
  'pumpkin',
  'potato',
  'carrot',
  'nether_wart',
  'cocoa_beans',
  'sugar_cane',
  'bamboo',
  'cactus'
]

function cropMaxAge (blockName: string): number | null {
  switch (blockName) {
    case 'wheat':
    case 'carrots':
    case 'potatoes':
      return 7
    case 'beetroots':
      return 3
    default:
      return null
  }
}

function isCropMaxAge (state: BlockState): boolean {
  const maxAge = cropMaxAge(state.getName())
  if (maxAge === null) {
    return false
  }
  return Number(state.getValue('age')) === maxAge
}

interface HarvestType {
  readonly block: BlockDef
  readyToHarvest (world: WorldLike, pos: BlockPos, state: BlockState, settings: Settings): boolean
}

const HARVESTS: readonly HarvestType[] = [
  { block: Blocks.WHEAT, readyToHarvest: (_world, _pos, state) => isCropMaxAge(state) },
  { block: Blocks.CARROTS, readyToHarvest: (_world, _pos, state) => isCropMaxAge(state) },
  { block: Blocks.POTATOES, readyToHarvest: (_world, _pos, state) => isCropMaxAge(state) },
  { block: Blocks.BEETROOTS, readyToHarvest: (_world, _pos, state) => isCropMaxAge(state) },
  { block: Blocks.PUMPKIN, readyToHarvest: () => true },
  { block: Blocks.MELON, readyToHarvest: () => true },
  {
    block: Blocks.NETHER_WART,
    readyToHarvest: (_world, _pos, state) => Number(state.getValue('age')) >= 3
  },
  {
    block: Blocks.COCOA,
    readyToHarvest: (_world, _pos, state) => Number(state.getValue('age')) >= 2
  },
  {
    block: Blocks.SUGAR_CANE,
    readyToHarvest: (world, pos, _state, settings) => {
      if (settings.replantCrops.value) {
        return world.getBlockState(pos.below()).is(Blocks.SUGAR_CANE)
      }
      return true
    }
  },
  {
    block: Blocks.BAMBOO,
    readyToHarvest: (world, pos, _state, settings) => {
      if (settings.replantCrops.value) {
        return world.getBlockState(pos.below()).is(Blocks.BAMBOO)
      }
      return true
    }
  },
  {
    block: Blocks.CACTUS,
    readyToHarvest: (world, pos, _state, settings) => {
      if (settings.replantCrops.value) {
        return world.getBlockState(pos.below()).is(Blocks.CACTUS)
      }
      return true
    }
  }
]

/**
 * Among the blocks FarmProcess scans (the Harvest table plus farmland, jungle_log and
 * soul_sand), the vanilla 1.21.4 BonemealableBlock implementations are CropBlock
 * (wheat/carrots/potatoes/beetroots), CocoaBlock, and BambooStalkBlock. Nether wart, sugar
 * cane, cactus, pumpkin, melon, farmland, jungle log and soul sand are not BonemealableBlock.
 */
function isBonemealableBlock (state: BlockState): boolean {
  const name = state.getName()
  return cropMaxAge(name) !== null || name === 'cocoa' || name === 'bamboo'
}

function heightAboveUpToMax (world: WorldLike, pos: BlockPos): number {
  let i = 0
  while (i < 16 && world.getBlockState(pos.above(i + 1)).is(Blocks.BAMBOO)) {
    i++
  }
  return i
}

function heightBelowUpToMax (world: WorldLike, pos: BlockPos): number {
  let i = 0
  while (i < 16 && world.getBlockState(pos.below(i + 1)).is(Blocks.BAMBOO)) {
    i++
  }
  return i
}

function isValidBonemealTarget (world: WorldLike, pos: BlockPos, state: BlockState): boolean {
  const name = state.getName()
  const maxAge = cropMaxAge(name)
  if (maxAge !== null) {
    // CropBlock#isValidBonemealTarget returns !isMaxAge(state)
    return Number(state.getValue('age')) !== maxAge
  }
  if (name === 'cocoa') {
    return Number(state.getValue('age')) < 2
  }
  if (name === 'bamboo') {
    const above = heightAboveUpToMax(world, pos)
    const below = heightBelowUpToMax(world, pos)
    // BambooStalkBlock#isValidBonemealTarget: height < 16 and the top stalk's stage is not 1
    const top = world.getBlockState(pos.above(above))
    return above + below + 1 < 16 && Number(top.getValue('stage')) !== 1
  }
  return false
}

function isBonemealSuccess (_world: WorldLike, _pos: BlockPos, _state: BlockState): boolean {
  // Every BonemealableBlock implementation reachable by FarmProcess's scan filter returns
  // true from isBonemealSuccess (the 0.45 random roll is only for saplings/azalea/propagule).
  return true
}

export class FarmProcess extends BaritoneProcessHelper implements IFarmProcess {
  private active = false

  private locations: BlockPos[] | null = null
  private tickCount = 0

  private range = 0
  private center: BlockPos | null = null

  constructor (baritone: IBaritone) {
    super(baritone)
  }

  isActive (): boolean {
    return this.active
  }

  farm (): void
  farm (range: number): void
  farm (range: number, pos: BlockPos | null): void
  farm (range: number = 0, pos: BlockPos | null = null): void {
    if (pos === null) {
      this.center = this.baritone.getPlayerContext().playerFeet()
    } else {
      this.center = pos
    }
    this.range = range
    this.active = true
    this.locations = null
  }

  private inventory (): { throwaway(select: boolean, desired: (stack: ItemLike) => boolean): boolean } {
    const inventory = this.baritone.getInventoryBehavior?.()
    if (inventory === undefined || typeof inventory.throwaway !== 'function') {
      throw new Error('FarmProcess requires InventoryBehavior (IBaritone.getInventoryBehavior is not available)')
    }
    return inventory
  }

  private worldScanner (): IWorldScanner {
    const host = this.baritone as unknown as { getWorldScanner?: () => IWorldScanner | undefined }
    const scanner = typeof host.getWorldScanner === 'function' ? host.getWorldScanner() : undefined
    if (scanner === undefined || typeof scanner.scanChunkRadius !== 'function') {
      throw new Error('FarmProcess requires WorldScanner (IBaritone.getWorldScanner is not available)')
    }
    return scanner
  }

  private readyForHarvest (world: WorldLike, pos: BlockPos, state: BlockState): boolean {
    const settings = this.baritone.settings()
    for (const harvest of HARVESTS) {
      if (harvest.block.id === state.getBlock().id) {
        return harvest.readyToHarvest(world, pos, state, settings)
      }
    }
    return false
  }

  private isPlantable (stack: ItemLike): boolean {
    return FARMLAND_PLANTABLE.includes(stack.name)
  }

  private isBoneMeal (stack: ItemLike): boolean {
    return !stack.isEmpty() && stack.name === 'bone_meal'
  }

  private isNetherWart (stack: ItemLike): boolean {
    return !stack.isEmpty() && stack.name === 'nether_wart'
  }

  private isCocoa (stack: ItemLike): boolean {
    return !stack.isEmpty() && stack.name === 'cocoa_beans'
  }

  private hasWork (pos: BlockPos, hasBoneMeal: boolean): boolean {
    if (this.range !== 0 && this.center !== null && pos.distSqr(this.center) > this.range * this.range) {
      return false
    }
    const world = this.ctx.world()
    const state = world.getBlockState(pos)
    if (state.is(Blocks.FARMLAND) || state.is(Blocks.SOUL_SAND)) {
      return world.getBlockState(pos.above()).isAir()
    }
    if (state.is(Blocks.JUNGLE_LOG)) {
      for (const direction of HORIZONTALS) {
        if (world.getBlockState(pos.relative(direction)).isAir()) {
          return true
        }
      }
      return false
    }
    return this.readyForHarvest(world, pos, state) || (hasBoneMeal && isBonemealableBlock(state))
  }

  private scanFarm (filter: BlockDef[], hasBoneMeal: boolean): BlockPos[] {
    // the limit is not for the scanner, growing crops and the farmland below them would use it up within a chunk or two
    const found = this.worldScanner().scanChunkRadius(this.ctx, new BlockOptionalMetaLookup(filter), -1, 10, 10)
    const max = this.baritone.settings().farmMaxScanSize.value
    let count = 0
    for (let i = 0; i < found.length; i++) {
      if (count === max) {
        return found.slice(0, i)
      }
      if (this.hasWork(found[i]!, hasBoneMeal)) {
        count++
      }
    }
    return found
  }

  onTick (calcFailed: boolean, isSafeToCancel: boolean): PathingCommand {
    const settings = this.baritone.settings()
    if (this.locations === null || (settings.mineGoalUpdateInterval.value !== 0 && this.tickCount++ % settings.mineGoalUpdateInterval.value === 0)) {
      const scan: BlockDef[] = HARVESTS.map(harvest => harvest.block)
      if (settings.replantCrops.value) {
        scan.push(Blocks.FARMLAND)
        scan.push(Blocks.JUNGLE_LOG)
        if (settings.replantNetherWart.value) {
          scan.push(Blocks.SOUL_SAND)
        }
      }

      const hasBoneMeal = this.inventory().throwaway(false, stack => this.isBoneMeal(stack))
      // Upstream schedules this on Baritone.getExecutor(); a microtask preserves the one-tick
      // REQUEST_PAUSE while the main-thread scanner runs.
      queueMicrotask(() => {
        this.locations = this.scanFarm(scan, hasBoneMeal)
      })
    }
    if (this.locations === null) {
      return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
    }
    const locations = this.locations
    const world = this.ctx.world()
    const toBreak: BlockPos[] = []
    const openFarmland: BlockPos[] = []
    const bonemealable: BlockPos[] = []
    const openSoulsand: BlockPos[] = []
    const openLog: BlockPos[] = []
    let hasImmatureCrop = false
    for (const pos of locations) {
      //check if the target block is out of range.
      if (this.range !== 0 && this.center !== null && pos.distSqr(this.center) > this.range * this.range) {
        continue
      }

      const state = world.getBlockState(pos)
      const airAbove = world.getBlockState(pos.above()).isAir()
      if (state.is(Blocks.FARMLAND)) {
        if (airAbove) {
          openFarmland.push(pos)
        }
        continue
      }
      if (state.is(Blocks.SOUL_SAND)) {
        if (airAbove) {
          openSoulsand.push(pos)
        }
        continue
      }
      if (state.is(Blocks.JUNGLE_LOG)) {
        for (const direction of HORIZONTALS) {
          if (world.getBlockState(pos.relative(direction)).isAir()) {
            openLog.push(pos)
            break
          }
        }
        continue
      }
      if (this.readyForHarvest(world, pos, state)) {
        toBreak.push(pos)
        continue
      }
      for (const harvest of HARVESTS) {
        if (harvest.block.id === state.getBlock().id) {
          hasImmatureCrop = true
          break
        }
      }
      if (isBonemealableBlock(state)) {
        if (isValidBonemealTarget(world, pos, state) && isBonemealSuccess(world, pos, state)) {
          bonemealable.push(pos)
        }
      }
    }

    const input = this.baritone.getInputOverrideHandler()
    input.clearAllKeys()
    const look = this.baritone.getLookBehavior()
    const inventory = this.inventory()
    const playerPos = this.ctx.playerFeet()
    const blockReachDistance = this.ctx.playerController().getBlockReachDistance()
    for (const pos of toBreak) {
      if (playerPos.distSqr(pos) > blockReachDistance * blockReachDistance) {
        continue
      }
      const rot = RotationUtils.reachable(this.ctx, pos)
      if (rot !== null && isSafeToCancel) {
        look.updateTarget(rot, true)
        MovementHelper.switchToBestToolFor(this.ctx, world.getBlockState(pos))
        if (this.ctx.isLookingAt(pos)) {
          input.setInputForceState(Input.CLICK_LEFT, true)
        }
        return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
      }
    }
    const both = [...openFarmland, ...openSoulsand]
    for (const pos of both) {
      if (playerPos.distSqr(pos) > blockReachDistance * blockReachDistance) {
        continue
      }
      const soulsand = openSoulsand.some(other => other.equals(pos))
      const rot = RotationUtils.reachableOffset(
        this.ctx,
        pos,
        new Vec3(pos.getX() + 0.5, pos.getY() + 1, pos.getZ() + 0.5),
        blockReachDistance,
        false
      )
      if (rot !== null && isSafeToCancel && inventory.throwaway(true, stack => soulsand ? this.isNetherWart(stack) : this.isPlantable(stack))) {
        const result = RayTraceUtils.rayTraceTowards(this.ctx, rot, blockReachDistance)
        if (result instanceof BlockHitResult && result.getDirection() === Direction.UP) {
          look.updateTarget(rot, true)
          if (this.ctx.isLookingAt(pos)) {
            input.setInputForceState(Input.CLICK_RIGHT, true)
          }
          return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
        }
      }
    }
    for (const pos of openLog) {
      if (playerPos.distSqr(pos) > blockReachDistance * blockReachDistance) {
        continue
      }
      for (const dir of HORIZONTALS) {
        if (!world.getBlockState(pos.relative(dir)).isAir()) {
          continue
        }
        const faceCenter = pos.getCenter().add(
          new Vec3(dir.getStepX(), dir.getStepY(), dir.getStepZ()).scale(0.5)
        )
        const rot = RotationUtils.reachableOffset(this.ctx, pos, faceCenter, blockReachDistance, false)
        if (rot !== null && isSafeToCancel && inventory.throwaway(true, stack => this.isCocoa(stack))) {
          const result = RayTraceUtils.rayTraceTowards(this.ctx, rot, blockReachDistance)
          if (result instanceof BlockHitResult && result.getDirection() === dir) {
            look.updateTarget(rot, true)
            if (this.ctx.isLookingAt(pos)) {
              input.setInputForceState(Input.CLICK_RIGHT, true)
            }
            return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
          }
        }
      }
    }
    for (const pos of bonemealable) {
      if (playerPos.distSqr(pos) > blockReachDistance * blockReachDistance) {
        continue
      }
      const rot = RotationUtils.reachable(this.ctx, pos)
      if (rot !== null && isSafeToCancel && inventory.throwaway(true, stack => this.isBoneMeal(stack))) {
        look.updateTarget(rot, true)
        if (this.ctx.isLookingAt(pos)) {
          input.setInputForceState(Input.CLICK_RIGHT, true)
        }
        return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
      }
    }

    if (calcFailed) {
      this.logDirect('Farm failed')
      if (settings.notificationOnFarmFail.value) {
        this.logNotification('Farm failed', true)
      }
      this.onLostControl()
      return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
    }

    const goalz: Goal[] = []
    for (const pos of toBreak) {
      goalz.push(new GoalBreak(pos))
    }
    if (inventory.throwaway(false, stack => this.isPlantable(stack))) {
      for (const pos of openFarmland) {
        goalz.push(new GoalBlock(pos.above()))
      }
    }
    if (inventory.throwaway(false, stack => this.isNetherWart(stack))) {
      for (const pos of openSoulsand) {
        goalz.push(new GoalBlock(pos.above()))
      }
    }
    if (inventory.throwaway(false, stack => this.isCocoa(stack))) {
      for (const pos of openLog) {
        for (const direction of HORIZONTALS) {
          if (world.getBlockState(pos.relative(direction)).isAir()) {
            goalz.push(new GoalGetToBlock(pos.relative(direction)))
          }
        }
      }
    }
    if (inventory.throwaway(false, stack => this.isBoneMeal(stack))) {
      for (const pos of bonemealable) {
        goalz.push(new GoalBlock(pos))
      }
    }
    for (const entity of this.ctx.entities()) {
      const stack = entityItem(entity)
      if (stack !== null && entityOnGround(entity)) {
        if (PICKUP_DROPPED.includes(stack.name)) {
          // +0.1 because of farmland's 0.9375 dummy height lol
          goalz.push(new GoalBlock(new BetterBlockPos(
            entity.position.x,
            entity.position.y + 0.1,
            entity.position.z
          )))
        }
      }
    }
    if (goalz.length === 0) {
      if (hasImmatureCrop && settings.farmWaitForGrowth.value) {
        return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
      }
      this.logDirect('Farm failed')
      if (settings.notificationOnFarmFail.value) {
        this.logNotification('Farm failed', true)
      }
      this.onLostControl()
      return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
    }
    return new PathingCommand(new GoalComposite(goalz), PathingCommandType.SET_GOAL_AND_PATH)
  }

  onLostControl (): void {
    this.active = false
  }

  displayName0 (): string {
    return 'Farming'
  }
}
