// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/calc/AbstractNodeCostSearch.java

import { Path } from './Path'
import { PathNode } from './PathNode'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import { PathCalculationResult, PathCalculationResultType, type PathFailureReason } from '../../api/utils/PathCalculationResult'
import { goalIsInGoal } from '../../api/pathing/goals/goalSupport'
import type { IPath } from '../../api/pathing/calc/IPath'
import type { IPathFinder } from '../../api/pathing/calc/IPathFinder'
import type { Goal } from '../../api/pathing/goals/Goal'
import type { CalculationContext } from '../movement/CalculationContext'

/**
 * Any pathfinding algorithm that keeps track of nodes recursively by their cost (e.g. A*, dijkstra)
 *
 * @author leijurv
 */
export abstract class AbstractNodeCostSearch implements IPathFinder {
  protected readonly realStart: BetterBlockPos
  protected readonly startX: number
  protected readonly startY: number
  protected readonly startZ: number

  protected readonly goal: Goal

  protected readonly context: CalculationContext

  /**
   * nodes live in 16x8x16 cells and only the cells go in the map
   * one big position to node map meant every single lookup was a cache miss into like 8 megs of keys
   * the next node is basically always right next to the last one so it's in the cell we just had. computers love that
   */
  private readonly cells = new Map<bigint, (PathNode | null)[]>()
  private prevCell: (PathNode | null)[] | null = null
  private prevCellKey: bigint | null = null
  private numNodesCreated = 0

  private static readonly CELL_BITS_X = 4
  private static readonly CELL_BITS_Y = 3
  private static readonly CELL_BITS_Z = 4
  private static readonly CELL_SIZE = 1 << (AbstractNodeCostSearch.CELL_BITS_X + AbstractNodeCostSearch.CELL_BITS_Y + AbstractNodeCostSearch.CELL_BITS_Z)

  protected startNode: PathNode | null = null

  protected mostRecentConsidered: PathNode | null = null

  protected readonly bestSoFar: (PathNode | null)[]

  private isFinishedFlag = false

  protected cancelRequested = false

  /** Set by calculate0 when a search stops without a path: exhausted vs timeout. */
  protected failureReason: PathFailureReason | null = null

  /**
   * Optional shared cancellation flag (Int32Array of length 1 over a SharedArrayBuffer),
   * polled by the search loop so the main thread can cancel a synchronous worker search.
   */
  cancelFlag?: Int32Array

  /**
   * Optional progress notification hook. AStarPathFinder invokes it when the best-so-far
   * node for coefficient[0] improves, batched by its 64-node time-check interval.
   */
  progressCallback?: () => void

  private lastErrorValue: string | null = null

  /** @see <a href="https://docs.google.com/document/d/1WVHHXKXFdCR1Oz__KtK8sFqyvSwJN_H4lftkHFgmzlc/edit">here</a> */
  protected static readonly COEFFICIENTS: readonly number[] = [1.5, 2, 2.5, 3, 4, 5, 10]

  // 1 / COEFFICIENTS. dividing seven times per node is for people who want slow code
  protected static readonly INVERSE_COEFFICIENTS: readonly number[] = AbstractNodeCostSearch.COEFFICIENTS.map(c => 1 / c)

  /** If a path goes less than 5 blocks and doesn't make it to its goal, it's not worth considering. */
  protected static readonly MIN_DIST_PATH = 5

  /**
   * there are floating point errors caused by random combinations of traverse and diagonal over a flat area
   * that means that sometimes there's a cost improvement of like 10 ^ -16
   * it's not worth the time to update the costs, decrease-key the heap, potentially repropagate, etc
   */
  protected static readonly MIN_IMPROVEMENT = 0.01

  constructor (
    realStart: BetterBlockPos,
    startX: number,
    startY: number,
    startZ: number,
    goal: Goal,
    context: CalculationContext
  ) {
    this.realStart = realStart
    this.startX = startX
    this.startY = startY
    this.startZ = startZ
    this.goal = goal
    this.context = context
    this.bestSoFar = new Array<PathNode | null>(AbstractNodeCostSearch.COEFFICIENTS.length).fill(null)
  }

  cancel (): void {
    this.cancelRequested = true
  }

  protected isCancelledExternally (): boolean {
    return this.cancelFlag !== undefined && Atomics.load(this.cancelFlag, 0) !== 0
  }

  /** Message of the exception that caused the last calculate() to return EXCEPTION, if any. */
  getLastError (): string | null {
    return this.lastErrorValue
  }

  calculate (primaryTimeout: number, failureTimeout: number): PathCalculationResult {
    if (this.isFinishedFlag) {
      throw new Error('Path finder cannot be reused!')
    }
    this.cancelRequested = false
    this.context.claimSearchCaches()
    try {
      let path: IPath | null = this.calculate0(primaryTimeout, failureTimeout)?.postProcess() ?? null
      if (this.cancelRequested) {
        return new PathCalculationResult(PathCalculationResultType.CANCELLATION)
      }
      if (path === null) {
        return new PathCalculationResult(
          PathCalculationResultType.FAILURE,
          null,
          this.failureReason ?? 'exhausted'
        )
      }
      let previousLength = path.length()
      path = path.cutoffAtLoadedChunks(this.context.bsi)
      if (path.length() < previousLength) {
        this.logDebug('Cutting off path at edge of loaded chunks')
        this.logDebug('Length decreased by ' + (previousLength - path.length()))
      } else {
        this.logDebug('Path ends within loaded chunks')
      }
      previousLength = path.length()
      path = path.staticCutoff(this.goal)
      if (path.length() < previousLength) {
        this.logDebug('Static cutoff ' + previousLength + ' to ' + path.length())
      }
      const dest = path.getDest()
      if (goalIsInGoal(this.goal, dest.x, dest.y, dest.z, this.context.world)) {
        return new PathCalculationResult(PathCalculationResultType.SUCCESS_TO_GOAL, path)
      } else {
        return new PathCalculationResult(PathCalculationResultType.SUCCESS_SEGMENT, path)
      }
    } catch (e) {
      this.lastErrorValue = e instanceof Error ? e.message : String(e)
      // Upstream logs via Helper.logDirect and prints the stack trace; surface on stderr instead.
      console.error('Pathing exception: ' + String(e))
      if (e instanceof Error && e.stack !== undefined) {
        console.error(e.stack)
      }
      return new PathCalculationResult(PathCalculationResultType.EXCEPTION)
    } finally {
      // this is run regardless of what exception may or may not be raised by calculate0
      this.isFinishedFlag = true
      this.context.releaseSearchCaches()
    }
  }

