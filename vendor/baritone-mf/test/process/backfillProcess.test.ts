import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import { BackfillProcess } from '../../src/process/BackfillProcess'
import { PathingCommandType } from '../../src/api/process/PathingCommandType'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { Direction } from '../../src/api/utils/Direction'
import { BlockHitResult } from '../../src/api/utils/HitResult'
import { Input } from '../../src/api/utils/input/Input'
import { Settings } from '../../src/api/Settings'
import { TestPlayer, item } from '../pathing/movement/helpers'
import {
  AIR,
  FakeContext,
  FakeEntity,
  FakeWorld,
  block,
  makeFakeBaritone,
  makeFakePathing
} from './processHelpers'

const STONE = block('stone')

interface FakeExecution {
  finished(): boolean
  failed(): boolean
  getPosition(): number
  getPath(): { movements(): unknown[] }
}

function makeExecution (opts: {
  finished?: boolean
  failed?: boolean
  position?: number
  toBreak?: BlockPos[]
} = {}): FakeExecution {
  const movement = { toBreakAll: () => opts.toBreak ?? [] }
  return {
    finished: () => opts.finished ?? false,
    failed: () => opts.failed ?? false,
    getPosition: () => opts.position ?? 0,
    getPath: () => ({ movements: () => [movement] })
  }
}

function setup (opts: {
  settings?: Settings
  pathing?: boolean
  current?: unknown
  entities?: FakeEntity[]
  world?: FakeWorld
  items?: ReturnType<typeof item>[]
  mouseOver?: () => BlockHitResult | null
} = {}) {
  const settings = opts.settings ?? new Settings()
  const world = opts.world ?? new FakeWorld()
  const player = new TestPlayer({ pos: { x: 0.5, y: 64, z: 0.5 }, items: opts.items ?? [] })
  const ctx = new FakeContext({
    world,
    player,
    settings,
    entities: opts.entities ?? [],
    mouseOver: opts.mouseOver
  })
  const pathing = makeFakePathing(ctx, { pathing: opts.pathing ?? false, current: opts.current ?? null })
  const fake = makeFakeBaritone({ ctx, settings, pathing })
  const process = new BackfillProcess(fake.baritone)
  return { process, ctx, world, settings, ...fake }
}

