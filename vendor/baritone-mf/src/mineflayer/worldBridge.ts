// Adapter: loaded-chunk world access and mineflayer event conversion.

import { Vec3 } from 'vec3'
import type { Bot } from 'mineflayer'
import { BlockState } from '../utils/BlockState'
import type { ChunkSnapshot, LoadedChunkSource } from '../utils/WorldView'
import { ChunkEvent, ChunkEventType } from '../api/event/events/ChunkEvent'
import { BlockChangeEvent } from '../api/event/events/BlockChangeEvent'
import { EventState } from '../api/event/events/type/EventState'
import { BlockPos } from '../api/utils/BlockPos'
import { Pair } from '../api/utils/Pair'

export interface ChunkSectionDataLike {
  get(index: number): number
  /** SingleValueContainer holds one constant state id for the whole section. */
  value?: number
  /** IndirectPaletteContainer exposes its local palette; DirectPaletteContainer does not. */
  palette?: readonly number[]
}

export interface ChunkSectionLike {
  data?: ChunkSectionDataLike
  isEmpty?(): boolean
  solidBlockCount?: number
}

export interface ColumnLike {
  minY?: number
  worldHeight?: number
  sections?: readonly (ChunkSectionLike | null | undefined)[]
  getBlockStateId(pos: Vec3): number
}

export interface WorldColumnSource {
  getColumn(chunkX: number, chunkZ: number): ColumnLike | null | undefined
}

function getColumnSource (bot: Bot): WorldColumnSource {
  return (bot.world as unknown as WorldColumnSource)
}

const SECTION_VOLUME = 16 * 16 * 16
const AIR_STATE_ID = BlockState.fromStateId(0).stateId

function hasFastSections (column: ColumnLike): column is ColumnLike & { sections: readonly (ChunkSectionLike | null | undefined)[] } {
  const sections = column.sections
  if (!Array.isArray(sections)) {
    return false
  }
  for (const section of sections) {
    if (section === null || section === undefined) continue
    if (section.data === undefined || typeof section.data.get !== 'function') {
      return false
    }
  }
  return true
}

function sectionIsEmpty (section: ChunkSectionLike): boolean {
  if (typeof section.isEmpty === 'function') {
    return section.isEmpty()
  }
  return section.solidBlockCount === 0
}

function isSingleValueData (data: ChunkSectionDataLike): boolean {
  return typeof data.value === 'number' && data.palette === undefined
}

/**
 * Capture a full chunk column as a ChunkSnapshot (layout: ((y-minY)*256)+(z*16)+x).
 * Returns null when the chunk is not loaded.
 *
 * Fast path: prismarine-chunk ChunkColumn exposes sections whose data containers have a
 * numeric get(index) using the same y/z/x index layout as the snapshot, so non-empty
 * sections can be copied directly without allocating a Vec3 per block. Columns without
 * sections fall back to ColumnLike#getBlockStateId with a reused Vec3 carrying chunk-local
 * x/z (0..15) and absolute y, matching prismarine-world's posInChunk masking; test fakes
 * translate local coordinates back to world coordinates.
 *
 * A capture is reused for the rest of the current synchronous turn for the same bot and
 * chunk: wireBotEvents captures once for GameEventHandler, whose events synchronously reach
 * listeners such as ElytraBehavior.onChunkEvent; without this, the listener's world.getChunk
 * would allocate a second identical snapshot. The cache is cleared in a microtask so later
 * ticks and block updates always read fresh state.
 */
const recentCaptures = new WeakMap<object, { chunkX: number; chunkZ: number; snapshot: ChunkSnapshot | null }>()
const clearScheduled = new WeakSet<object>()

/** Drops the current-turn capture cache so the next capture reads fresh world state. */
export function invalidateChunkCaptureCache (bot: Bot): void {
  recentCaptures.delete(bot as unknown as object)
}

export function captureChunk (bot: Bot, chunkX: number, chunkZ: number): ChunkSnapshot | null {
  const botKey = bot as unknown as object
  const recent = recentCaptures.get(botKey)
  if (recent !== undefined && recent.chunkX === chunkX && recent.chunkZ === chunkZ) {
    return recent.snapshot
  }
  const snapshot = captureChunkUncached(bot, chunkX, chunkZ)
  recentCaptures.set(botKey, { chunkX, chunkZ, snapshot })
  if (!clearScheduled.has(botKey)) {
    clearScheduled.add(botKey)
    queueMicrotask(() => {
      clearScheduled.delete(botKey)
      recentCaptures.delete(botKey)
    })
  }
  return snapshot
}

