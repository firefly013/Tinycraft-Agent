// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/event/listener/IGameEventListener.java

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

/**
 * @author Brady
 * @since 7/31/2018
 */
export interface IGameEventListener {
  /** Run once per game tick before screen input is handled. */
  onTick?(event: TickEvent): void

  /** Run once per game tick after the tick is completed */
  onPostTick?(event: TickEvent): void

  /** Run once per game tick from before and after the player rotation is sent to the server. */
  onPlayerUpdate?(event: PlayerUpdateEvent): void

  /** Runs whenever the client player sends a message to the server. */
  onSendChatMessage?(event: ChatEvent): void

  /** Runs before and after whenever a chunk is either loaded, unloaded, or populated. */
  onChunkEvent?(event: ChunkEvent): void

  /** Runs after a single or multi block change packet is received and processed. */
  onBlockChange?(event: BlockChangeEvent): void

  /** Runs before and after whenever a new world is loaded */
  onWorldEvent?(event: WorldEvent): void

  /** Runs before an outbound packet is sent */
  onSendPacket?(event: PacketEvent): void

  /** Runs before an inbound packet is processed */
  onReceivePacket?(event: PacketEvent): void

  /** Run once per game tick from before and after the player's moveRelative method is called and before and after the player jumps. */
  onPlayerRotationMove?(event: RotationMoveEvent): void

  /** Called whenever the sprint keybind state is checked */
  onPlayerSprintState?(event: SprintStateEvent): void

  /** Called when the local player interacts with a block, whether it is breaking or opening/placing. */
  onBlockInteract?(event: BlockInteractEvent): void

  /** Called when the local player dies */
  onPlayerDeath?(): void

  /** When the pathfinder's state changes */
  onPathEvent?(event: PathEvent): void
}
