// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/ExploreProcess.java
//
// Adaptation: upstream's java.nio.file.Path parameter maps to a Node file path string.
// The anonymous GoalXZ subclass created with exploreMaintainY is the registered
// GoalXZMaintainY goal so it survives the path worker's JSON boundary.

import { readFileSync } from 'node:fs'
import { BaritoneProcessHelper } from '../utils/BaritoneProcessHelper'
import type { IBaritone } from '../api/IBaritone'
import type { ICachedWorld } from '../api/cache/ICachedWorld'
import type { Goal } from '../api/pathing/goals/Goal'
import { GoalComposite } from '../api/pathing/goals/GoalComposite'
import { GoalXZ } from '../api/pathing/goals/GoalXZ'
import { GoalXZMaintainY } from '../api/pathing/goals/GoalXZMaintainY'
import type { IExploreProcess } from '../api/process/IExploreProcess'
import { PathingCommand } from '../api/process/PathingCommand'
import { PathingCommandType } from '../api/process/PathingCommandType'
import { BlockPos } from '../api/utils/BlockPos'
import { MyChunkPos } from '../api/utils/MyChunkPos'

const INTEGER_MAX = 2147483647

function chunkPosAsLong (chunkX: number, chunkZ: number): bigint {
  // net.minecraft.world.level.ChunkPos.asLong: (long)x << 32 | (z & 0xffffffffL)
  return BigInt.asIntN(64, (BigInt(chunkX) << 32n) | (BigInt(chunkZ) & 0xffffffffn))
}

enum Status {
  EXPLORED,
  NOT_EXPLORED,
  UNKNOWN
}

interface IChunkFilter {
  isAlreadyExplored(chunkX: number, chunkZ: number): Status
  countRemain(): number
}

interface CachedWorldWithRegions extends ICachedWorld {
  regionLoaded?(blockX: number, blockZ: number): boolean
  tryLoadFromDiskAsync?(regionX: number, regionZ: number): void
}

class BaritoneChunkCache implements IChunkFilter {
  private readonly cache: ICachedWorld

  constructor (private readonly baritone: IBaritone) {
    const world = baritone.getWorldProvider().getCurrentWorld()
    if (world === null) {
      throw new Error('No world loaded')
    }
    this.cache = world.getCachedWorld()
  }

  isAlreadyExplored (chunkX: number, chunkZ: number): Status {
    const centerX = chunkX << 4
    const centerZ = chunkZ << 4
    if (this.cache.isCached(centerX, centerZ)) {
      return Status.EXPLORED
    }
    const cachedWorld = this.cache as CachedWorldWithRegions
    // CachedWorld#regionLoaded is exactly getRegion(blockX >> 9, blockZ >> 9) != null.
    const regionLoaded = typeof cachedWorld.regionLoaded === 'function'
      ? cachedWorld.regionLoaded(centerX, centerZ)
      : cachedWorld.getRegion(centerX >> 9, centerZ >> 9) !== null
    if (!regionLoaded) {
      cachedWorld.tryLoadFromDiskAsync?.(centerX >> 9, centerZ >> 9)
      return Status.UNKNOWN // we still need to load regions from disk in order to decide properly
    }
    return Status.NOT_EXPLORED
  }

  countRemain (): number {
    return INTEGER_MAX
  }
}

const GSON_INT_MIN = -2147483648
const GSON_INT_MAX = 2147483647

/** Gson-style int field read for MyChunkPos#x / #z (reflective primitive int adapter). */
function gsonIntField (value: unknown, field: string): number {
  if (value === undefined || value === null) {
    return 0
  }
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < GSON_INT_MIN || value > GSON_INT_MAX) {
      throw new SyntaxError(`Invalid JSON syntax: expected an int for ${field} but was ${String(value)}`)
    }
    return value === 0 ? 0 : value
  }
  if (typeof value === 'string' && /^[+-]?\d+$/.test(value)) {
    const parsed = Number(value)
    if (parsed < GSON_INT_MIN || parsed > GSON_INT_MAX) {
      throw new SyntaxError(`Invalid JSON syntax: expected an int for ${field} but was "${value}"`)
    }
    return parsed === 0 ? 0 : parsed
  }
  if (typeof value === 'boolean') {
    // Gson's lenient JsonReader coerces true/false to 1/0 for int fields.
    return value ? 1 : 0
  }
  throw new SyntaxError(`Invalid JSON syntax: expected an int for ${field}`)
}

