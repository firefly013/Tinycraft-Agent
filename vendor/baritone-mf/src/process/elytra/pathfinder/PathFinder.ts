// Ported from Baritone (LGPL-3.0): src/main/java/baritone/process/elytra/pathfinder/PathFinder.java
import { BinaryHeapOpenSet } from './BinaryHeapOpenSet'
import { BlockPos } from '../../../api/utils/BlockPos'
import { Chunk } from './Chunk'
import { Direction } from '../../../api/utils/Direction'
import { CacheMiss, NetherPathfinder } from './NetherPathfinder'
import { NodePos } from './NodePos'
import { PathNode } from './PathNode'
import { Size } from './Size'

/**
 * A* over cubes of the chunk octrees, as the native PathFinder.cpp had it. A node is a cube of 2
 * to 16 blocks that is all air; a step to a neighbour grows the neighbour to the largest empty
 * cube it sits in, or shrinks it into the four smaller cubes on the shared face until they are
 * empty or too small.
 */
export class PathFinder {
  static readonly MIN_DIST_PATH = 5 // might want to increase this
  // The native PathFinder.cpp's order rather than Direction.values(), so the search expands
  // neighbours as it always has.
  private static readonly ALL_FACES = [Direction.UP, Direction.DOWN, Direction.NORTH, Direction.SOUTH, Direction.EAST, Direction.WEST]

  private constructor () {}

  private static createPath (end: PathNode, startPos: BlockPos, goal: BlockPos, type: PathType): Path {
    const blocks: BlockPos[] = []
    for (let current: PathNode | null = end; current !== null; current = current.previous) {
      blocks.push(current.pos.absolutePosCenter())
    }
    blocks.reverse()
    return new Path(type, startPos, goal, blocks)
  }

  static isInBounds (worldHeight: number, y: number): boolean {
    return y >= 0 && y < worldHeight
  }

  private static closeToGoal (node: NodePos, goal: BlockPos): boolean {
    return node.centerDistSqr(goal) <= 16 * 16
  }

  private static inGoal (node: NodePos, goal: BlockPos): boolean {
    if (!PathFinder.closeToGoal(node, goal)) return false
    const x = node.minX()
    const y = node.minY()
    const z = node.minZ()
    const w = node.size.width()
    return goal.getX() >= x && goal.getX() <= x + w &&
      goal.getY() >= y && goal.getY() <= y + w &&
      goal.getZ() >= z && goal.getZ() <= z + w
  }

  private static bestPathSoFar (end: PathNode, startPos: BlockPos, goal: BlockPos): Path | null {
    const distSq = end.pos.centerDistSqr(startPos)
    if (distSq > PathFinder.MIN_DIST_PATH * PathFinder.MIN_DIST_PATH) {
      return PathFinder.createPath(end, startPos, goal, PathType.SEGMENT)
    }
    // the path took too long and got nowhere
    return null
  }

  // ---- neighbour expansion ----

  private static forEachSubCube (chunk: Chunk, fromCaller: boolean, x: number, y: number, z: number, face: Direction, sz: Size, minSize: Size, callback: Callback): void {
    const w = sz.width()
    let ax = 0
    let ay = 0
    let az = 0
    let bx = 0
    let by = 0
    let bz = 0
    if (face === Direction.UP) {
      ax = w; bz = w
    } else if (face === Direction.DOWN) {
      y += w; ax = w; bz = w
    } else if (face === Direction.NORTH) {
      z += w; ax = w; by = w
    } else if (face === Direction.SOUTH) {
      ax = w; by = w
    } else if (face === Direction.EAST) {
      az = w; by = w
    } else { // WEST
      x += w; az = w; by = w
    }
    PathFinder.forEachNeighborInCube(chunk, fromCaller, new NodePos(sz, x, y, z), face, sz, false, minSize, callback)
    PathFinder.forEachNeighborInCube(chunk, fromCaller, new NodePos(sz, x + ax, y + ay, z + az), face, sz, false, minSize, callback)
    PathFinder.forEachNeighborInCube(chunk, fromCaller, new NodePos(sz, x + bx, y + by, z + bz), face, sz, false, minSize, callback)
    PathFinder.forEachNeighborInCube(chunk, fromCaller, new NodePos(sz, x + ax + bx, y + ay + by, z + az + bz), face, sz, false, minSize, callback)
  }

