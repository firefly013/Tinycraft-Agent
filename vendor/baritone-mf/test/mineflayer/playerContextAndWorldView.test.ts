import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import { MineflayerPlayerContext } from '../../src/mineflayer/MineflayerPlayerContext'
import { MineflayerWorldView } from '../../src/mineflayer/MineflayerWorldView'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { BlockState } from '../../src/utils/BlockState'
import { HitResultType } from '../../src/api/utils/HitResult'
import { Settings } from '../../src/api/Settings'
import type { IBaritone } from '../../src/api/IBaritone'
import type { IWorldData } from '../../src/api/cache/IWorldData'

const STONE = BlockState.fromName('stone')

function makeColumn () {
  return {
    minY: -64,
    worldHeight: 384,
    getBlockStateId (pos: Vec3): number {
      if (pos.x === 5 && pos.y === 64 && pos.z === 5) return STONE.stateId
      return 0
    }
  }
}

function makeBot (): Bot {
  return {
    entity: {
      position: new Vec3(5.5, 64, 5.5),
      velocity: new Vec3(0, 0, 0),
      onGround: true,
      yaw: Math.PI,
      pitch: 0,
      height: 1.8,
      effects: {},
      attributes: {}
    },
    game: { minY: -64, height: 384, gameMode: 'survival' },
    world: { getColumn: (cx: number, cz: number) => (cx === 0 && cz === 0 ? makeColumn() : null) },
    registry: { effectsByName: {} },
    entities: {
      1: { position: new Vec3(1, 64, 1), width: 0.6, height: 1.8, username: 'Alex' },
      2: { position: new Vec3(2, 64, 2), width: 0.6, height: 1.8, name: 'pig' }
    },
    inventory: { slots: new Array(46).fill(null) },
    quickBarSlot: 0,
    blockAt: () => ({ stateId: 0 }),
    getControlState: () => false,
    swingArm: () => {}
  } as unknown as Bot
}

function makeBaritone (worldData: IWorldData | null) {
  const settings = new Settings()
  const baritone = {
    settings: () => settings,
    getWorldProvider: () => ({ getCurrentWorld: () => worldData }),
    getLookBehavior: () => ({ getEffectiveRotation: () => null }),
    logDirect: () => {},
    logNotification: () => {},
    logDebug: () => {}
  } as unknown as IBaritone
  return { baritone, settings }
}

describe('MineflayerWorldView', () => {
  it('serves block states, bounds, chunks and clipping', () => {
    const bot = makeBot()
    const view = new MineflayerWorldView(bot)
    expect(view.getMinY()).toBe(-64)
    expect(view.getMaxY()).toBe(319)
    expect(view.getHeight()).toBe(384)
    expect(view.getSeaLevel()).toBe(63)
    expect(view.hasChunk(0, 0)).toBe(true)
    expect(view.hasChunk(1, 0)).toBe(false)
    expect(view.getBlockState(new BlockPos(5, 64, 5))).toBe(STONE)
    expect(view.getBlockState(new BlockPos(6, 64, 5)).isAir()).toBe(true)
    expect(view.isLoaded(5, 5)).toBe(true)
    expect(view.isLoaded(21, 5)).toBe(false)
    // empty world clip returns a miss
    const hit = view.clip(new Vec3(5.5, 65, 5.5), new Vec3(5.5, 66, 5.5), { block: 'outline', fluid: 'none' })
    expect(hit.getType()).toBe(HitResultType.MISS)
    // GameEventHandler LevelLike shape
    expect(view.getChunk(0, 0)).not.toBeNull()
    expect(view.getChunkSource().getChunk(0, 0, null, false)).not.toBeNull()
    expect(view.getChunkSource().getChunk(3, 3, null, false)).toBeNull()
    expect(view.getWorldBorder().getMaxX()).toBe(14999992)
  })

  it('tracks bot.game bounds dynamically and never serves a stale cached column after reload/dimension change', () => {
    const bot = makeBot()
    const view = new MineflayerWorldView(bot)
    expect(view.getMinY()).toBe(-64)
    expect(view.getMaxY()).toBe(319)

    // Reload the (5,64,5) chunk with a fresh column object that has different contents.
    const reloaded = {
      minY: -64,
      worldHeight: 384,
      getBlockStateId (pos: Vec3): number {
        return pos.x === 9 && pos.y === 64 && pos.z === 9 ? STONE.stateId : 0
      }
    }
    ;(bot.world as unknown as { getColumn: (cx: number, cz: number) => unknown }).getColumn =
      (cx: number, cz: number) => (cx === 0 && cz === 0 ? reloaded : null)
    expect(view.getBlockState(new BlockPos(5, 64, 5)).isAir()).toBe(true)
    expect(view.getBlockState(new BlockPos(9, 64, 9))).toBe(STONE)

    // Overworld -> nether bounds update without recreating the view.
    ;(bot.game as unknown as { minY: number, height: number, dimension: string }).minY = 0
    ;(bot.game as unknown as { minY: number, height: number, dimension: string }).height = 256
    ;(bot.game as unknown as { minY: number, height: number, dimension: string }).dimension = 'the_nether'
    expect(view.getMinY()).toBe(0)
    expect(view.getMaxY()).toBe(255)
    expect(view.getHeight()).toBe(256)
    expect(view.getBlockState(new BlockPos(9, 64, 9))).toBe(STONE)
    ;(bot.world as unknown as { getColumn: (cx: number, cz: number) => unknown }).getColumn = () => null
    expect(view.hasChunk(0, 0)).toBe(false)
    expect(view.getBlockState(new BlockPos(9, 64, 9)).isAir()).toBe(true)
  })

  it('reads the actual SpawnInfo sea level from login/respawn packets', () => {
    const listeners: Record<string, (packet: unknown) => void> = {}
    const bot = {
      ...makeBot(),
      game: { minY: -64, height: 384, gameMode: 'survival', dimension: 'the_nether' },
      _client: { on: (event: string, listener: (packet: unknown) => void) => { listeners[event] = listener } }
    } as unknown as Bot
    const view = new MineflayerWorldView(bot)
    expect(view.getSeaLevel()).toBe(32)
    listeners.login?.({ worldState: { seaLevel: 42 } })
    expect(view.getSeaLevel()).toBe(42)
    listeners.respawn?.({ worldState: { seaLevel: 31 } })
    expect(view.getSeaLevel()).toBe(31)
  })
})