class JsonChunkFilter implements IChunkFilter {
  // if true, the list is interpreted as a list of chunks that are NOT explored, if false, the list is interpreted as a list of chunks that ARE explored
  private readonly invert: boolean
  private readonly inFilter: Set<bigint>
  private readonly positions: MyChunkPos[]
  private readonly baritone: IBaritone

  constructor (path: string, invert: boolean, logDirect: (message: string) => void, baritone: IBaritone) {
    this.invert = invert
    this.baritone = baritone
    const contents = readFileSync(path, 'utf8')
    let parsed: unknown
    try {
      parsed = JSON.parse(contents)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new SyntaxError(`Invalid JSON syntax: ${message}`)
    }
    if (!Array.isArray(parsed)) {
      throw new SyntaxError('Invalid JSON syntax: expected an array of chunk positions')
    }
    const positions: MyChunkPos[] = []
    for (const entry of parsed) {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new SyntaxError('Invalid JSON syntax: expected {"x": <int>, "z": <int>} entries')
      }
      const record = entry as Record<string, unknown>
      // Upstream parses the file with Gson into MyChunkPos[] whose x/z are primitive ints:
      // missing or null fields keep their Java default 0, an int literal in a quoted string is
      // coerced (lenient Gson), and non-integer / out-of-int-range values throw JsonSyntaxException.
      positions.push(new MyChunkPos(gsonIntField(record.x, 'x'), gsonIntField(record.z, 'z')))
    }
    logDirect('Loaded ' + positions.length + ' positions')
    this.positions = positions
    this.inFilter = new Set()
    for (const mcp of positions) {
      this.inFilter.add(chunkPosAsLong(mcp.x, mcp.z))
    }
  }

  isAlreadyExplored (chunkX: number, chunkZ: number): Status {
    if (this.inFilter.has(chunkPosAsLong(chunkX, chunkZ)) !== this.invert) {
      // either it's on the list of explored chunks, or it's not on the list of unexplored chunks
      // either way, we have it
      return Status.EXPLORED
    }
    // either it's not on the list of explored chunks, or it's on the list of unexplored chunks
    // either way, it depends on if baritone has cached it so defer to that
    return Status.UNKNOWN
  }

  countRemain (): number {
    if (!this.invert) {
      // if invert is false, anything not on the list is uncached
      return INTEGER_MAX
    }
    // but if invert is true, anything not on the list IS assumed cached
    // so we are done if everything on our list is cached!
    let countRemain = 0
    const bcc = new BaritoneChunkCache(this.baritone)
    for (const pos of this.positions) {
      if (bcc.isAlreadyExplored(pos.x, pos.z) !== Status.EXPLORED) {
        // either waiting for it or dont have it at all
        countRemain++
        if (countRemain >= this.baritone.settings().exploreChunkSetMinimumSize.value) {
          return countRemain
        }
      }
    }
    return countRemain
  }
}

class EitherChunk implements IChunkFilter {
  constructor (private readonly a: IChunkFilter, private readonly b: IChunkFilter) {}

  isAlreadyExplored (chunkX: number, chunkZ: number): Status {
    if (this.a.isAlreadyExplored(chunkX, chunkZ) === Status.EXPLORED) {
      return Status.EXPLORED
    }
    return this.b.isAlreadyExplored(chunkX, chunkZ)
  }

  countRemain (): number {
    return Math.min(this.a.countRemain(), this.b.countRemain())
  }
}

export class ExploreProcess extends BaritoneProcessHelper implements IExploreProcess {
  private explorationOrigin: BlockPos | null = null

  private filter: IChunkFilter | null = null

  private distanceCompleted = 0

  constructor (baritone: IBaritone) {
    super(baritone)
  }

  isActive (): boolean {
    return this.explorationOrigin !== null
  }

  explore (centerX: number, centerZ: number): void {
    this.explorationOrigin = new BlockPos(centerX, 0, centerZ)
    this.distanceCompleted = 0
  }

  applyJsonFilter (path: string, invert: boolean): void {
    this.filter = new JsonChunkFilter(path, invert, message => this.logDirect(message), this.baritone)
  }