  private static forEachNeighborInCube (chunk: Chunk, fromCaller: boolean, neighborNode: NodePos, face: Direction, size: Size, sizeChange: boolean, minSize: Size, callback: Callback): void {
    if (sizeChange) {
      callback.accept(neighborNode, chunk, fromCaller)
      return
    }
    const x = neighborNode.minX()
    const y = neighborNode.minY()
    const z = neighborNode.minZ()
    if (chunk.isEmpty(size, x & 15, y, z & 15)) {
      callback.accept(neighborNode, chunk, fromCaller)
      return
    }
    if (size !== Size.X1) {
      const nextSize = size.smaller()
      // Don't shrink cubes to X1 because they suck and make the path try to squeeze through small areas
      if (nextSize.ordinal() < minSize.ordinal()) return
      PathFinder.forEachSubCube(chunk, fromCaller, x, y, z, face, nextSize, minSize, callback)
    }
  }

  /** Grows the neighbour to the largest empty cube it is in, then iterates what is on the face. */
  private static growThenIterate (chunk: Chunk, fromCaller: boolean, pos: NodePos, face: Direction, minSize: Size, callback: Callback): void {
    const originalSize = pos.size
    const x = pos.minX()
    const y = pos.minY()
    const z = pos.minZ()
    let s = originalSize
    while (true) {
      if (s === Size.X16 || !chunk.isEmpty(s.larger(), x & 15, y, z & 15)) {
        PathFinder.forEachNeighborInCube(chunk, fromCaller, new NodePos(s, x, y, z), face, s, originalSize !== s, minSize, callback)
        return
      }
      s = s.larger()
    }
  }

  // ---- the search ----

  /**
   * One segment of a path from start towards goal. Returns a FINISHED path if it reached the
   * goal, a SEGMENT if it ran out of time but got somewhere, and null if it got nowhere or was
   * cancelled.
   */
  static findPathSegment (ctx: NetherPathfinder, start: NodePos, goal: NodePos, x4Min: boolean, timeoutMs: number, airIfFake: boolean, fakeChunkCost: number): Path | null {
    const fakeChunkMode: CacheMiss = airIfFake ? CacheMiss.AIR : CacheMiss.GENERATE
    const minSize = x4Min ? Size.X4 : Size.X2
    const goalCenter = goal.absolutePosCenter()
    const startCenter = start.absolutePosCenter()

    const s = new Search(goalCenter, startCenter, fakeChunkCost)
    const doneFull = new Set<bigint>()

    const startNode = getNodeAtPosition(s.map, start, new BlockPos(goal.minX(), goal.minY(), goal.minZ()))
    ctx.tryLoadRegion(start.minX() >> 4, start.minZ() >> 4)
    // tryLoadRegion boxes a Long and adds it to a concurrent set, which locks the bin when the key is already there
    // (it always is). six times per node. the neighbours are nearly always in the region we just asked about
    let lastRegion = NetherPathfinder.key(start.minX() >> 9, start.minZ() >> 9)
    startNode.cost = 0
    startNode.combinedCost = startNode.estimatedCostToGoal
    s.openSet.insert(startNode)
    ctx.getRealChunkFromCacheOrFakeChunkMaybeGen(start.minX() >> 4, start.minZ() >> 4, fakeChunkMode)

    s.bestSoFar = startNode
    s.bestHeuristicSoFar = startNode.estimatedCostToGoal

    const startTime = Date.now()
    const primaryTimeoutTime = startTime + 500
    const timeout = timeoutMs !== 0 ? timeoutMs : 30_000
    const failureTimeout = startTime + timeout
    let timeDoingIO = 0 // milliseconds spent reading region files, which the timeouts do not count

    let numNodes = 0
    let fakeChunkVisits = 0 // if this gets too high we return
    while (!s.openSet.isEmpty()) {
      if ((numNodes & 63) === 0) { // only look at the clock once every 64 nodes
        const now = Date.now() - timeDoingIO
        if (now >= failureTimeout || (!s.failing && now >= primaryTimeoutTime)) {
          break
        } else if (ctx.isCancelled()) {
          return null
        }
      }
      numNodes++

      const currentNode = s.openSet.removeLowest()
      s.currentNode = currentNode
      if (PathFinder.inGoal(currentNode.pos, goalCenter)) {
        return PathFinder.createPath(currentNode, startCenter, goalCenter, PathType.FINISHED)
      }
      const pos = currentNode.pos
      const size = pos.size
      const x = pos.minX()
      const y = pos.minY()
      const z = pos.minZ()
      const w = size.width()
      const cx = x >> 4
      const cz = z >> 4
      const currentChunk = ctx.getChunkOrAir(cx, cz)
      if (!currentChunk.fromCaller) {
        fakeChunkVisits++
      } else {
        fakeChunkVisits = 0
      }
      if (fakeChunkVisits >= 100 && airIfFake) {
        return PathFinder.bestPathSoFar(s.bestSoFar!, startCenter, goalCenter)
      }
      if (!airIfFake) {
        const key = NetherPathfinder.key(cx, cz)
        if (!doneFull.has(key)) {
          doneFull.add(key)
          PathFinder.generateMissingNeighbours(ctx, cx, cz)
        }
      }

      for (const face of PathFinder.ALL_FACES) {
        const nx = x + face.getStepX() * w
        const ny = y + face.getStepY() * w
        const nz = z + face.getStepZ() * w
        if (face === Direction.UP || face === Direction.DOWN) {
          if (!PathFinder.isInBounds(ctx.maxHeight, ny)) continue
        }
        const neighborCx = nx >> 4
        const neighborCz = nz >> 4
        const region = NetherPathfinder.key(neighborCx >> 5, neighborCz >> 5)
        if (region !== lastRegion) {
          timeDoingIO += ctx.tryLoadRegion(neighborCx, neighborCz)
          lastRegion = region
        }
        const entry = neighborCx === cx && neighborCz === cz ? currentChunk : ctx.getChunkOrAir(neighborCx, neighborCz)
        PathFinder.growThenIterate(entry.chunk, entry.fromCaller, new NodePos(size, nx, ny, nz), face, minSize, s)
      }
    }
    return PathFinder.bestPathSoFar(s.bestSoFar!, startCenter, goalCenter)
  }

