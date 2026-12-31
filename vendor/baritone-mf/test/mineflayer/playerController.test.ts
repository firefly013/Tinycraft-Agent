import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import registryLoader from 'prismarine-registry'
import { MineflayerPlayerController, type ControllerHost } from '../../src/mineflayer/MineflayerPlayerController'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { Direction } from '../../src/api/utils/Direction'
import { BlockHitResult } from '../../src/api/utils/HitResult'
import { BlockState } from '../../src/utils/BlockState'
import { Settings } from '../../src/api/Settings'
import type { PlayerLike } from '../../src/api/utils/PlayerLike'
import type { WorldLike } from '../../src/api/utils/WorldLike'

const registry = registryLoader('1.21.4')
const DIAMOND_PICKAXE = registry.itemsByName.diamond_pickaxe!.id
const STONE = BlockState.fromName('stone')
const AIR = BlockState.fromName('air')

interface Written { name: string; data: Record<string, any> }

function setup (opts: { heldItem?: any; gameMode?: string; blocks?: Map<string, BlockState> } = {}) {
  const written: Written[] = []
  let seq = 0
  const blocks = opts.blocks ?? new Map<string, BlockState>()
  const bot = {
    entity: { effects: {} },
    game: { gameMode: opts.gameMode ?? 'survival' },
    _client: { write: (name: string, data: Record<string, any>) => written.push({ name, data }) },
    _nextSequence: () => ++seq,
    clickWindow: async (slot: number, button: number, mode: number) => {
      written.push({ name: 'clickWindow', data: { slot, button, mode } })
    }
  }
  const item = opts.heldItem ?? { type: DIAMOND_PICKAXE, name: 'diamond_pickaxe', count: 1, isEmpty: () => false, enchantments: [] }
  const player = {
    isCreative: () => (opts.gameMode ?? 'survival') === 'creative',
    getItemInHand: () => item,
    isInWater: () => false,
    onGround: () => true,
    getInventory: () => ({ selected: 0 }),
    getYRot: () => 90,
    getXRot: () => 15,
    containerMenu: { containerId: 0 }
  } as unknown as PlayerLike
  const world = {
    getBlockState: (pos: BlockPos) => blocks.get(`${pos.x},${pos.y},${pos.z}`) ?? AIR
  } as unknown as WorldLike
  const settings = new Settings()
  const host: ControllerHost = {
    world: () => world,
    player: () => player,
    settings: () => settings
  }
  const controller = new MineflayerPlayerController(bot as unknown as Bot, host)
  return { controller, written, blocks, settings, bot, player, host }
}

