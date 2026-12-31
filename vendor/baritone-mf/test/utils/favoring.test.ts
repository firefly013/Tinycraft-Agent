import { describe, expect, it } from 'vitest'
import { Favoring } from '../../src/utils/pathing/Favoring'
import { MutableMoveResult } from '../../src/utils/pathing/MutableMoveResult'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { IPath } from '../../src/api/pathing/calc/IPath'
import { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import { Settings } from '../../src/api/Settings'
import type { IMovement } from '../../src/api/pathing/movement/IMovement'
import type { EntityLike } from '../../src/api/utils/EntityLike'
import type { PlayerLike } from '../../src/api/utils/PlayerLike'
import type { WorldLike } from '../../src/api/utils/WorldLike'
import type { IPlayerController } from '../../src/api/utils/IPlayerController'
import type { IWorldData } from '../../src/api/cache/IWorldData'
import type { ICachedWorld } from '../../src/api/cache/ICachedWorld'
import type { HitResult } from '../../src/api/utils/HitResult'
import { COST_INF } from '../../src/api/pathing/movement/ActionCosts'

class FakePath extends IPath {
  constructor (private readonly pos: BetterBlockPos[]) {
    super()
  }

  movements (): IMovement[] {
    return []
  }

  positions (): BetterBlockPos[] {
    return this.pos
  }

  getGoal (): never {
    throw new Error('unused')
  }

  getNumNodesConsidered (): number {
    return 0
  }
}

describe('Favoring', () => {
  it('gives every previous path position the backtrack coefficient', () => {
    const positions = [new BetterBlockPos(1, 2, 3), new BetterBlockPos(4, 5, 6)]
    const favoring = new Favoring(new FakePath(positions), { backtrackCostFavoringCoefficient: 0.5 })
    expect(favoring.isEmpty()).toBe(false)
    expect(favoring.calculate(BetterBlockPos.longHash(positions[0]!))).toBe(0.5)
    expect(favoring.calculate(BetterBlockPos.longHash(positions[1]!))).toBe(0.5)
    expect(favoring.calculate(BetterBlockPos.longHash(0, 0, 0))).toBe(1.0)
  })

  it('is empty when the coefficient is 1', () => {
    const previous = new FakePath([new BetterBlockPos(1, 2, 3)])
    const favoring = new Favoring(previous, { backtrackCostFavoringCoefficient: 1 })
    expect(favoring.isEmpty()).toBe(true)
    expect(favoring.calculate(BetterBlockPos.longHash(1, 2, 3))).toBe(1.0)
  })

  it('is empty when there is no previous path', () => {
    const favoring = new Favoring(null, { backtrackCostFavoringCoefficient: 0.25 })
    expect(favoring.isEmpty()).toBe(true)
    expect(favoring.calculate(BetterBlockPos.longHash(0, 0, 0))).toBe(1.0)
  })

  it('uses defaultReturnValue 1.0 for missing keys', () => {
    const favoring = new Favoring(new FakePath([new BetterBlockPos(7, 8, 9)]), { backtrackCostFavoringCoefficient: 2 })
    expect(favoring.calculate(BetterBlockPos.longHash(7, 8, 9))).toBe(2)
    expect(favoring.calculate(BetterBlockPos.longHash(9, 8, 7))).toBe(1.0)
  })
})

class FakeCtx extends IPlayerContext {
  entitiesCalls = 0

  constructor (
    private readonly feetPos: BetterBlockPos,
    private readonly entityList: EntityLike[],
    private readonly cachedWorld: ICachedWorld
  ) {
    super()
  }

  player (): PlayerLike { throw new Error('unused') }
  playerController (): IPlayerController { throw new Error('unused') }
  world (): WorldLike { throw new Error('unused') }

  worldData (): IWorldData {
    const cachedWorld = this.cachedWorld
    return { getCachedWorld: () => cachedWorld } as unknown as IWorldData
  }

  objectMouseOver (): HitResult | null { return null }
  viewerPos (): BetterBlockPos { return this.feetPos }
  override playerFeet (): BetterBlockPos { return this.feetPos }

  entities (): Iterable<EntityLike> {
    this.entitiesCalls++
    return this.entityList
  }
}

class FakeCtxWithSettings extends FakeCtx {
  constructor (
    feetPos: BetterBlockPos,
    entityList: EntityLike[],
    cachedWorld: ICachedWorld,
    private readonly settingsValue: Settings
  ) {
    super(feetPos, entityList, cachedWorld)
  }

  settings (): Settings { return this.settingsValue }
}

function fakeCachedWorld (locations: BlockPos[] = [], onLookup?: () => void): ICachedWorld {
  return {
    getRegion: () => null,
    queueForPacking: () => {},
    isCached: () => false,
    getLocationsOf: () => {
      onLookup?.()
      return locations
    },
    reloadAllFromDisk: () => {},
    save: () => {}
  }
}

function entityAt (x: number, y: number, z: number, name: string, isMob: boolean): EntityLike {
  return {
    getName: () => name,
    blockPosition: () => new BlockPos(x, y, z),
    isMob: () => isMob
  } as unknown as EntityLike
}

function hash (x: number, y: number, z: number): bigint {
  return BetterBlockPos.longHash(x, y, z)
}

describe('Favoring avoidance wiring', () => {
  it('applies Avoidance.create(ctx) spheres on top of previous-path backtrack favorings', () => {
    const settings = new Settings()
    settings.avoidance.value = true
    settings.mobSpawnerAvoidanceCoefficient.value = 2
    settings.mobSpawnerAvoidanceRadius.value = 4
    settings.mobAvoidanceCoefficient.value = 1.5
    settings.mobAvoidanceRadius.value = 2
    const logs: string[] = []
    const ctx = new FakeCtxWithSettings(
      new BetterBlockPos(0, 64, 0),
      [entityAt(0, 64, 8, 'zombie', true), entityAt(50, 64, 0, 'Alex', false)],
      fakeCachedWorld([new BlockPos(5, 64, 0)]),
      settings
    )
    const previous = new FakePath([
      new BetterBlockPos(5, 64, 0),
      new BetterBlockPos(0, 64, 8),
      new BetterBlockPos(0, 64, 0)
    ])
    const favoring = new Favoring(ctx, previous, {
      backtrackCostFavoringCoefficient: 0.5,
      baritone: { logDebug: (message: string) => { logs.push(message) } }
    })

    expect(favoring.isEmpty()).toBe(false)
    // overlap of previous-path backtrack (0.5) with spawner (2) / mob (1.5)
    expect(favoring.calculate(hash(5, 64, 0))).toBeCloseTo(1.0)
    expect(favoring.calculate(hash(0, 64, 8))).toBeCloseTo(0.75)
    expect(favoring.calculate(hash(0, 64, 0))).toBeCloseTo(0.5)
    // avoidance-only cells
    expect(favoring.calculate(hash(4, 64, 0))).toBeCloseTo(2.0)
    expect(favoring.calculate(hash(0, 64, 7))).toBeCloseTo(1.5)
    // outside all spheres
    expect(favoring.calculate(hash(20, 64, 0))).toBe(1.0)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(/^Favoring size: \d+$/)
  })

  it('uses ctx.settings() by default and lets an explicit settings argument override it', () => {
    const ctxSettings = new Settings() // avoidance false
    const ctx = new FakeCtxWithSettings(
      new BetterBlockPos(0, 64, 0),
      [entityAt(0, 64, 0, 'zombie', true)],
      fakeCachedWorld(),
      ctxSettings
    )
    const explicit = new Settings()
    explicit.avoidance.value = true
    explicit.mobSpawnerAvoidanceCoefficient.value = 1.0
    explicit.mobAvoidanceCoefficient.value = 1.5
    explicit.mobAvoidanceRadius.value = 1
    const context = { backtrackCostFavoringCoefficient: 1 }

    expect(new Favoring(ctx, null, context).isEmpty()).toBe(true)
    const favoring = new Favoring(ctx, null, context, explicit)
    expect(favoring.calculate(hash(0, 64, 0))).toBeCloseTo(1.5)
    expect(favoring.calculate(hash(1, 64, 0))).toBeCloseTo(1.5)
    expect(favoring.calculate(hash(2, 64, 0))).toBe(1.0)
  })

  it('falls back to CalculationContext.baritone.settings() when ctx has no settings()', () => {
    const settings = new Settings()
    settings.avoidance.value = true
    settings.mobSpawnerAvoidanceCoefficient.value = 1.0
    settings.mobAvoidanceCoefficient.value = 2
    settings.mobAvoidanceRadius.value = 1
    const logs: string[] = []
    const ctx = new FakeCtx(
      new BetterBlockPos(0, 64, 0),
      [entityAt(0, 64, 0, 'zombie', true)],
      fakeCachedWorld()
    )
    const calculationContext = {
      backtrackCostFavoringCoefficient: 0.5,
      baritone: {
        settings: () => settings,
        logDebug: (message: string) => { logs.push(message) }
      }
    }

    const favoring = new Favoring(ctx, null, calculationContext)
    expect(favoring.calculate(hash(0, 64, 0))).toBeCloseTo(2)
    expect(favoring.calculate(hash(1, 64, 0))).toBeCloseTo(2)
    expect(favoring.calculate(hash(2, 64, 0))).toBe(1.0)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(/^Favoring size: \d+$/)
  })

  it('throws when settings are unavailable from ctx and no settings argument is given', () => {
    const ctx = new FakeCtx(new BetterBlockPos(0, 64, 0), [], fakeCachedWorld())
    expect(() => new Favoring(ctx, null, { backtrackCostFavoringCoefficient: 0.5 }))
      .toThrow(/settings/)

    const settings = new Settings()
    settings.avoidance.value = true
    settings.mobSpawnerAvoidanceCoefficient.value = 1.0
    settings.mobAvoidanceCoefficient.value = 2
    settings.mobAvoidanceRadius.value = 1
    const favoring = new Favoring(ctx, null, { backtrackCostFavoringCoefficient: 0.5 }, settings)
    expect(favoring.isEmpty()).toBe(true)
  })
})

describe('MutableMoveResult', () => {
  it('starts reset with zeros and COST_INF', () => {
    const result = new MutableMoveResult()
    expect(result.x).toBe(0)
    expect(result.y).toBe(0)
    expect(result.z).toBe(0)
    expect(result.cost).toBe(COST_INF)
  })

  it('resets mutated fields back to the initial values', () => {
    const result = new MutableMoveResult()
    result.x = 10
    result.y = -20
    result.z = 30
    result.cost = 1.5
    result.reset()
    expect(result.x).toBe(0)
    expect(result.y).toBe(0)
    expect(result.z).toBe(0)
    expect(result.cost).toBe(COST_INF)
  })
})
