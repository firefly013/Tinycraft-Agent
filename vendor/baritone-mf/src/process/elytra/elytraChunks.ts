// Chunk snapshot access and solid-bit packing for the nether pathfinder.
// Mirrors NetherPathfinderContext#writeChunkData: any non-air block is solid except the
// air/cave_air/mushroom palette entries, and a section whose palette has neither air nor
// cave_air is filled solid in one operation.

import { BlockState } from '../../utils/BlockState'
import { Chunk } from './pathfinder/Chunk'
import type { ChunkSnapshot } from '../../utils/WorldView'
import type { WorldLike } from '../../api/utils/WorldLike'

/** Classification matching the palette values scanned by NetherPathfinderContext#writeChunkData. */
const enum EntryKind {
  SOLID = 0,
  AIR_OR_CAVE_AIR = 1,
  MUSHROOM = 2
}

const kindCache = new Int8Array(1 << 16).fill(-1)

function stateKind (stateId: number): EntryKind {
  const cached = kindCache[stateId]!
  if (cached !== -1) {
    return cached as EntryKind
  }
  const name = BlockState.fromStateId(stateId).getName()
  let kind: EntryKind
  if (name === 'air' || name === 'cave_air') {
    kind = EntryKind.AIR_OR_CAVE_AIR
  } else if (name === 'red_mushroom' || name === 'brown_mushroom') {
    kind = EntryKind.MUSHROOM
  } else {
    kind = EntryKind.SOLID
  }
  kindCache[stateId] = kind
  return kind
}

const AIR_STATE_ID = BlockState.fromName('air').stateId

export function getChunkSnapshot (world: WorldLike, chunkX: number, chunkZ: number): ChunkSnapshot | null {
  const source = (world as unknown as {
    getChunkSource?(): { getChunk?(x: number, z: number, arg?: unknown): ChunkSnapshot | null | undefined }
  }).getChunkSource?.()
  if (source !== undefined && typeof source.getChunk === 'function') {
    const chunk = source.getChunk(chunkX, chunkZ, false)
    return chunk ?? null
  }
  const direct = world.getChunk
  if (typeof direct === 'function') {
    return direct.call(world, chunkX, chunkZ) ?? null
  }
  if (!world.hasChunk(chunkX, chunkZ)) {
    return null
  }
  // Fallback for WorldLike implementations that only expose per-block states.
  const minY = world.getMinY()
  const height = world.getHeight()
  const states = new Uint16Array(height * 256)
  for (let y = 0; y < height; y++) {
    for (let z = 0; z < 16; z++) {
      for (let x = 0; x < 16; x++) {
        const state = world.getState((chunkX << 4) + x, minY + y, (chunkZ << 4) + z)
        states[(y * 256) + (z * 16) + x] = state === null ? AIR_STATE_ID : state.stateId
      }
    }
  }
  return { chunkX, chunkZ, minY, height, states }
}

/**
 * Packs a chunk snapshot into the pathfinder's one-bit solid octree.
 * Snapshot y = snapshot.minY + localY maps to packed y = worldY - contextMinY.
 */
export function writeChunkDataFromSnapshot (snapshot: ChunkSnapshot, packed: Chunk, contextMinY: number): void {
  const states = snapshot.states
  const baseOffset = snapshot.minY - contextMinY
  const sections = Math.min(Math.floor(snapshot.height / 16), Chunk.SECTIONS)

  if (baseOffset % 16 === 0) {
    const sectionShift = baseOffset / 16
    for (let y0 = 0; y0 < sections; y0++) {
      const packedSection = y0 + sectionShift
      if (packedSection < 0 || packedSection >= Chunk.SECTIONS) {
        continue
      }
      const sectionBase = y0 * 16 * 256
      let hasAir = false
      for (let i = 0; i < 16 * 256; i++) {
        if (stateKind(states[sectionBase + i]!) === EntryKind.AIR_OR_CAVE_AIR) {
          hasAir = true
          break
        }
      }
      if (!hasAir) {
        // Java: if (airId == -1 & caveAirId == -1) { packed.fillSection(y0, true); continue; }
        packed.fillSection(packedSection, true)
        continue
      }
      for (let r = 0; r < 16; r++) {
        const packedY = baseOffset + y0 * 16 + r
        const rowBase = (y0 * 16 + r) * 256
        for (let z = 0; z < 16; z++) {
          const base = rowBase + z * 16
          for (let x = 0; x < 16; x++) {
            // Skip air, cave_air and mushrooms; every other block (including fluids) is solid.
            if (stateKind(states[base + x]!) === EntryKind.SOLID) {
              packed.setBlock(x, packedY, z, true)
            }
          }
        }
      }
    }
    return
  }

  // Unaligned snapshot minY (not produced by vanilla dimensions): write blocks directly.
  const totalRows = Math.min(snapshot.height, Chunk.HEIGHT - baseOffset)
  for (let relY = 0; relY < totalRows; relY++) {
    const packedY = baseOffset + relY
    if (packedY < 0 || packedY >= Chunk.HEIGHT) {
      continue
    }
    const rowBase = relY * 256
    for (let z = 0; z < 16; z++) {
      const base = rowBase + z * 16
      for (let x = 0; x < 16; x++) {
        if (stateKind(states[base + x]!) === EntryKind.SOLID) {
          packed.setBlock(x, packedY, z, true)
        }
      }
    }
  }
}

/** Whether a snapshot has only air/cave_air blocks (LevelChunk#isEmpty approximation; mirrors writeChunkData). */
export function snapshotIsEmpty (snapshot: ChunkSnapshot): boolean {
  const states = snapshot.states
  for (let i = 0; i < states.length; i++) {
    if (stateKind(states[i]!) !== EntryKind.AIR_OR_CAVE_AIR) {
      return false
    }
  }
  return true
}