  private static readonly NEIGHBOUR_OFFSETS = [0, -1, 0, 1, 1, 0, -1, 0] // north, south, east, west

  /**
   * Generates those of the four chunks around (cx, cz) that the table does not have yet, all at
   * once: the first on this thread and the others on the common pool, as the native library did
   * on its worker threads. A chunk the table has costs one probe. The native library handed all
   * four to its threads whether they existed or not, and its threads were idle workers of its own;
   * a task on the common pool costs more than the probe, and a search over terrain that is all
   * there, which is what a flight over loaded chunks runs, would pay it for every chunk it enters.
   */
  private static generateMissingNeighbours (ctx: NetherPathfinder, cx: number, cz: number): void {
    let missing: Array<[number, number]> | null = null
    for (let i = 0; i < PathFinder.NEIGHBOUR_OFFSETS.length; i += 2) {
      const nx = cx + PathFinder.NEIGHBOUR_OFFSETS[i]!
      const nz = cz + PathFinder.NEIGHBOUR_OFFSETS[i + 1]!
      if (ctx.hasChunk(nx, nz)) {
        continue
      }
      if (missing === null) {
        missing = []
      }
      missing.push([nx, nz])
    }
    if (missing !== null) {
      // ForkJoinTask.invokeAll ran the first here and the rest on the pool; in this
      // single-threaded port all of them run here, with the same result.
      for (const [nx, nz] of missing) {
        ctx.getOrGenChunk(nx, nz)
      }
    }
  }

  /** Segment after segment until the goal, generating terrain. What the native main.cpp ran. */
  static findPathFull (ctx: NetherPathfinder, start: NodePos, goal: NodePos, fakeChunkCost: number): Path | null {
    if (!PathFinder.isInBounds(ctx.maxHeight, start.absolutePosCenter().getY())) {
      throw new RangeError('start is out of bounds')
    }
    const segments: Path[] = []
    while (true) {
      let lastPathEnd: NodePos
      if (segments.length > 0) {
        const lastEnd = segments[segments.length - 1]!.getEndPos()
        lastPathEnd = new NodePos(Size.X2, lastEnd.getX(), lastEnd.getY(), lastEnd.getZ())
      } else {
        lastPathEnd = start
      }
      const path = PathFinder.findPathSegment(ctx, lastPathEnd, goal, true, 0, false, fakeChunkCost)
      if (path === null) {
        if (ctx.clearCancelled()) {
          return null
        }
        break
      }
      const end = path.getEndPos()
      ctx.cullFarChunks(end.getX() >> 4, end.getZ() >> 4, 200)
      segments.push(path)
      if (path.type === PathType.FINISHED) break
    }
    if (segments.length === 0) {
      return null
    }
    const blocks: BlockPos[] = []
    for (const segment of segments) {
      for (const block of segment.blocks) {
        blocks.push(block)
      }
    }
    const first = segments[0]!
    return new Path(segments[segments.length - 1]!.type, first.start, first.goal, blocks)
  }