function captureChunkUncached (bot: Bot, chunkX: number, chunkZ: number): ChunkSnapshot | null {
  const column = getColumnSource(bot).getColumn(chunkX, chunkZ)
  if (column == null) return null
  const game = bot.game as unknown as { minY?: number; height?: number }
  const minY = column.minY ?? game.minY ?? -64
  const height = column.worldHeight ?? game.height ?? 384
  const states = new Uint16Array(256 * height)

  if (hasFastSections(column)) {
    const sectionCount = Math.floor(height / 16)
    const available = Math.min(sectionCount, column.sections.length)
    for (let sectionIndex = 0; sectionIndex < available; sectionIndex++) {
      const section = column.sections[sectionIndex]
      if (section === null || section === undefined) continue
      if (sectionIsEmpty(section)) continue
      const data = section.data!
      const offset = sectionIndex * SECTION_VOLUME
      if (isSingleValueData(data)) {
        const value = data.value! & 0xffff
        if (value !== 0) {
          states.fill(value, offset, Math.min(offset + SECTION_VOLUME, states.length))
        }
        continue
      }
      const limit = Math.min(SECTION_VOLUME, states.length - offset)
      for (let index = 0; index < limit; index++) {
        states[offset + index] = data.get(index) & 0xffff
      }
    }
    return { chunkX, chunkZ, minY, height, states }
  }

  const pos = new Vec3(0, 0, 0)
  let index = 0
  for (let y = 0; y < height; y++) {
    const worldY = minY + y
    for (let z = 0; z < 16; z++) {
      for (let x = 0; x < 16; x++) {
        pos.set(x, worldY, z)
        states[index++] = column.getBlockStateId(pos) & 0xffff
      }
    }
  }
  return { chunkX, chunkZ, minY, height, states }
}

export class MineflayerLoadedChunkSource implements LoadedChunkSource {
  private readonly bot: Bot
  private readonly scratch = new Vec3(0, 0, 0)
  private revisionValue = 0

  constructor (bot: Bot) {
    this.bot = bot
  }

  /** Monotonic revision bumped by the main-thread world event hooks on chunk/block changes. */
  get revision (): number {
    return this.revisionValue
  }

  bumpRevision (): void {
    this.revisionValue++
  }

  /** Dynamic so dimension changes (bot.game updated by mineflayer) apply without recreating the view. */
  get minY (): number {
    const game = this.bot.game as unknown as { minY?: number } | undefined
    return game?.minY ?? -64
  }

  get height (): number {
    const game = this.bot.game as unknown as { height?: number } | undefined
    return game?.height ?? 384
  }

  private column (chunkX: number, chunkZ: number): ColumnLike | null {
    // Always read the live column: the previous column object becomes stale after a chunk
    // reload/dimension change (and prismarine-world deletes columns on unload).
    return getColumnSource(this.bot).getColumn(chunkX, chunkZ) ?? null
  }

  hasChunk (chunkX: number, chunkZ: number): boolean {
    return this.column(chunkX, chunkZ) !== null
  }

  getState (x: number, y: number, z: number): BlockState | null {
    const minY = this.minY
    const height = this.height
    if (y < minY || y >= minY + height) return null
    const column = this.column(x >> 4, z >> 4)
    if (column === null) return null

    if (hasFastSections(column)) {
      const minY = column.minY ?? this.minY
      const localY = y - minY
      const section = column.sections[localY >> 4]
      if (section === null || section === undefined) {
        return BlockState.fromStateId(AIR_STATE_ID)
      }
      if (sectionIsEmpty(section)) {
        return BlockState.fromStateId(AIR_STATE_ID)
      }
      const data = section.data!
      if (isSingleValueData(data)) {
        return BlockState.fromStateId(data.value! & 0xffff)
      }
      const index = ((localY & 15) << 8) | ((z & 15) << 4) | (x & 15)
      return BlockState.fromStateId(data.get(index) & 0xffff)
    }

    // prismarine-chunk 1.18+ ChunkColumn#getBlockStateId expects chunk-local x/z and absolute y
    // (prismarine-world masks via posInChunk); absolute coordinates read wrong blocks.
    this.scratch.set(x & 15, y, z & 15)
    return BlockState.fromStateId(column.getBlockStateId(this.scratch) & 0xffff)
  }
}

/** chunkColumnLoad / chunkColumnUnload pass the chunk corner Vec3(chunkX*16, 0, chunkZ*16). */
export function chunkCoordsFromCorner (corner: { x: number; z: number }): { chunkX: number; chunkZ: number } {
  return { chunkX: Math.floor(corner.x) >> 4, chunkZ: Math.floor(corner.z) >> 4 }
}

export function toChunkEvent (corner: { x: number; z: number }, state: EventState, type: ChunkEventType): ChunkEvent {
  const { chunkX, chunkZ } = chunkCoordsFromCorner(corner)
  return new ChunkEvent(state, type, chunkX, chunkZ)
}

interface BlockUpdateLike {
  position: Vec3
  stateId: number
}

export function toBlockChangeEvent (_oldBlock: BlockUpdateLike | null, newBlock: BlockUpdateLike | null): BlockChangeEvent | null {
  if (newBlock == null) return null
  const newState = BlockState.fromStateId(newBlock.stateId)
  const pos = new BlockPos(Math.floor(newBlock.position.x), Math.floor(newBlock.position.y), Math.floor(newBlock.position.z))
  const chunk = { x: pos.x >> 4, z: pos.z >> 4 }
  return new BlockChangeEvent(chunk, [new Pair<BlockPos, BlockState>(pos, newState)])
}
