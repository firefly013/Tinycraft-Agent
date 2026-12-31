import { describe, expect, it } from 'vitest'
import { Vec3 } from 'vec3'
import { InventoryPauserProcess } from '../../src/process/InventoryPauserProcess'
import { Settings } from '../../src/api/Settings'
import { PathingCommandType } from '../../src/api/process/PathingCommandType'
import { IPlayerContext } from '../../src/api/utils/IPlayerContext'
import { BetterBlockPos } from '../../src/api/utils/BetterBlockPos'
import type { IBaritone } from '../../src/api/IBaritone'
import type { PlayerLike } from '../../src/api/utils/PlayerLike'
import type { IPlayerController } from '../../src/api/utils/IPlayerController'
import type { WorldLike } from '../../src/api/utils/WorldLike'
import type { IWorldData } from '../../src/api/cache/IWorldData'
import type { HitResult } from '../../src/api/utils/HitResult'
import type { EntityLike } from '../../src/api/utils/EntityLike'

function makePauser (opts: { player?: PlayerLike | null; world?: WorldLike | null; delta?: Vec3 } = {}) {
  const settings = new Settings()
  const delta = opts.delta ?? new Vec3(0, 0, 0)
  const player = opts.player === undefined
    ? ({
        getDeltaMovement: () => delta,
        position: () => new Vec3(0.5, 5, 0.5)
      } as unknown as PlayerLike)
    : opts.player
  const world = opts.world === undefined ? ({} as WorldLike) : opts.world
  class Ctx extends IPlayerContext {
    player (): PlayerLike { return player as PlayerLike }
    playerController (): IPlayerController { return {} as IPlayerController }
    world (): WorldLike { return world as WorldLike }
    worldData (): IWorldData { return {} as IWorldData }
    objectMouseOver (): HitResult | null { return null }
    viewerPos (): BetterBlockPos { return new BetterBlockPos(0, 5, 0) }
    entities (): Iterable<EntityLike> { return [] }
  }
  const ctx = new Ctx()
  const baritone = {
    settings: () => settings,
    getPlayerContext: () => ctx,
    logDirect: () => {},
    logNotification: () => {},
    logDebug: () => {}
  } as unknown as IBaritone
  const process = new InventoryPauserProcess(baritone)
  return { process, delta, settings }
}

describe('InventoryPauserProcess', () => {
  it('reports upstream metadata and active state', () => {
    const { process } = makePauser()
    expect(process.isActive()).toBe(true)
    expect(process.isTemporary()).toBe(true)
    expect(process.priority()).toBe(5.1)
    expect(process.displayName()).toBe('inventory pauser')

    const noPlayer = makePauser({ player: null })
    expect(noPlayer.process.isActive()).toBe(false)
    const noWorld = makePauser({ world: null })
    expect(noWorld.process.isActive()).toBe(false)
  })

  it('DEFERs when no pause was requested and resets stationary ticks', () => {
    const { process } = makePauser()
    const cmd = process.onTick(false, true)!
    expect(cmd.commandType).toBe(PathingCommandType.DEFER)
    expect(cmd.goal).toBeNull()
    // request + stationary pause ticks build up ticksOfStationary
    process.stationaryForInventoryMove()
    expect(process.onTick(false, true)!.commandType).toBe(PathingCommandType.REQUEST_PAUSE) // ticks = 1
    process.stationaryForInventoryMove()
    expect(process.onTick(false, true)!.commandType).toBe(PathingCommandType.REQUEST_PAUSE) // ticks = 2
    expect(process.stationaryForInventoryMove()).toBe(true) // pause requested for the next tick
    expect(process.onTick(false, true)!.commandType).toBe(PathingCommandType.REQUEST_PAUSE) // ticks = 3
    // a tick without a pause request resets the stationary count
    expect(process.onTick(false, true)!.commandType).toBe(PathingCommandType.DEFER)
    process.stationaryForInventoryMove()
    expect(process.onTick(false, true)!.commandType).toBe(PathingCommandType.REQUEST_PAUSE) // ticks = 1
    expect(process.stationaryForInventoryMove()).toBe(false) // ticks = 1, not yet > 1
    expect(process.onTick(false, true)!.commandType).toBe(PathingCommandType.REQUEST_PAUSE) // ticks = 2
    expect(process.stationaryForInventoryMove()).toBe(true)
  })

  it('requires safeToCancelLastTick and more than one stationary tick', () => {
    const { process } = makePauser()
    process.onTick(false, true)
    process.stationaryForInventoryMove()
    expect(process.onTick(false, true)!.commandType).toBe(PathingCommandType.REQUEST_PAUSE) // ticks = 1
    process.stationaryForInventoryMove()
    expect(process.onTick(false, true)!.commandType).toBe(PathingCommandType.REQUEST_PAUSE) // ticks = 2
    // unsafe tick still increments stationary ticks but marks unsafe
    process.stationaryForInventoryMove()
    expect(process.onTick(false, false)!.commandType).toBe(PathingCommandType.REQUEST_PAUSE) // ticks = 3
    expect(process.stationaryForInventoryMove()).toBe(false)
    // next safe tick: ticks remain > 1 and safe is true again
    expect(process.onTick(false, true)!.commandType).toBe(PathingCommandType.REQUEST_PAUSE) // ticks = 4
    expect(process.stationaryForInventoryMove()).toBe(true)
  })

  it('treats motion under 0.00001 horizontal speed as stationary and ignores vertical motion', () => {
    const { process, delta } = makePauser()
    process.onTick(false, true) // DEFER, safe=true
    process.stationaryForInventoryMove()
    delta.x = 0.00001
    expect(process.onTick(false, true)!.commandType).toBe(PathingCommandType.REQUEST_PAUSE) // not stationary
    process.stationaryForInventoryMove()
    expect(process.onTick(false, true)!.commandType).toBe(PathingCommandType.REQUEST_PAUSE)
    process.stationaryForInventoryMove()
    expect(process.stationaryForInventoryMove()).toBe(false) // ticks stayed 0

    const vertical = makePauser({ delta: new Vec3(0, 5, 0) })
    vertical.process.onTick(false, true)
    vertical.process.stationaryForInventoryMove()
    vertical.process.onTick(false, true) // ticks = 1
    vertical.process.stationaryForInventoryMove()
    vertical.process.onTick(false, true) // ticks = 2
    expect(vertical.process.stationaryForInventoryMove()).toBe(true)
  })

  it('onLostControl is a no-op', () => {
    const { process } = makePauser()
    expect(() => process.onLostControl()).not.toThrow()
  })
})