  calcFilter (): IChunkFilter {
    if (this.filter !== null) {
      return new EitherChunk(this.filter, new BaritoneChunkCache(this.baritone))
    }
    return new BaritoneChunkCache(this.baritone)
  }

  onTick (calcFailed: boolean, _isSafeToCancel: boolean): PathingCommand | null {
    if (calcFailed) {
      this.logDirect('Failed')
      if (this.baritone.settings().notificationOnExploreFinished.value) {
        this.logNotification('Exploration failed', true)
      }
      this.onLostControl()
      return null
    }
    const filter = this.calcFilter()
    const settings = this.baritone.settings()
    if (!settings.disableCompletionCheck.value && filter.countRemain() === 0) {
      this.logDirect('Explored all chunks')
      if (settings.notificationOnExploreFinished.value) {
        this.logNotification('Explored all chunks', false)
      }
      this.onLostControl()
      return null
    }
    const origin = this.explorationOrigin
    if (origin === null) {
      throw new Error('ExploreProcess.onTick called without an exploration origin')
    }
    const closestUncached = this.closestUncachedChunks(origin, filter)
    if (closestUncached === null) {
      this.logDebug('awaiting region load from disk')
      return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
    }
    return new PathingCommand(
      new GoalComposite(closestUncached),
      PathingCommandType.FORCE_REVALIDATE_GOAL_AND_PATH
    )
  }

  private closestUncachedChunks (center: BlockPos, filter: IChunkFilter): Goal[] | null {
    const settings = this.baritone.settings()
    const chunkX = center.getX() >> 4
    const chunkZ = center.getZ() >> 4
    let count = Math.min(filter.countRemain(), settings.exploreChunkSetMinimumSize.value)
    const centers: BlockPos[] = []
    const renderDistance = settings.worldExploringChunkOffset.value
    for (let dist = this.distanceCompleted; ; dist++) {
      for (let dx = -dist; dx <= dist; dx++) {
        const zval = dist - Math.abs(dx)
        for (let mult = 0; mult < 2; mult++) {
          const dz = (mult * 2 - 1) * zval // dz can be either -zval or zval
          const trueDist = Math.abs(dx) + Math.abs(dz)
          if (trueDist !== dist) {
            throw new Error(`Offset ${dx} ${dz} has distance ${trueDist}, expected ${dist}`)
          }
          switch (filter.isAlreadyExplored(chunkX + dx, chunkZ + dz)) {
            case Status.UNKNOWN:
              return null // awaiting load
            case Status.NOT_EXPLORED:
              break // note: this breaks the switch not the for
            case Status.EXPLORED:
              continue // note: this continues the for
            default:
          }
          let centerX = ((chunkX + dx) << 4) + 8
          let centerZ = ((chunkZ + dz) << 4) + 8
          const offset = renderDistance << 4
          if (dx < 0) {
            centerX -= offset
          } else {
            centerX += offset
          }
          if (dz < 0) {
            centerZ -= offset
          } else {
            centerZ += offset
          }
          centers.push(new BlockPos(centerX, 0, centerZ))
        }
      }
      if (dist % 10 === 0) {
        count = Math.min(filter.countRemain(), settings.exploreChunkSetMinimumSize.value)
      }
      if (centers.length >= count) {
        return centers.map(pos => this.createGoal(pos.getX(), pos.getZ()))
      }
      if (centers.length === 0) {
        // we have explored everything from 0 to dist inclusive
        // next time we should start our check at dist+1
        this.distanceCompleted = dist + 1
      }
    }
  }

  private createGoal (x: number, z: number): Goal {
    if (this.baritone.settings().exploreMaintainY.value === -1) {
      return new GoalXZ(x, z)
    }
    // don't use a goalblock because we still want isInGoal to return true if X and Z are correct
    // we just want to try and maintain Y on the way there, not necessarily end at that specific Y
    return new GoalXZMaintainY(x, z)
  }

  onLostControl (): void {
    this.explorationOrigin = null
  }

  displayName0 (): string {
    const origin = this.explorationOrigin
    if (origin === null) {
      return `Exploring around null, distance completed ${this.distanceCompleted}, currently going to null`
    }
    const closest = this.closestUncachedChunks(origin, this.calcFilter())
    const goingTo = closest === null ? 'null' : new GoalComposite(closest).toString()
    return `Exploring around ${origin}, distance completed ${this.distanceCompleted}, currently going to ${goingTo}`
  }
}