describe('BackfillProcess', () => {
  it('is inactive until backfill is enabled and a block can be filled', () => {
    const { process, settings, input } = setup()
    expect(process.isActive()).toBe(false)
    expect(process.isTemporary()).toBe(true)
    expect(process.priority()).toBe(5)
    expect(process.displayName0()).toBe('Backfill')
    expect(process.displayName()).toBe('INACTIVE')
    expect(input.clearCalls).toBe(0)
    settings.backfill.value = true
    expect(process.isActive()).toBe(false)
    expect(input.clearCalls).toBe(1)
  })

  it('refuses to run with allowParkour and disables the backfill setting', () => {
    const settings = new Settings()
    settings.backfill.value = true
    settings.allowParkour.value = true
    const { process, logs } = setup({ settings })
    expect(process.isActive()).toBe(false)
    expect(settings.backfill.value).toBe(false)
    expect(logs.direct).toContain('Backfill cannot be used with allowParkour true')
  })

  it('removes positions whose chunk is unloaded or whose block is no longer air', () => {
    const settings = new Settings()
    settings.backfill.value = true
    const world = new FakeWorld()
    world.set(5, 64, 5, STONE)
    world.unloadChunk(2, 0)
    const { process } = setup({ settings, world })
    process.blocksToReplace.set(new BlockPos(5, 64, 5), AIR)
    process.blocksToReplace.set(new BlockPos(32, 64, 0), AIR)
    expect(process.isActive()).toBe(false)
    expect(process.blocksToReplace.size).toBe(0)
  })

  it('blocksToReplace is value-keyed by BlockPos coordinates', () => {
    const { process } = setup()
    process.blocksToReplace.set(new BlockPos(1, 2, 3), STONE)
    expect(process.blocksToReplace.has(new BlockPos(1, 2, 3))).toBe(true)
    expect(process.blocksToReplace.get(new BlockPos(1, 2, 3))).toBe(STONE)
    process.blocksToReplace.set(new BlockPos(1, 2, 3), AIR)
    expect(process.blocksToReplace.size).toBe(1)
    expect(process.blocksToReplace.get(new BlockPos(1, 2, 3))).toBe(AIR)
    expect(process.blocksToReplace.delete(new BlockPos(1, 2, 3))).toBe(true)
    expect(process.blocksToReplace.size).toBe(0)
  })

  it('records the selected air block while pathing and makes it fillable', () => {
    const settings = new Settings()
    settings.backfill.value = true
    const selected = new BlockPos(5, 64, 5)
    const { process } = setup({
      settings,
      world: new FakeWorld(),
      pathing: true,
      mouseOver: () => new BlockHitResult(new Vec3(5.5, 64.5, 5.5), Direction.UP, selected)
    })
    expect(process.isActive()).toBe(true)
    expect(process.blocksToReplace.get(selected)).toBe(AIR)
  })

  it('does not record the selected block when not pathing', () => {
    const settings = new Settings()
    settings.backfill.value = true
    const selected = new BlockPos(5, 64, 5)
    const { process } = setup({
      settings,
      world: new FakeWorld(),
      pathing: false,
      mouseOver: () => new BlockHitResult(new Vec3(5.5, 64.5, 5.5), Direction.UP, selected)
    })
    expect(process.isActive()).toBe(false)
    expect(process.blocksToReplace.size).toBe(0)
  })

  it('toFillIn filters air, plausible placements and current-movement break targets, sorted farthest first', () => {
    const settings = new Settings()
    settings.backfill.value = true
    const world = new FakeWorld()
    const near = new BlockPos(5, 64, 0)
    const mid = new BlockPos(10, 64, 0)
    const far = new BlockPos(20, 64, 0)
    const alongPath = new BlockPos(15, 64, 0)
    const stone = new BlockPos(30, 64, 0)
    world.set(30, 64, 0, STONE)
    // An entity occupying the mid block makes placement implausible.
    const blocker = new FakeEntity({
      id: 9,
      x: 10.5,
      y: 64,
      z: 0.5,
      bboxWidth: 1,
      bboxHeight: 1
    })
    const current = makeExecution({ toBreak: [alongPath] })
    const { process, pathing } = setup({
      settings,
      world,
      entities: [blocker],
      pathing: true,
      current
    })
    pathing.current = current
    process.blocksToReplace.set(near, AIR)
    process.blocksToReplace.set(mid, AIR)
    process.blocksToReplace.set(far, AIR)
    process.blocksToReplace.set(alongPath, AIR)
    process.blocksToReplace.set(stone, STONE)

    expect(process.toFillIn()).toEqual([far, near])

    // A finished executor no longer filters its to-break blocks.
    pathing.current = makeExecution({ toBreak: [alongPath], finished: true })
    expect(process.toFillIn()).toEqual([far, alongPath, near])
  })

  it('ignores entities that do not block building (items, non-living, armor stands)', () => {
    const settings = new Settings()
    settings.backfill.value = true
    const world = new FakeWorld()
    const pos = new BlockPos(5, 64, 0)
    const overlapping = { id: 21, x: 5.5, y: 64, z: 0.5, bboxWidth: 1, bboxHeight: 1 }
    const makeProcess = (entities: FakeEntity[]) => {
      const result = setup({
        settings,
        world,
        entities,
        pathing: false,
        mouseOver: () => new BlockHitResult(new Vec3(5.5, 64.5, 5.5), Direction.UP, pos)
      })
      result.process.blocksToReplace.set(pos, AIR)
      return result.process
    }
    // a living entity obstructs placement
    expect(makeProcess([new FakeEntity({ ...overlapping, living: true })]).toFillIn().length).toBe(0)
    // dropped item / projectile (non-living) does not obstruct
    expect(makeProcess([new FakeEntity({ ...overlapping, living: false })]).toFillIn()).toContain(pos)
    // non-marker armor stand blocks building (ArmorStand blocksBuilding = !isMarker())
    expect(makeProcess([
      new FakeEntity({ ...overlapping, living: true, type: 'minecraft:armor_stand', marker: false })
    ]).toFillIn().length).toBe(0)
    // marker armor stand clears blocksBuilding
    expect(makeProcess([
      new FakeEntity({ ...overlapping, living: true, type: 'minecraft:armor_stand', marker: true })
    ]).toFillIn()).toContain(pos)
  })

  it('uses the optional BuilderProcess hook for placementPlausible when present', () => {
    const settings = new Settings()
    settings.backfill.value = true
    const world = new FakeWorld()
    const pos = new BlockPos(5, 64, 5)
    const seen: BlockPos[] = []
    const fake = makeFakeBaritone({
      ctx: new FakeContext({ world, settings }),
      settings,
      builder: {
        placementPlausible: (p) => {
          seen.push(p)
          return p.equals(pos)
        }
      }
    })
    const proc = new BackfillProcess(fake.baritone)
    proc.blocksToReplace.set(pos, AIR)
    proc.blocksToReplace.set(new BlockPos(6, 64, 5), AIR)
    expect(proc.toFillIn()).toEqual([pos])
    expect(seen).toContainEqual(pos)
  })

  it('onTick requests a pause when cancelling is not safe', () => {
    const { process, input } = setup()
    const cmd = process.onTick(false, false)
    expect(cmd.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(cmd.goal).toBeNull()
    expect(input.clearCalls).toBe(0)
  })

  it('onTick defers when there is nothing to place', () => {
    const { process, input } = setup()
    const cmd = process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.DEFER)
    expect(input.clearCalls).toBe(1)
  })

  it('onTick defers when attemptToPlaceABlock has no option', () => {
    const settings = new Settings()
    settings.backfill.value = true
    const world = new FakeWorld()
    const pos = new BlockPos(5, 64, 5)
    const { process } = setup({ settings, world })
    process.blocksToReplace.set(pos, AIR)
    const cmd = process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.DEFER)
  })

  it('onTick forces CLICK_RIGHT and pauses when READY_TO_PLACE', () => {
    const settings = new Settings()
    settings.backfill.value = true
    const world = new FakeWorld()
    const pos = new BlockPos(5, 64, 5)
    const { process, input, look } = setup({
      settings,
      world,
      items: [item('dirt')],
      mouseOver: () => new BlockHitResult(new Vec3(5.5, 64.5, 5.5), Direction.UP, pos)
    })
    process.blocksToReplace.set(pos, AIR)
    const cmd = process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(input.isInputForcedDown(Input.CLICK_RIGHT)).toBe(true)
    expect(look.targets).toHaveLength(0)
  })

  it('onTick updates look target and pauses when ATTEMPTING', () => {
    const settings = new Settings()
    settings.backfill.value = true
    const world = new FakeWorld()
    const pos = new BlockPos(5, 64, 5)
    world.clipFn = () => new BlockHitResult(new Vec3(5.5, 64.5, 5.5), Direction.UP, pos)
    const { process, look } = setup({
      settings,
      world,
      items: [item('dirt')]
    })
    process.blocksToReplace.set(pos, AIR)
    const cmd = process.onTick(false, true)
    expect(cmd.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    expect(look.targets).toHaveLength(1)
    expect(look.targets[0]!.blockInteract).toBe(true)
  })

  it('onLostControl clears blocksToReplace', () => {
    const { process } = setup()
    process.blocksToReplace.set(new BlockPos(5, 64, 5), AIR)
    process.onLostControl()
    expect(process.blocksToReplace.size).toBe(0)
  })

  it('uses player feet for sort distance', () => {
    const settings = new Settings()
    settings.backfill.value = true
    const world = new FakeWorld()
    const near = new BetterBlockPos(2, 64, 0)
    const far = new BetterBlockPos(8, 64, 0)
    const { process } = setup({ settings, world })
    process.blocksToReplace.set(near, AIR)
    process.blocksToReplace.set(far, AIR)
    expect(process.toFillIn()).toEqual([far, near])
  })
})
