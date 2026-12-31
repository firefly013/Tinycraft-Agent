import { describe, expect, it } from 'vitest'
import { WaypointBehavior } from '../../src/behavior/WaypointBehavior'
import { BlockInteractEvent, BlockInteractEventType } from '../../src/api/event/events/BlockInteractEvent'
import { BlockPos } from '../../src/api/utils/BlockPos'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import { Direction } from '../../src/api/utils/Direction'
import { BlockState } from '../../src/utils/BlockState'
import { Settings } from '../../src/api/Settings'
import { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import { WaypointTag, type IWaypoint } from '../../src/api/cache/IWaypoint'
import type { IWaypointCollection } from '../../src/api/cache/IWaypointCollection'
import type { IBaritone } from '../../src/api/IBaritone'
import type { WorldLike } from '../../src/api/utils/WorldLike'
import type { PlayerLike } from '../../src/api/utils/PlayerLike'
import type { IPlayerController } from '../../src/api/utils/IPlayerController'
import type { IWorldData } from '../../src/api/cache/IWorldData'
import type { HitResult } from '../../src/api/utils/HitResult'
import type { EntityLike } from '../../src/api/utils/EntityLike'

const BED = BlockState.fromName('red_bed', { part: 'foot', facing: 'north' })

function setup () {
  const settings = new Settings()
  const added: IWaypoint[] = []
  const waypoints: IWaypointCollection = {
    addWaypoint: (w: IWaypoint) => { added.push(w) },
    removeWaypoint: () => {},
    getMostRecentByTag: () => null,
    getByTag: (tag) => new Set(added.filter(w => w.getTag() === tag)),
    getAllWaypoints: () => new Set(added)
  }
  const worldData = {
    getCachedWorld: () => ({}) as never,
    getWaypoints: () => waypoints
  } as unknown as IWorldData
  const world = {
    getState: (x: number, y: number, z: number) => (x === 5 && y === 64 && z === 5 ? BED : BlockState.fromName('air')),
    getBlockState: () => BlockState.fromName('air'),
    minY: -64,
    height: 384,
    hasChunk: () => true,
    getMinY: () => -64,
    getMaxY: () => 319,
    getHeight: () => 384,
    isLoaded: () => true,
    clip: () => ({ getType: () => 'MISS' }) as unknown as HitResult
  } as unknown as WorldLike
  const player = { position: () => ({ x: 5.5, y: 64, z: 5.5 }) } as unknown as PlayerLike
  class Ctx extends IPlayerContext {
    player (): PlayerLike { return player }
    playerController (): IPlayerController { return {} as IPlayerController }
    world (): WorldLike { return world }
    worldData (): IWorldData { return worldData }
    objectMouseOver (): HitResult | null { return null }
    viewerPos (): BetterBlockPos { return new BetterBlockPos(5, 64, 5) }
    entities (): Iterable<EntityLike> { return [] }
  }
  const ctx = new Ctx()
  const logs: string[] = []
  const baritone = {
    settings: () => settings,
    getPlayerContext: () => ctx,
    getWorldProvider: () => ({ getCurrentWorld: () => worldData }),
    logDirect: (m: string) => logs.push(m),
    logNotification: () => {},
    logDebug: () => {}
  } as unknown as IBaritone
  const behavior = new WaypointBehavior(baritone)
  return { behavior, settings, added, logs }
}

describe('WaypointBehavior', () => {
  it('saves a bed waypoint at the head block when using a bed', () => {
    const { behavior, added } = setup()
    behavior.onBlockInteract(new BlockInteractEvent(new BlockPos(5, 64, 5), BlockInteractEventType.USE))
    expect(added).toHaveLength(1)
    expect(added[0]!.getTag()).toBe(WaypointTag.BED)
    expect(added[0]!.getName()).toBe('bed')
    expect(added[0]!.getLocation().equals(new BetterBlockPos(5, 64, 4))).toBe(true)
    void Direction.NORTH
  })

  it('does not duplicate an existing bed waypoint', () => {
    const { behavior, added } = setup()
    const event = new BlockInteractEvent(new BlockPos(5, 64, 5), BlockInteractEventType.USE)
    behavior.onBlockInteract(event)
    behavior.onBlockInteract(event)
    expect(added).toHaveLength(1)
  })

  it('ignores START_BREAK interactions and the setting disables bed waypoints', () => {
    const a = setup()
    a.behavior.onBlockInteract(new BlockInteractEvent(new BlockPos(5, 64, 5), BlockInteractEventType.START_BREAK))
    expect(a.added).toHaveLength(0)
    const b = setup()
    b.settings.doBedWaypoints.value = false
    b.behavior.onBlockInteract(new BlockInteractEvent(new BlockPos(5, 64, 5), BlockInteractEventType.USE))
    expect(b.added).toHaveLength(0)
  })

  it('saves a death waypoint at the player feet and logs it', () => {
    const { behavior, added, logs } = setup()
    behavior.onPlayerDeath()
    expect(added).toHaveLength(1)
    expect(added[0]!.getTag()).toBe(WaypointTag.DEATH)
    expect(added[0]!.getLocation().equals(new BetterBlockPos(5, 64, 5))).toBe(true)
    expect(logs).toContain('Death position saved.')
  })

  it('respects doDeathWaypoints', () => {
    const { behavior, settings, added } = setup()
    settings.doDeathWaypoints.value = false
    behavior.onPlayerDeath()
    expect(added).toHaveLength(0)
  })
})
