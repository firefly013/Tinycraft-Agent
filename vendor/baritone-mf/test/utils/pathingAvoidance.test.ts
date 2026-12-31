import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import { Avoidance, isMobLike } from '../../src/utils/pathing/Avoidance'
import { CachedWorld } from '../../src/cache/CachedWorld'
import { InlineChunkPacker } from '../../src/worker/inlinePacker'
import { OVERWORLD, worldHeight } from '../../src/cache/DimensionInfo'
import type { ChunkSnapshot } from '../../src/utils/WorldView'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { BlockState } from '../../src/utils/BlockState'
import { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import { Settings } from '../../src/api/Settings'
import type { EntityLike } from '../../src/api/utils/EntityLike'
import type { PlayerLike } from '../../src/api/utils/PlayerLike'
import type { WorldLike } from '../../src/api/utils/WorldLike'
import type { IPlayerController } from '../../src/api/utils/IPlayerController'
import type { IWorldData } from '../../src/api/cache/IWorldData'
import type { ICachedWorld } from '../../src/api/cache/ICachedWorld'
import type { HitResult } from '../../src/api/utils/HitResult'

const AIR = BlockState.fromName('air')

class FakeCtx extends IPlayerContext {
  entitiesCalls = 0

  constructor (
    readonly feet: BetterBlockPos,
    private readonly entityList: EntityLike[],
    private readonly cachedWorld: ICachedWorld
  ) {
    super()
  }

  player (): PlayerLike {
    const position = new Vec3(this.feet.x, this.feet.y, this.feet.z)
    return { position: () => position } as unknown as PlayerLike
  }

  playerController (): IPlayerController {
    throw new Error('unused')
  }

  world (): WorldLike {
    return { getBlockState: () => AIR } as unknown as WorldLike
  }

  worldData (): IWorldData {
    const cachedWorld = this.cachedWorld
    return { getCachedWorld: () => cachedWorld } as unknown as IWorldData
  }

  objectMouseOver (): HitResult | null { return null }

  viewerPos (): BetterBlockPos { return this.feet }

  entities (): Iterable<EntityLike> {
    this.entitiesCalls++
    return this.entityList
  }
}

class FakeCtxWithSettings extends FakeCtx {
  constructor (
    feet: BetterBlockPos,
    entityList: EntityLike[],
    cachedWorld: ICachedWorld,
    private readonly settingsValue: Settings
  ) {
    super(feet, entityList, cachedWorld)
  }

  settings (): Settings { return this.settingsValue }
}

interface LocationsCall {
  block: string
  maximum: number
  centerX: number
  centerZ: number
  maxRegionDistanceSq: number
}

function fakeCachedWorld (locations: BlockPos[], calls: LocationsCall[]): ICachedWorld {
  return {
    getRegion: () => null,
    queueForPacking: () => {},
    isCached: () => false,
    getLocationsOf: (block, maximum, centerX, centerZ, maxRegionDistanceSq) => {
      calls.push({ block, maximum, centerX, centerZ, maxRegionDistanceSq })
      return locations
    },
    reloadAllFromDisk: () => {},
    save: () => {}
  }
}

function entityAt (x: number, y: number, z: number, name: string, isMob?: boolean): EntityLike {
  const pos = new Vec3(x + 0.9, y + 0.5, z + 0.2)
  return {
    position: pos,
    getX: () => pos.x,
    getY: () => pos.y,
    getZ: () => pos.z,
    blockPosition: () => new BlockPos(x, y, z),
    getEyePosition: () => pos.offset(0, 1.62, 0),
    getEyeHeight: () => 1.62,
    getBoundingBox: () => { throw new Error('unused') },
    getName: () => name,
    ...(isMob === undefined ? {} : { isMob: () => isMob })
  }
}

function withCreepy (entity: EntityLike, isCreepy: boolean | undefined): EntityLike {
  return { ...entity, isCreepy: () => isCreepy }
}

function hash (x: number, y: number, z: number): bigint {
  return BetterBlockPos.longHash(x, y, z)
}

describe('Avoidance', () => {
  it('coefficient() returns the coefficient inside the sphere and 1 outside', () => {
    const avoidance = new Avoidance(new BlockPos(10, 64, -5), 2.5, 3)
    expect(avoidance.coefficient(10, 64, -5)).toBe(2.5)
    expect(avoidance.coefficient(13, 64, -5)).toBe(2.5) // 3^2 == 9, on the boundary
    expect(avoidance.coefficient(11, 66, -3)).toBe(2.5) // 1 + 4 + 4 == 9
    expect(avoidance.coefficient(13, 65, -5)).toBe(1.0) // 9 + 1 > 9
    expect(avoidance.coefficient(13, 64, -6)).toBe(1.0)
    expect(avoidance.coefficient(14, 64, -5)).toBe(1.0)
  })

  it('supports the raw integer-coordinate constructor and a zero radius', () => {
    const intCtor = new Avoidance(10, 64, -5, 0.25, 3)
    const blockCtor = new Avoidance(new BlockPos(10, 64, -5), 0.25, 3)
    const points: [number, number, number][] = [[10, 64, -5], [11, 65, -5], [13, 64, -5], [13, 65, -5]]
    for (const [x, y, z] of points) {
      expect(intCtor.coefficient(x, y, z)).toBe(blockCtor.coefficient(x, y, z))
    }
    expect(intCtor.coefficient(11, 65, -5)).toBe(0.25)
    expect(intCtor.coefficient(13, 65, -5)).toBe(1.0)

    const zeroRadius = new Avoidance(new BlockPos(0, 0, 0), 2, 0)
    expect(zeroRadius.coefficient(0, 0, 0)).toBe(2)
    expect(zeroRadius.coefficient(1, 0, 0)).toBe(1.0)
  })

  it('applySpherical multiplies sphere cells from a 1.0 default and leaves outside cells untouched', () => {
    const map = new Map<bigint, number>()
    map.set(hash(10, 64, -5), 0.5)
    map.set(hash(10, 65, -5), 3)
    new Avoidance(new BlockPos(10, 64, -5), 2, 1).applySpherical(map)

    expect(map.size).toBe(7)
    expect(map.get(hash(10, 64, -5))).toBeCloseTo(1) // 0.5 * 2
    expect(map.get(hash(10, 65, -5))).toBeCloseTo(6) // 3 * 2
    const neighbours: [number, number, number][] = [
      [-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 0, -1], [0, 0, 1]
    ]
    for (const [dx, dy, dz] of neighbours) {
      expect(map.get(hash(10 + dx, 64 + dy, -5 + dz))).toBeCloseTo(2)
    }
    expect(map.has(hash(11, 65, -5))).toBe(false) // diagonal neighbours lie outside radius 1
  })

  it('applySpherical matches the radius-2 lattice sphere and stacks multiplicatively', () => {
    const map = new Map<bigint, number>()
    new Avoidance(0, 0, 0, 2, 2).applySpherical(map)
    expect(map.size).toBe(33)
    expect(map.get(hash(2, 0, 0))).toBeCloseTo(2)
    expect(map.get(hash(1, 1, 0))).toBeCloseTo(2)
    expect(map.get(hash(1, 1, 1))).toBeCloseTo(2) // 3 <= 4
    expect(map.has(hash(2, 1, 0))).toBe(false) // 5 > 4

    const stacked = new Map<bigint, number>()
    new Avoidance(0, 0, 0, 2, 2).applySpherical(stacked)
    new Avoidance(1, 0, 0, 3, 1).applySpherical(stacked)
    expect(stacked.get(hash(1, 0, 0))).toBeCloseTo(6) // both spheres
    expect(stacked.get(hash(0, 0, 0))).toBeCloseTo(6)
    expect(stacked.get(hash(2, 0, 0))).toBeCloseTo(6)
    expect(stacked.get(hash(0, 1, 0))).toBeCloseTo(2) // first sphere only
    expect(stacked.has(hash(3, 0, 0))).toBe(false)
  })

  it('create returns [] without touching the cached world or entities when avoidance is disabled', () => {
    const settings = new Settings() // avoidance defaults to false
    const calls: LocationsCall[] = []
    const ctx = new FakeCtxWithSettings(
      new BetterBlockPos(100, 64, -50),
      [entityAt(101, 64, -50, 'zombie', true)],
      fakeCachedWorld([new BlockPos(100, 64, -50)], calls),
      settings
    )
    expect(Avoidance.create(ctx)).toEqual([])
    expect(calls).toEqual([])
    expect(ctx.entitiesCalls).toBe(0)
  })

  it('create looks up spawner locations from the cached world with the upstream arguments', () => {
    const settings = new Settings()
    settings.avoidance.value = true
    settings.mobSpawnerAvoidanceCoefficient.value = 2.25
    settings.mobSpawnerAvoidanceRadius.value = 5
    settings.mobAvoidanceCoefficient.value = 1.0 // disables mob avoidance
    const calls: LocationsCall[] = []
    const locations = [new BlockPos(98, 60, -48), new BlockPos(130, 64, -50)]
    const ctx = new FakeCtxWithSettings(
      new BetterBlockPos(100, 64, -50),
      [entityAt(101, 64, -50, 'zombie', true)],
      fakeCachedWorld(locations, calls),
      settings
    )

    const avoidances = Avoidance.create(ctx)
    expect(calls).toEqual([{
      block: 'spawner',
      maximum: 1,
      centerX: 100,
      centerZ: -50,
      maxRegionDistanceSq: 2
    }])
    expect(ctx.entitiesCalls).toBe(0)
    expect(avoidances).toHaveLength(2)
    expect(avoidances[0]!.coefficient(98, 60, -48)).toBe(2.25)
    expect(avoidances[0]!.coefficient(103, 60, -48)).toBe(2.25) // radius 5 boundary
    expect(avoidances[0]!.coefficient(104, 60, -48)).toBe(1.0)
    expect(avoidances[1]!.coefficient(130, 64, -50)).toBe(2.25)
    expect(avoidances[1]!.coefficient(130, 69, -50)).toBe(2.25)
    expect(avoidances[1]!.coefficient(130, 70, -50)).toBe(1.0)
  })

  it('create finds spawners packed into the real cached world by the 1.21.4 spawner block name', () => {
    const dir = mkdtempSync(join(tmpdir(), 'baritone-p5-avoidance-'))
    try {
      const settings = new Settings()
      settings.avoidance.value = true
      settings.mobSpawnerAvoidanceCoefficient.value = 2
      settings.mobSpawnerAvoidanceRadius.value = 3
      settings.mobAvoidanceCoefficient.value = 1.0
      const world = new CachedWorld(dir, OVERWORLD, settings, { packer: new InlineChunkPacker(OVERWORLD, settings) })
      const height = worldHeight(OVERWORLD)
      const snapshot: ChunkSnapshot = {
        chunkX: 0,
        chunkZ: 0,
        minY: OVERWORLD.minY,
        height,
        states: new Uint16Array(height * 256).fill(BlockState.fromName('air').stateId)
      }
      // ChunkSnapshot index: ((y - minY) * 256) + (z * 16) + x; local (7, 4) at world y 60.
      snapshot.states[((60 - OVERWORLD.minY) * 256) + (4 * 16) + 7] = BlockState.fromName('spawner').stateId
      world.queueForPacking(snapshot)
      expect(world.getLocationsOf('spawner', 1, 0, 0, 2)).toEqual([new BlockPos(7, 60, 4)])

      const ctx = new FakeCtxWithSettings(new BetterBlockPos(5, 64, 2), [], world, settings)
      const avoidances = Avoidance.create(ctx)
      expect(avoidances).toHaveLength(1)
      expect(avoidances[0]!.coefficient(7, 60, 4)).toBe(2)
      expect(avoidances[0]!.coefficient(10, 60, 4)).toBe(2) // radius 3 boundary
      expect(avoidances[0]!.coefficient(11, 60, 4)).toBe(1.0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('create filters entities by isMobLike and keeps spiders, zombified piglins and endermen avoided', () => {
    const settings = new Settings()
    settings.avoidance.value = true
    settings.mobSpawnerAvoidanceCoefficient.value = 1.0 // skips spawner lookup
    settings.mobAvoidanceCoefficient.value = 1.75
    settings.mobAvoidanceRadius.value = 4
    const calls: LocationsCall[] = []
    const ctx = new FakeCtxWithSettings(
      new BetterBlockPos(0, 64, 0),
      [
        entityAt(10, 64, 0, 'zombie', true),
        entityAt(20, 64, 0, 'cow', true),
        entityAt(30, 64, 0, 'spider', true),
        entityAt(35, 64, 0, 'cave_spider', true),
        entityAt(40, 64, 0, 'zombified_piglin', true),
        entityAt(45, 64, 0, 'enderman', true),
        entityAt(50, 64, 0, 'Alex', false),
        entityAt(55, 64, 0, 'zombie', false), // adapter says not a mob (e.g. player name collision)
        entityAt(60, 64, 0, 'armor_stand', false),
        entityAt(65, 64, 0, 'zombie'), // no adapter classifier: registry-name fallback
        entityAt(70, 64, 0, 'item') // no adapter classifier, not a mob
      ],
      fakeCachedWorld([], calls),
      settings
    )

    const avoidances = Avoidance.create(ctx)
    expect(calls).toEqual([])
    expect(ctx.entitiesCalls).toBe(1)
    expect(avoidances).toHaveLength(7)

    const included = [10, 20, 30, 35, 40, 45, 65]
    for (let i = 0; i < included.length; i++) {
      const x = included[i]!
      expect(avoidances[i]!.coefficient(x, 64, 0)).toBe(1.75)
      expect(avoidances[i]!.coefficient(x + 4, 64, 0)).toBe(1.75)
      expect(avoidances[i]!.coefficient(x + 5, 64, 0)).toBe(1.0)
    }

    const map = new Map<bigint, number>()
    for (const avoid of avoidances) {
      avoid.applySpherical(map)
    }
    for (const x of [50, 55, 60, 70]) {
      expect(map.has(hash(x, 64, 0))).toBe(false)
    }
  })

  it('create filters endermen through isCreepy() and keeps them avoided when metadata is unknown', () => {
    const settings = new Settings()
    settings.avoidance.value = true
    settings.mobSpawnerAvoidanceCoefficient.value = 1.0
    settings.mobAvoidanceCoefficient.value = 1.5
    settings.mobAvoidanceRadius.value = 1
    const ctx = new FakeCtxWithSettings(
      new BetterBlockPos(0, 64, 0),
      [
        withCreepy(entityAt(10, 64, 0, 'enderman', true), false),
        withCreepy(entityAt(20, 64, 0, 'enderman', true), true),
        entityAt(30, 64, 0, 'enderman', true), // no isCreepy hook: conservative keep
        withCreepy(entityAt(40, 64, 0, 'enderman', true), undefined) // unknown state: conservative keep
      ],
      fakeCachedWorld([], []),
      settings
    )

    const avoidances = Avoidance.create(ctx)
    expect(avoidances).toHaveLength(3)
    expect(avoidances[0]!.coefficient(20, 64, 0)).toBe(1.5)
    expect(avoidances[1]!.coefficient(30, 64, 0)).toBe(1.5)
    expect(avoidances[2]!.coefficient(40, 64, 0)).toBe(1.5)
    const map = new Map<bigint, number>()
    for (const avoid of avoidances) {
      avoid.applySpherical(map)
    }
    expect(map.has(hash(10, 64, 0))).toBe(false)
    expect(map.get(hash(20, 64, 0))).toBeCloseTo(1.5)
    expect(map.get(hash(30, 64, 0))).toBeCloseTo(1.5)
    expect(map.get(hash(40, 64, 0))).toBeCloseTo(1.5)
  })

  it('create applies spawner avoidances before mob avoidances with their configured radii', () => {
    const settings = new Settings()
    settings.avoidance.value = true
    settings.mobSpawnerAvoidanceCoefficient.value = 2
    settings.mobSpawnerAvoidanceRadius.value = 2
    settings.mobAvoidanceCoefficient.value = 1.5
    settings.mobAvoidanceRadius.value = 1
    const ctx = new FakeCtxWithSettings(
      new BetterBlockPos(0, 64, 0),
      [entityAt(12, 64, 0, 'zombie', true)],
      fakeCachedWorld([new BlockPos(10, 64, 0)], []),
      settings
    )

    const avoidances = Avoidance.create(ctx)
    expect(avoidances).toHaveLength(2)
    expect(avoidances[0]!.coefficient(10, 64, 0)).toBe(2)
    expect(avoidances[0]!.coefficient(12, 64, 0)).toBe(2)
    expect(avoidances[0]!.coefficient(13, 64, 0)).toBe(1.0)
    expect(avoidances[1]!.coefficient(12, 64, 0)).toBe(1.5)
    expect(avoidances[1]!.coefficient(13, 64, 0)).toBe(1.5)
    expect(avoidances[1]!.coefficient(14, 64, 0)).toBe(1.0)

    const map = new Map<bigint, number>()
    for (const avoid of avoidances) {
      avoid.applySpherical(map)
    }
    expect(map.get(hash(9, 64, 0))).toBeCloseTo(2)
    expect(map.get(hash(11, 64, 0))).toBeCloseTo(3) // both spheres
    expect(map.get(hash(12, 64, 0))).toBeCloseTo(3)
    expect(map.get(hash(13, 64, 0))).toBeCloseTo(1.5)
    expect(map.has(hash(14, 64, 0))).toBe(false)
  })

  it('create resolves settings from ctx.settings(), explicit settings, or context.baritone.settings()', () => {
    const calls: LocationsCall[] = []
    const ctx = new FakeCtx(
      new BetterBlockPos(0, 64, 0),
      [entityAt(1, 64, 0, 'zombie', true)],
      fakeCachedWorld([], calls)
    )
    expect(() => Avoidance.create(ctx)).toThrow(/settings/)
    expect(calls).toEqual([])

    const settings = new Settings()
    settings.avoidance.value = true
    settings.mobSpawnerAvoidanceCoefficient.value = 1.0
    settings.mobAvoidanceCoefficient.value = 1.5
    const explicit = Avoidance.create(ctx, settings)
    expect(explicit).toHaveLength(1)
    expect(explicit[0]!.coefficient(1, 64, 0)).toBe(1.5)

    const fallback = Avoidance.create(ctx, undefined, { baritone: { settings: () => settings } })
    expect(fallback).toHaveLength(1)
    expect(fallback[0]!.coefficient(1, 64, 0)).toBe(1.5)
  })
})

describe('isMobLike', () => {
  it('prefers the adapter classifier over the entity name and falls back when it returns undefined', () => {
    expect(isMobLike(entityAt(0, 0, 0, 'Alex', true))).toBe(true)
    expect(isMobLike(entityAt(0, 0, 0, 'zombie', false))).toBe(false)
    expect(isMobLike({ ...entityAt(0, 0, 0, 'zombie'), isMob: () => undefined })).toBe(true)
    expect(isMobLike({ ...entityAt(0, 0, 0, 'Alex'), isMob: () => undefined })).toBe(false)
  })

  it('falls back to the 1.21.4 entity category by name when the adapter has no classifier', () => {
    expect(isMobLike(entityAt(0, 0, 0, 'zombie'))).toBe(true)
    expect(isMobLike(entityAt(0, 0, 0, 'cow'))).toBe(true)
    expect(isMobLike(entityAt(0, 0, 0, 'spider'))).toBe(true)
    expect(isMobLike(entityAt(0, 0, 0, 'enderman'))).toBe(true)
    expect(isMobLike(entityAt(0, 0, 0, 'minecraft:zombified_piglin'))).toBe(true)
    expect(isMobLike(entityAt(0, 0, 0, 'armor_stand'))).toBe(false)
    expect(isMobLike(entityAt(0, 0, 0, 'item'))).toBe(false)
    expect(isMobLike(entityAt(0, 0, 0, 'player'))).toBe(false)
    expect(isMobLike(entityAt(0, 0, 0, 'Alex'))).toBe(false)
  })
})