describe('MineflayerPlayerContext', () => {
  it('exposes player, controller, world, entities and derived player info', () => {
    const bot = makeBot()
    const worldData = {} as IWorldData
    const { baritone, settings } = makeBaritone(worldData)
    const ctx = new MineflayerPlayerContext(baritone, bot)
    expect(ctx.player().getYRot()).toBeCloseTo(0)
    expect(ctx.playerFeet().x).toBe(5)
    expect(ctx.playerFeet().y).toBe(64)
    expect(ctx.playerHead().y).toBeCloseTo(65.62)
    expect(ctx.world().getBlockState(new BlockPos(5, 64, 5))).toBe(STONE)
    expect(ctx.worldData()).toBe(worldData)
    expect(ctx.settings()).toBe(settings)
    expect(ctx.playerController().getGameType()).toBe('survival')
    const names = [...ctx.entities()].map(e => e.getName())
    expect(names).toContain('Alex')
    expect(names).toContain('pig')
    const hit = ctx.objectMouseOver()
    expect(hit).not.toBeNull()
    expect(hit!.getType()).toBe(HitResultType.MISS)
  })

  it('ray-traces objectMouseOver against the loaded world (looking straight down at stone)', () => {
    const bot = makeBot()
    // stand above the stone block at (5,64,5): position (5.5, 65, 5.5), look straight down (MC pitch 90)
    ;(bot.entity.position as Vec3).set(5.5, 65, 5.5)
    ;(bot.entity as any).pitch = -Math.PI / 2
    const { baritone } = makeBaritone({} as IWorldData)
    const ctx = new MineflayerPlayerContext(baritone, bot)
    const hit = ctx.objectMouseOver()!
    expect(hit.getType()).toBe(HitResultType.BLOCK)
    const blockHit = hit as unknown as { getBlockPos(): { x: number, y: number, z: number }, getDirection(): { name: string } }
    expect(blockHit.getBlockPos().x).toBe(5)
    expect(blockHit.getBlockPos().y).toBe(64)
    expect(blockHit.getBlockPos().z).toBe(5)
    expect(blockHit.getDirection().name).toBe('up')
  })

  it('ray-traces objectMouseOver against crop outline shapes (wheat age 0)', () => {
    const bot = makeBot()
    const wheat = BlockState.fromName('wheat', { age: 0 })
    ;(bot.world as unknown as { getColumn: (cx: number, cz: number) => unknown }).getColumn =
      (cx: number, cz: number) => (cx === 0 && cz === 0 ? {
        minY: -64,
        worldHeight: 384,
        getBlockStateId (pos: Vec3): number {
          return pos.x === 5 && pos.y === 64 && pos.z === 5 ? wheat.stateId : 0
        }
      } : null)
    ;(bot.entity.position as Vec3).set(5.5, 65, 5.5)
    ;(bot.entity as any).pitch = -Math.PI / 2
    const { baritone } = makeBaritone({} as IWorldData)
    const ctx = new MineflayerPlayerContext(baritone, bot)
    const hit = ctx.objectMouseOver()!
    expect(hit.getType()).toBe(HitResultType.BLOCK)
    const blockHit = hit as unknown as {
      getBlockPos(): { x: number, y: number, z: number }
      getDirection(): { name: string }
      getLocation(): Vec3
    }
    expect(blockHit.getBlockPos().x).toBe(5)
    expect(blockHit.getBlockPos().y).toBe(64)
    expect(blockHit.getBlockPos().z).toBe(5)
    expect(blockHit.getDirection().name).toBe('up')
    expect(blockHit.getLocation().y).toBeCloseTo(64.125, 9)
    // Collision semantics stay empty for the crop cell.
    const colliderHit = ctx.world().clip(
      new Vec3(5.5, 66.62, 5.5),
      new Vec3(5.5, 63, 5.5),
      { block: 'collider', fluid: 'none' }
    )
    expect(colliderHit.getType()).toBe(HitResultType.MISS)
  })

  it('classifies entities as mobs from minecraft-data category/type and defers when unknown', () => {
    const bot = makeBot()
    ;(bot as unknown as { entities: Record<string, unknown> }).entities = {
      1: { position: new Vec3(1, 64, 1), name: 'zombie', kind: 'Hostile mobs' },
      2: { position: new Vec3(2, 64, 1), name: 'cow', kind: 'Passive mobs' },
      3: { position: new Vec3(3, 64, 1), name: 'player', username: 'Zombie', type: 'player' },
      4: { position: new Vec3(4, 64, 1), name: 'armor_stand', kind: 'Immobile' },
      5: { position: new Vec3(5, 64, 1), name: 'arrow', kind: 'Projectiles' },
      6: { position: new Vec3(6, 64, 1), name: 'mystery', type: 'mob' },
      7: { position: new Vec3(7, 64, 1), name: 'zombie', type: 'hostile' },
      8: { position: new Vec3(8, 64, 1), name: 'cow', type: 'animal' },
      9: { position: new Vec3(9, 64, 1), name: 'armor_stand', type: 'living' },
      10: { position: new Vec3(10, 64, 1), name: 'arrow', type: 'projectile' },
      11: { position: new Vec3(11, 64, 1), name: 'pig' },
      12: { position: new Vec3(12, 64, 1), name: 'item', type: 'other' }
    }
    const { baritone } = makeBaritone({} as IWorldData)
    const ctx = new MineflayerPlayerContext(baritone, bot)
    const mobs = [...ctx.entities()].map(e => [e.getName(), e.isMob?.()])
    expect(mobs).toEqual([
      ['zombie', true],
      ['cow', true],
      ['Zombie', false],
      ['armor_stand', false],
      ['arrow', false],
      ['mystery', true],
      ['zombie', true],
      ['cow', true],
      ['armor_stand', false],
      ['arrow', false],
      ['pig', undefined],
      ['item', false]
    ])
    expect([...ctx.entities()].map(e => e.getCategory?.())).toEqual([
      'Hostile mobs', 'Passive mobs', undefined, 'Immobile', 'Projectiles',
      undefined, undefined, undefined, undefined, undefined, undefined, undefined
    ])
  })

  it('exposes EnderMan creepy from the 1.21.4 metadata index 17 only for endermen', () => {
    const bot = makeBot()
    const creepy: unknown[] = []
    creepy[17] = true
    const notCreepy: unknown[] = []
    notCreepy[17] = false
    ;(bot as unknown as { entities: Record<string, unknown> }).entities = {
      1: { position: new Vec3(1, 64, 1), name: 'enderman', kind: 'Hostile mobs', metadata: creepy },
      2: { position: new Vec3(2, 64, 1), name: 'enderman', kind: 'Hostile mobs', metadata: notCreepy },
      3: { position: new Vec3(3, 64, 1), name: 'enderman', kind: 'Hostile mobs' },
      4: { position: new Vec3(4, 64, 1), name: 'zombie', kind: 'Hostile mobs', metadata: creepy },
      5: { position: new Vec3(5, 64, 1), name: 'enderman', kind: 'Hostile mobs', metadata: [] }
    }
    const { baritone } = makeBaritone({} as IWorldData)
    const ctx = new MineflayerPlayerContext(baritone, bot)
    const creepyValues = [...ctx.entities()].map(e => [e.getName(), e.isCreepy?.()])
    expect(creepyValues).toEqual([
      ['enderman', true],
      ['enderman', false],
      ['enderman', undefined],
      ['zombie', undefined],
      ['enderman', false]
    ])
  })

  it('throws a clear error when no world data is loaded', () => {
    const bot = makeBot()
    const { baritone } = makeBaritone(null)
    const ctx = new MineflayerPlayerContext(baritone, bot)
    expect(() => ctx.worldData()).toThrow()
  })
})
