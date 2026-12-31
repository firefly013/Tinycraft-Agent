// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/NetherPathfinderContext.java
// Worker entry for NetherPathfinder: all heavy terrain generation, region IO and A* searches run
// here off the main thread. Messages are processed serially by the worker's event loop, so world
// updates posted while a search is running are queued until that search returns (snapshot
// semantics); cancellation goes through the shared cancelBuffer flag.

import { parentPort, workerData } from 'node:worker_threads'
import { Dimension, NetherPathfinder } from './pathfinder/NetherPathfinder'
import type {
  ElytraWorkerInitData,
  ElytraWorkerToMainMessage,
  MainToElytraWorkerMessage
} from './elytraProtocol'

export interface ElytraWorkerState {
  readonly pathfinder: NetherPathfinder
  readonly minY: number
  post: (message: ElytraWorkerToMainMessage) => void
}

export function createElytraWorkerState (
  init: Omit<ElytraWorkerInitData, 'cancelBuffer'> & { cancelBuffer?: SharedArrayBuffer }
): ElytraWorkerState {
  const pathfinder = new NetherPathfinder(init.seed, init.cacheDir, init.dimension, init.maxHeight)
  if (init.cancelBuffer !== undefined) {
    pathfinder.setCancelFlag(new Int32Array(init.cancelBuffer))
  }
  const state: ElytraWorkerState = {
    pathfinder,
    minY: init.minY,
    post: () => {}
  }
  pathfinder.setRegionLoadedListener((regionX, regionZ) => {
    state.post({ type: 'regionLoaded', regionX, regionZ })
  })
  pathfinder.setChunkGeneratedListener((chunkX, chunkZ, chunk) => {
    state.post({ type: 'chunkGenerated', chunkX, chunkZ, bytes: chunk.toBytes() })
  })
  return state
}

export function handleElytraWorkerMessage (
  message: MainToElytraWorkerMessage,
  state: ElytraWorkerState
): void {
  switch (message.type) {
    case 'chunkPacked': {
      const chunk = state.pathfinder.allocateAndInsertChunk(message.chunkX, message.chunkZ)
      chunk.loadBytes(message.bytes)
      return
    }
    case 'blockUpdate': {
      const chunk = state.pathfinder.getChunk(message.chunkX, message.chunkZ)
      if (chunk === null) {
        return
      }
      chunk.setBlock(message.x & 15, message.y, message.z & 15, message.solid)
      return
    }
    case 'cacheCull': {
      state.pathfinder.cullFarChunks(message.chunkX, message.chunkZ, message.maxDistanceBlocks)
      return
    }
    case 'pathFind': {
      try {
        const segment = state.pathfinder.pathFind(
          message.x1, message.y1, message.z1,
          message.x2, message.y2, message.z2,
          message.atLeastX4,
          message.refine,
          message.failTimeoutInMillis,
          message.defaultAirElseGenerate,
          message.fakeChunkCost
        )
        if (segment === null) {
          state.post({ type: 'pathFindResult', id: message.id, segment: null })
        } else {
          state.post({
            type: 'pathFindResult',
            id: message.id,
            segment: {
              finished: segment.finished,
              blocks: segment.blocks.map(pos => [pos.x, pos.y, pos.z])
            }
          })
        }
      } catch (error) {
        state.post({
          type: 'pathFindResult',
          id: message.id,
          segment: null,
          error: error instanceof Error ? error.message : String(error)
        })
      }
      return
    }
    default:
      // Exhaustiveness guard for the message union.
      throw new Error(`Unknown elytra worker message: ${String((message as { type?: unknown }).type)}`)
  }
}

const port = parentPort
if (port !== null) {
  const init = workerData as ElytraWorkerInitData
  const state = createElytraWorkerState(init)
  state.post = message => port.postMessage(message)
  port.on('message', (raw: MainToElytraWorkerMessage) => {
    handleElytraWorkerMessage(raw, state)
  })
}