  /** The nearest cube of the given size around block (x, y, z) that is all air, searching outwards. */
  static findAir (ctx: NetherPathfinder, size: Size, x: number, y: number, z: number, airIfFake: boolean): NodePos {
    if (!PathFinder.isInBounds(ctx.maxHeight, y)) {
      throw new RangeError(`position is out of bounds: ${x}, ${y}, ${z}`)
    }
    const start = new NodePos(size, x, y, z)
    const queue: NodePos[] = []
    const visited = new Set<string>()
    queue.push(start)
    visited.add(start.key())
    const w = size.width()
    let head = 0
    while (head < queue.length) {
      const node = queue[head++]!
      const nx = node.minX()
      const ny = node.minY()
      const nz = node.minZ()
      if (PathFinder.isInBounds(ctx.maxHeight, ny)) {
        const chunk = airIfFake
          ? ctx.getChunkOrAir(nx >> 4, nz >> 4).chunk
          : ctx.getOrGenChunk(nx >> 4, nz >> 4)
        if (chunk.isEmpty(size, nx & 15, ny, nz & 15)) {
          return node
        }
        PathFinder.push(queue, visited, new NodePos(size, nx - w, ny, nz)) // west
        PathFinder.push(queue, visited, new NodePos(size, nx + w, ny, nz)) // east
        PathFinder.push(queue, visited, new NodePos(size, nx, ny, nz - w)) // north
        PathFinder.push(queue, visited, new NodePos(size, nx, ny, nz + w)) // south
        PathFinder.push(queue, visited, new NodePos(size, nx, ny + w, nz)) // above
        PathFinder.push(queue, visited, new NodePos(size, nx, ny - w, nz)) // below
      }
    }
    // shouldn't be possible to exit the while loop
    throw new Error(`no air anywhere around ${x}, ${y}, ${z}`)
  }

  private static push (queue: NodePos[], visited: Set<string>, pos: NodePos): void {
    const key = pos.key()
    if (!visited.has(key)) {
      visited.add(key)
      queue.push(pos)
    }
  }
}

const MIN_IMPROVEMENT = 0.01

function getNodeAtPosition (map: Map<string, PathNode>, pos: NodePos, goal: BlockPos): PathNode {
  const key = pos.key()
  let node = map.get(key)
  if (node === undefined) {
    node = new PathNode(pos, goal)
    map.set(key, node)
  }
  return node
}

export enum PathType {
  SEGMENT = 'SEGMENT',
  FINISHED = 'FINISHED'
}

export class Path {
  constructor (
    public readonly type: PathType,
    public readonly start: BlockPos,
    public readonly goal: BlockPos, // where the path wants to go, not necessarily where it ends
    public readonly blocks: BlockPos[]
  ) {}

  getEndPos (): BlockPos {
    // this should basically never be empty
    return this.blocks.length !== 0 ? this.blocks[this.blocks.length - 1]! : this.start
  }
}

interface Callback {
  accept(neighbor: NodePos, chunk: Chunk, fromCaller: boolean): void
}

class Search implements Callback {
  readonly map = new Map<string, PathNode>()
  readonly openSet = new BinaryHeapOpenSet()
  readonly goalCenter: BlockPos
  readonly startCenter: BlockPos
  readonly fakeChunkCost: number
  currentNode!: PathNode
  bestSoFar: PathNode | null = null
  bestHeuristicSoFar = 0
  failing = true

  constructor (goalCenter: BlockPos, startCenter: BlockPos, fakeChunkCost: number) {
    this.goalCenter = goalCenter
    this.startCenter = startCenter
    this.fakeChunkCost = fakeChunkCost
  }

  accept (neighborPos: NodePos, chunk: Chunk, fromCaller: boolean): void {
    const neighborNode = getNodeAtPosition(this.map, neighborPos, this.goalCenter)
    const cost = fromCaller ? 1 : this.fakeChunkCost
    const tentativeCost = this.currentNode.cost + cost
    if (neighborNode.cost - tentativeCost > MIN_IMPROVEMENT) {
      neighborNode.previous = this.currentNode
      neighborNode.cost = tentativeCost
      neighborNode.combinedCost = tentativeCost + neighborNode.estimatedCostToGoal

      if (neighborNode.isOpen()) {
        this.openSet.update(neighborNode)
      } else {
        this.openSet.insert(neighborNode) // dont double count, dont insert into open set if it's already there
      }

      const heuristic = neighborNode.combinedCost
      if (this.bestHeuristicSoFar - heuristic > MIN_IMPROVEMENT) {
        this.bestHeuristicSoFar = heuristic
        this.bestSoFar = neighborNode
        if (this.failing && neighborPos.centerDistSqr(this.startCenter) > PathFinder.MIN_DIST_PATH * PathFinder.MIN_DIST_PATH) {
          this.failing = false
        }
      }
    }
  }
}