  protected abstract calculate0(primaryTimeout: number, failureTimeout: number): IPath | null

  protected logDebug (message: string): void {
    if (this.context.settings.chatDebug.value) {
      console.debug(message)
    }
  }

  /**
   * Determines the distance squared from the specified node to the start
   * node. Intended for use in distance comparison, rather than anything that
   * considers the real distance value, hence the "sq".
   */
  protected getDistFromStartSq (n: PathNode): number {
    const xDiff = n.x - this.startX
    const yDiff = n.y - this.startY
    const zDiff = n.z - this.startZ
    return xDiff * xDiff + yDiff * yDiff + zDiff * zDiff
  }

  /**
   * Attempts to search the block position map for the node mapped to the
   * specified pos. If no node is found, a new node is created.
   */
  protected getNodeAtPosition (x: number, y: number, z: number): PathNode {
    const cellKey =
      (BigInt((x >> AbstractNodeCostSearch.CELL_BITS_X) & 0xfffffff) << 36n) |
      (BigInt((z >> AbstractNodeCostSearch.CELL_BITS_Z) & 0xfffffff) << 8n) |
      BigInt((y >> AbstractNodeCostSearch.CELL_BITS_Y) & 0xff)
    let cell: (PathNode | null)[]
    if (cellKey === this.prevCellKey && this.prevCell !== null) {
      cell = this.prevCell
    } else {
      let existing = this.cells.get(cellKey)
      if (existing === undefined) {
        existing = new Array<PathNode | null>(AbstractNodeCostSearch.CELL_SIZE).fill(null)
        this.cells.set(cellKey, existing)
      }
      cell = existing
      this.prevCell = cell
      this.prevCellKey = cellKey
    }
    const index =
      ((y & ((1 << AbstractNodeCostSearch.CELL_BITS_Y) - 1)) << (AbstractNodeCostSearch.CELL_BITS_X + AbstractNodeCostSearch.CELL_BITS_Z)) |
      ((z & ((1 << AbstractNodeCostSearch.CELL_BITS_Z) - 1)) << AbstractNodeCostSearch.CELL_BITS_X) |
      (x & ((1 << AbstractNodeCostSearch.CELL_BITS_X) - 1))
    let node = cell[index]
    if (node === null || node === undefined) {
      node = new PathNode(x, y, z, this.goal)
      cell[index] = node
      this.numNodesCreated++
    }
    return node
  }

  pathToMostRecentNodeConsidered (): IPath | null {
    if (this.mostRecentConsidered === null || this.startNode === null) {
      return null
    }
    return new Path(this.realStart, this.startNode, this.mostRecentConsidered, 0, this.goal, this.context)
  }

  bestPathSoFar (): IPath | null {
    return this.bestSoFarPath(false, 0)
  }

  protected bestSoFarPath (logInfo: boolean, numNodes: number): IPath | null {
    if (this.startNode === null) {
      return null
    }
    let bestDist = 0
    for (let i = 0; i < AbstractNodeCostSearch.COEFFICIENTS.length; i++) {
      const node = this.bestSoFar[i]
      if (node === null || node === undefined) {
        continue
      }
      const dist = this.getDistFromStartSq(node)
      if (dist > bestDist) {
        bestDist = dist
      }
      if (dist > AbstractNodeCostSearch.MIN_DIST_PATH * AbstractNodeCostSearch.MIN_DIST_PATH) {
        if (logInfo) {
          if (AbstractNodeCostSearch.COEFFICIENTS[i]! >= 3) {
            this.logDebug('Warning: cost coefficient is greater than three! Probably means that')
            this.logDebug('the path I found is pretty terrible (like sneak-bridging for dozens of blocks)')
            this.logDebug("But I'm going to do it anyway, because yolo")
          }
          this.logDebug('Path goes for ' + Math.sqrt(dist) + ' blocks')
          this.logDebug('A* cost coefficient ' + AbstractNodeCostSearch.COEFFICIENTS[i])
        }
        return new Path(this.realStart, this.startNode, node, numNodes, this.goal, this.context)
      }
    }
    // instead of returning bestSoFar[0], be less misleading
    // if it actually won't find any path, don't make them think it will by rendering a dark blue that will never actually happen
    if (logInfo) {
      this.logDebug('Even with a cost coefficient of ' + AbstractNodeCostSearch.COEFFICIENTS[AbstractNodeCostSearch.COEFFICIENTS.length - 1] + ", I couldn't get more than " + Math.sqrt(bestDist) + ' blocks')
      this.logDebug('No path found =(')
      this.logDebug('No path found =(')
    }
    return null
  }

  isFinished (): boolean {
    return this.isFinishedFlag
  }

  getGoal (): Goal {
    return this.goal
  }

  getStart (): BetterBlockPos {
    return new BetterBlockPos(this.startX, this.startY, this.startZ)
  }

  protected mapSize (): number {
    return this.numNodesCreated
  }
}
