// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/event/listener/AbstractGameEventListener.java

import type { TickEvent } from '../events/TickEvent'
import type { PlayerUpdateEvent } from '../events/PlayerUpdateEvent'
import type { ChatEvent } from '../events/ChatEvent'
import type { ChunkEvent } from '../events/ChunkEvent'
import type { BlockChangeEvent } from '../events/BlockChangeEvent'
import type { WorldEvent } from '../events/WorldEvent'
import type { PacketEvent } from '../events/PacketEvent'
import type { RotationMoveEvent } from '../events/RotationMoveEvent'
import type { SprintStateEvent } from '../events/SprintStateEvent'
import type { BlockInteractEvent } from '../events/BlockInteractEvent'
import type { PathEvent } from '../events/PathEvent'
import type { IGameEventListener } from './IGameEventListener'

/**
 * An implementation of {@link IGameEventListener} that has all methods
 * overridden with empty bodies, allowing inheritors of this class to choose
 * which events they would like to listen in on.
 *
 * @author Brady
 * @see IGameEventListener
 * @since 8/1/2018
 */
export abstract class AbstractGameEventListener implements IGameEventListener {
  onTick(_event: TickEvent): void {}

  onPostTick(_event: TickEvent): void {}

  onPlayerUpdate(_event: PlayerUpdateEvent): void {}

  onSendChatMessage(_event: ChatEvent): void {}

  onChunkEvent(_event: ChunkEvent): void {}

  onBlockChange(_event: BlockChangeEvent): void {}

  onWorldEvent(_event: WorldEvent): void {}

  onSendPacket(_event: PacketEvent): void {}

  onReceivePacket(_event: PacketEvent): void {}

  onPlayerRotationMove(_event: RotationMoveEvent): void {}

  onPlayerSprintState(_event: SprintStateEvent): void {}

  onBlockInteract(_event: BlockInteractEvent): void {}

  onPlayerDeath(): void {}

  onPathEvent(_event: PathEvent): void {}
}