describe('MineflayerPlayerController', () => {
  it('starts destroying, ignores repeated starts on the same target, and refuses air', () => {
    const { controller, written, blocks } = setup()
    blocks.set('5,64,5', STONE)
    const pos = new BlockPos(5, 64, 5)
    expect(controller.clickBlock(pos, Direction.UP)).toBe(true)
    expect(written).toHaveLength(1)
    expect(written[0]!.name).toBe('block_dig')
    expect(written[0]!.data.status).toBe(0)
    expect(written[0]!.data.face).toBe(1) // UP
    expect(written[0]!.data.sequence).toBe(1)
    expect(controller.clickBlock(pos, Direction.UP)).toBe(true)
    expect(written).toHaveLength(1) // same target -> no resend
    expect(controller.clickBlock(new BlockPos(6, 64, 5), Direction.UP)).toBe(false) // air
  })

  it('accumulates vanilla destroy progress and sends STOP when the block breaks', () => {
    const { controller, written, blocks } = setup()
    blocks.set('5,64,5', STONE)
    const pos = new BlockPos(5, 64, 5)
    // stone hardness 1.5, diamond pickaxe speed 8, canHarvest 30x => delta 0.1778/tick
    // call 1 starts; calls 2-6 accumulate 0.889; call 7 reaches 1.0667 and breaks
    for (let i = 0; i < 6; i++) {
      expect(controller.onPlayerDamageBlock(pos, Direction.UP)).toBe(true)
      expect(written.filter(w => w.name === 'block_dig').at(-1)!.data.status).toBe(0)
    }
    expect(controller.hasBrokenBlock()).toBe(false)
    expect(controller.onPlayerDamageBlock(pos, Direction.UP)).toBe(true)
    const digs = written.filter(w => w.name === 'block_dig')
    expect(digs.map(d => d.data.status)).toEqual([0, 2])
    expect(controller.hasBrokenBlock()).toBe(true)
    // destroyDelay 5 holds off the next start
    expect(controller.onPlayerDamageBlock(pos, Direction.UP)).toBe(true)
    expect(written.filter(w => w.name === 'block_dig')).toHaveLength(2)
  })

  it('aborts the current target on resetBlockRemoving', () => {
    const { controller, written, blocks } = setup()
    blocks.set('5,64,5', STONE)
    controller.clickBlock(new BlockPos(5, 64, 5), Direction.UP)
    controller.resetBlockRemoving()
    expect(written.filter(w => w.name === 'block_dig').map(d => d.data.status)).toEqual([0, 1])
    expect(controller.hasBrokenBlock()).toBe(true)
  })

  it('setDestroyDelay overrides the post-break holdoff', () => {
    const { controller, written, blocks } = setup()
    blocks.set('5,64,5', STONE)
    const pos = new BlockPos(5, 64, 5)
    for (let i = 0; i < 7; i++) {
      controller.onPlayerDamageBlock(pos, Direction.UP)
    }
    expect(controller.hasBrokenBlock()).toBe(true)
    const digsBefore = written.filter(w => w.name === 'block_dig').length
    // With the default 5-tick holdoff the next call does not start the new target
    blocks.set('6,64,5', STONE)
    controller.onPlayerDamageBlock(new BlockPos(6, 64, 5), Direction.UP)
    expect(written.filter(w => w.name === 'block_dig').length).toBe(digsBefore)
    // setDestroyDelay(0) (what BlockBreakHelper calls after a break) allows starting immediately
    controller.setDestroyDelay(0)
    expect(controller.onPlayerDamageBlock(new BlockPos(6, 64, 5), Direction.UP)).toBe(true)
    expect(written.filter(w => w.name === 'block_dig').length).toBe(digsBefore + 1)
  })

  it('treats setHittingBlock as the isDestroying flag (upstream accessor semantics)', () => {
    const { controller } = setup()
    controller.setHittingBlock(true)
    expect(controller.hasBrokenBlock()).toBe(false)
    controller.setHittingBlock(false)
    expect(controller.hasBrokenBlock()).toBe(true)
  })

  it('sends block_place with hand/direction/cursor/sequence and reports PASS for the use_item fallback', () => {
    const hit = new BlockHitResult(new Vec3(5.5, 65, 5.25), Direction.UP, new BlockPos(5, 64, 5), false, false)
    const { controller, written, player, host } = setup()
    // PASS makes BlockPlaceHelper also call processRightClick (use_item), matching vanilla when
    // ItemStack#useOn does not consume (e.g. water bucket placement).
    const result = controller.processRightClickBlock(player, host.world(), 'off_hand', hit)
    expect(result).toBe('PASS')
    const blockPlace = written.filter(w => w.name === 'block_place')
    expect(blockPlace).toHaveLength(1)
    const packet = blockPlace[0]!.data
    expect(packet.hand).toBe(1)
    expect(packet.location).toMatchObject({ x: 5, y: 64, z: 5 })
    expect(packet.direction).toBe(1) // UP
    expect(packet.cursorX).toBeCloseTo(0.5)
    expect(packet.cursorY).toBeCloseTo(1)
    expect(packet.cursorZ).toBeCloseTo(0.25)
    expect(packet.insideBlock).toBe(false)
    expect(packet.worldBorderHit).toBe(false)
    expect(typeof packet.sequence).toBe('number')
  })

  it('stops the hand loop for empty hands unless the other hand holds an item', () => {
    const hit = new BlockHitResult(new Vec3(5.5, 65, 5.25), Direction.UP, new BlockPos(5, 64, 5), false, false)
    const empty = { type: 0, name: 'air', count: 0, isEmpty: () => true, enchantments: [] }
    const air = setup({ heldItem: empty })
    // both hands empty: SUCCESS after the single block_place (no second block_place via off hand)
    expect(air.controller.processRightClickBlock(air.player, air.host.world(), 'main_hand', hit)).toBe('SUCCESS')
    expect(air.written.filter(w => w.name === 'block_place')).toHaveLength(1)

    // empty main hand + off-hand item: PASS so BlockPlaceHelper reaches the off-hand interaction
    const withOffhand = setup({ heldItem: empty })
    const withItem = { ...withOffhand.player, getInventory: () => ({ selected: 0, offhand: [{ type: DIAMOND_PICKAXE, name: 'diamond_pickaxe', count: 1, isEmpty: () => false }] }) } as unknown as PlayerLike
    expect(withOffhand.controller.processRightClickBlock(withItem, withOffhand.host.world(), 'main_hand', hit)).toBe('PASS')
  })

  it('sends use_item with notchian rotation from the player', () => {
    const { controller, written, player, host } = setup()
    expect(controller.processRightClick(player, host.world(), 'main_hand')).toBe('SUCCESS')
    expect(written[0]!.name).toBe('use_item')
    expect(written[0]!.data.hand).toBe(0)
    expect(written[0]!.data.rotation).toEqual({ x: 90, y: 15 })
  })

  it('routes windowClick through mineflayer clickWindow with the ClickType mode', () => {
    const { controller, written, player, host } = setup()
    controller.windowClick(0, 36, 2, 'SWAP', player)
    expect(written).toEqual([{ name: 'clickWindow', data: { slot: 36, button: 2, mode: 2 } }])
    expect(() => controller.windowClick(5, 0, 0, 'PICKUP', player)).toThrow('unsupported windowId')
    void host
  })

  it('targets the player inventory for windowId 0 while a container is open', async () => {
    const { controller, bot, player } = setup()
    const openWindow = { id: 7 }
    ;(bot as unknown as { currentWindow: unknown }).currentWindow = openWindow
    let seenWindow: unknown = 'unset'
    let seenArgs: number[] | null = null
    ;(bot as unknown as { clickWindow: unknown }).clickWindow = (slot: number, button: number, mode: number) => {
      seenWindow = (bot as unknown as { currentWindow: unknown }).currentWindow
      seenArgs = [slot, button, mode]
      return Promise.resolve()
    }
    controller.windowClick(0, 10, 0, 'PICKUP', player)
    // clickWindow selects bot.currentWindow || bot.inventory synchronously; window 0 must see
    // the open container hidden and be restored immediately after the call returns.
    expect(seenWindow).toBeNull()
    expect(seenArgs).toEqual([10, 0, 0])
    expect((bot as unknown as { currentWindow: unknown }).currentWindow).toBe(openWindow)
    await Promise.resolve()

    // With no container open the fast path calls clickWindow with currentWindow null throughout.
    ;(bot as unknown as { currentWindow: unknown }).currentWindow = null
    seenWindow = 'unset'
    controller.windowClick(0, 3, 1, 'PICKUP', player)
    expect(seenWindow).toBeNull()
    expect(seenArgs).toEqual([3, 1, 0])
  })

  it('reports reach distance by game mode', () => {
    const survival = setup()
    expect(survival.controller.getBlockReachDistance()).toBe(survival.settings.blockReachDistance.value)
    const creative = setup({ gameMode: 'creative' })
    expect(creative.controller.getBlockReachDistance()).toBe(5.0)
    expect(creative.controller.getGameType()).toBe('creative')
  })

  it('syncs held item slot only when the selection changes', () => {
    const { controller, written, player } = setup()
    let selected = 0
    ;(player as unknown as { getInventory: () => { selected: number } }).getInventory = () => ({ selected })
    controller.syncHeldItem()
    expect(written.filter(w => w.name === 'held_item_slot')).toHaveLength(1)
    controller.syncHeldItem()
    expect(written.filter(w => w.name === 'held_item_slot')).toHaveLength(1)
    selected = 3
    controller.syncHeldItem()
    expect(written.filter(w => w.name === 'held_item_slot').map(w => w.data.slotId)).toEqual([0, 3])
  })
})
