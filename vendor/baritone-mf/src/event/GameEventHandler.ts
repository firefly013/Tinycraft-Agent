// Ported from Baritone (LGPL-3.0): src/main/java/baritone/event/GameEventHandler.java

import type { IEventBus } from '../api/event/listener/IEventBus'
import type { IGameEventListener } from '../api/event/listener/IGameEventListener'
import { EventState } from '../api/event/events/type/EventState'
import { TickEvent, TickType } from '../api/event/events/TickEvent'
import type { PlayerUpdateEvent } from '../api/event/events/PlayerUpdateEvent'
import { ChunkEvent } from '../api/event/events/ChunkEvent'
import type { BlockChangeEvent } from '../api/event/events/BlockChangeEvent'
import { WorldEvent } from '../api/event/events/WorldEvent'
import type { ChatEvent } from '../api/event/events/ChatEvent'
import type { PathEvent } from '../api/event/events/PathEvent'
import type { BlockInteractEvent } from '../api/event/events/BlockInteractEvent'
import type { RotationMoveEvent } from '../api/event/events/RotationMoveEvent'
import type { SprintStateEvent } from '../api/event/events/SprintStateEvent'
import type { PacketEvent } from '../api/event/events/PacketEvent'
import type { IBaritone } from '../api/IBaritone'
import { BlockStateInterface } from '../utils/BlockStateInterface'
import { CachedChunk } from '../cache/CachedChunk'
import type { WorldProvider, InitWorldOptions } from '../cache/WorldProvider'
import type { ChunkSnapshot } from '../utils/WorldView'

/**
 * Extra Level methods used by onChunkEvent (upstream Level#getChunkSource/getChunk).
 * MineflayerWorldView exposes them; other WorldLike implementations must too once chunk events flow.
 */
export interface LevelChunkAccess {
  getChunkSource(): { getChunk(x: number, z: number, unused: null, load: false): ChunkSnapshot | null }
  getChunk(x: number, z: number): ChunkSnapshot | null
}

/**
 * @author Brady
 * @since 7/31/2018
 */
export class GameEventHandler implements IEventBus {
  private readonly baritone: IBaritone

  private readonly listeners: IGameEventListener[] = []

  constructor(baritone: IBaritone) {
    this.baritone = baritone
  }

  onTick(event: TickEvent): void {
    if (event.getType() === TickType.IN) {
      try {
        const ctx = this.baritone.getPlayerContext()
        const world = ctx.world()
        this.baritone.bsi = new BlockStateInterface(world, ctx.worldData(), {
          useTheRealWorld: !this.baritone.settings().pathThroughCachedOnly.value,
          worldBorder: world.getWorldBorder?.()
        })
      } catch (ex) {
        console.error(ex)
        this.baritone.bsi = null
      }
    } else {
      this.baritone.bsi = null
    }
    this.dispatch((listener) => listener.onTick?.(event))
  }

  onPostTick(event: TickEvent): void {
    this.dispatch((listener) => listener.onPostTick?.(event))
  }

  onPlayerUpdate(event: PlayerUpdateEvent): void {
    this.dispatch((listener) => listener.onPlayerUpdate?.(event))
  }

  onSendChatMessage(event: ChatEvent): void {
    this.dispatch((listener) => listener.onSendChatMessage?.(event))
  }

  /**
   * @param chunkSnapshot pre-captured snapshot for post-populate/unload events, so the
   *   mineflayer chunk adapter can capture the column once and share it with the path worker.
   *   When omitted the world is read directly (upstream world.getChunk).
   */
  onChunkEvent(event: ChunkEvent, chunkSnapshot?: ChunkSnapshot | null): void {
    const state = event.getState()
    const type = event.getType()

    const world = this.baritone.getPlayerContext().world() as unknown as LevelChunkAccess

    // Whenever the server sends us to another dimension, chunks are unloaded
    // technically after the new world has been loaded, so we perform a check
    // to make sure the chunk being unloaded is already loaded. In the mineflayer
    // adapter prismarine-world deletes the column before emitting chunkColumnUnload, so the
    // adapter hands us the last tracked snapshot instead of a live column.
    const isPreUnload =
      state === EventState.PRE &&
      type === ChunkEvent.Type.UNLOAD &&
      (
        (chunkSnapshot !== undefined && chunkSnapshot !== null) ||
        world.getChunkSource().getChunk(event.getX(), event.getZ(), null, false) !== null
      )

    if (event.isPostPopulate() || isPreUnload) {
      this.baritone.getWorldProvider().ifWorldLoaded((worldData) => {
        const chunk = chunkSnapshot ?? world.getChunk(event.getX(), event.getZ())
        if (chunk !== null) {
          worldData.getCachedWorld().queueForPacking(chunk)
        }
      })
    }

    this.dispatch((listener) => listener.onChunkEvent?.(event))
  }

  onBlockChange(event: BlockChangeEvent): void {
    if (this.baritone.settings().repackOnAnyBlockChange.value) {
      const keepingTrackOf = event
        .getBlocks()
        .map((pair) => pair.second())
        .map((blockState) => blockState.getBlock())
        .some((block) => CachedChunk.BLOCKS_TO_KEEP_TRACK_OF.has(block))

      if (keepingTrackOf) {
        this.baritone.getWorldProvider().ifWorldLoaded((worldData) => {
          const world = this.baritone.getPlayerContext().world() as unknown as LevelChunkAccess
          const pos = event.getChunkPos()
          const chunk = world.getChunk(pos.x, pos.z)
          if (chunk !== null) {
            worldData.getCachedWorld().queueForPacking(chunk)
          }
        })
      }
    }

    this.dispatch((listener) => listener.onBlockChange?.(event))
  }

  onWorldEvent(event: WorldEvent): void {
    const cache = this.baritone.getWorldProvider() as WorldProvider

    if (event.getState() === EventState.POST) {
      cache.closeWorld()
      const world = event.getWorld() as InitWorldOptions | null | undefined
      if (world !== null && world !== undefined) {
        cache.initWorld(world)
      }
    }

    this.dispatch((listener) => listener.onWorldEvent?.(event))
  }

  onSendPacket(event: PacketEvent): void {
    this.dispatch((listener) => listener.onSendPacket?.(event))
  }

  onReceivePacket(event: PacketEvent): void {
    this.dispatch((listener) => listener.onReceivePacket?.(event))
  }

  onPlayerRotationMove(event: RotationMoveEvent): void {
    this.dispatch((listener) => listener.onPlayerRotationMove?.(event))
  }

  onPlayerSprintState(event: SprintStateEvent): void {
    this.dispatch((listener) => listener.onPlayerSprintState?.(event))
  }

  onBlockInteract(event: BlockInteractEvent): void {
    this.dispatch((listener) => listener.onBlockInteract?.(event))
  }

  onPlayerDeath(): void {
    this.dispatch((listener) => listener.onPlayerDeath?.())
  }

  onPathEvent(event: PathEvent): void {
    this.dispatch((listener) => listener.onPathEvent?.(event))
  }

  registerEventListener(listener: IGameEventListener): void {
    this.listeners.push(listener)
  }

  // CopyOnWriteArrayList semantics: listeners registered during a dispatch do not receive
  // the event currently being dispatched.
  private dispatch(action: (listener: IGameEventListener) => void): void {
    for (const listener of this.listeners.slice()) {
      action(listener)
    }
  }
}
