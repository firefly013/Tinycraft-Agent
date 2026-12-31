// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/calc/AStarPathFinder.java

import { AbstractNodeCostSearch } from './AbstractNodeCostSearch'
import { Path } from './Path'
import { BinaryHeapOpenSet } from './openset/BinaryHeapOpenSet'
import { COST_INF } from '../../api/pathing/movement/ActionCosts'
import { Moves } from '../movement/Moves'
import { MutableMoveResult } from '../../utils/pathing/MutableMoveResult'
import { goalIsInGoal, maybeCensor } from '../../api/pathing/goals/goalSupport'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import type { Favoring } from '../../utils/pathing/Favoring'
import type { CalculationContext } from '../movement/CalculationContext'
import type { IPath } from '../../api/pathing/calc/IPath'
import type { Goal } from '../../api/pathing/goals/Goal'

/**
 * The actual A* pathfinding
 *
 * @author leijurv
 */
export class AStarPathFinder extends AbstractNodeCostSearch {
  private readonly favoring: Favoring
  private readonly calcContext: CalculationContext

  // how much the last calculate0 chewed through. written at the end because the loop likes its locals
  numNodesConsidered = 0
  numMovementsConsidered = 0

  constructor (
    realStart: BetterBlockPos,
    startX: number,
    startY: number,
    startZ: number,
    goal: Goal,
    favoring: Favoring,
    context: CalculationContext
  ) {
    super(realStart, startX, startY, startZ, goal, context)
    this.favoring = favoring
    this.calcContext = context
  }

  protected override calculate0 (primaryTimeout: number, failureTimeout: number): IPath | null {
    const settings = this.calcContext.settings
    const minY = this.calcContext.minY
    const maxY = this.calcContext.maxY
    const startNode = this.getNodeAtPosition(this.startX, this.startY, this.startZ)
    this.startNode = startNode
    startNode.cost = 0
    startNode.combinedCost = startNode.estimatedCostToGoal
    const openSet = new BinaryHeapOpenSet()
    openSet.insert(startNode)
    // keep track of the best node by the metric of (estimatedCostToGoal + cost / COEFFICIENTS[i])
    const bestHeuristicSoFar: number[] = new Array<number>(AbstractNodeCostSearch.COEFFICIENTS.length)
    for (let i = 0; i < bestHeuristicSoFar.length; i++) {
      bestHeuristicSoFar[i] = startNode.estimatedCostToGoal
      this.bestSoFar[i] = startNode
    }
    const res = new MutableMoveResult()
    const worldBorder = this.calcContext.worldBorder
    const startTime = Date.now()
    const slowPath = settings.slowPath.value
    if (slowPath) {
      this.logDebug('slowPath is on, path timeout will be ' + settings.slowPathTimeoutMS.value + 'ms instead of ' + primaryTimeout + 'ms')
    }
    const primaryTimeoutTime = startTime + (slowPath ? settings.slowPathTimeoutMS.value : primaryTimeout)
    const failureTimeoutTime = startTime + (slowPath ? settings.slowPathTimeoutMS.value : failureTimeout)
    let failing = true
    let timedOut = false
    let progressDirty = false
    let numNodes = 0
    let numMovementsConsidered = 0
    let numEmptyChunk = 0
    const isFavoring = !this.favoring.isEmpty()
    const timeCheckInterval = 1 << 6
    // grab all settings beforehand so that changing settings during pathing doesn't cause a crash or unpredictable behavior
    const pathingMaxChunkBorderFetch = settings.pathingMaxChunkBorderFetch.value
    const minimumImprovement = settings.minimumImprovementRepropagation.value ? AbstractNodeCostSearch.MIN_IMPROVEMENT : 0
    const allMoves = Moves.values()
    while (!openSet.isEmpty() && numEmptyChunk < pathingMaxChunkBorderFetch && !this.cancelRequested && !this.isCancelledExternally()) {
      if ((numNodes & (timeCheckInterval - 1)) === 0) { // only call this once every 64 nodes (about half a millisecond)
        if (progressDirty) {
          progressDirty = false
          this.progressCallback?.()
        }
        const now = Date.now() // since nanoTime is slow on windows (takes many microseconds)
        if (now - failureTimeoutTime >= 0 || (!failing && now - primaryTimeoutTime >= 0)) {
          timedOut = true
          break
        }
      }
      if (slowPath) {
        sleepSync(settings.slowPathTimeDelayMS.value)
      }
      const currentNode = openSet.removeLowest()!
      this.mostRecentConsidered = currentNode
      numNodes++
      if (goalIsInGoal(this.goal, currentNode.x, currentNode.y, currentNode.z, this.calcContext.world)) {
        this.numNodesConsidered = numNodes
        this.numMovementsConsidered = numMovementsConsidered
        this.logDebug('Took ' + (Date.now() - startTime) + 'ms, ' + numMovementsConsidered + ' movements considered')
        return new Path(this.realStart, startNode, currentNode, numNodes, this.goal, this.calcContext)
      }
      for (const moves of allMoves) {
        const newX = currentNode.x + moves.xOffset
        const newZ = currentNode.z + moves.zOffset
        if (
          ((newX >> 4) !== (currentNode.x >> 4) || (newZ >> 4) !== (currentNode.z >> 4)) &&
          !this.calcContext.isLoaded(newX, newZ)
        ) {
          // only need to check if the destination is a loaded chunk if it's in a different chunk than the start of the movement
          if (!moves.dynamicXZ) { // only increment the counter if the movement would have gone out of bounds guaranteed
            numEmptyChunk++
          }
          continue
        }
        if (!moves.dynamicXZ && !worldBorder.entirelyContains(newX, newZ)) {
          continue
        }
        if (currentNode.y + moves.yOffset > maxY || currentNode.y + moves.yOffset < minY) {
          continue
        }
        res.reset()
        moves.apply(this.calcContext, currentNode.x, currentNode.y, currentNode.z, res)
        numMovementsConsidered++
        let actionCost = res.cost
        if (actionCost >= COST_INF) {
          continue
        }
        if (actionCost <= 0 || Number.isNaN(actionCost)) {
          throw new Error(
            `${String(moves)} from ${maybeCensor(currentNode.x)} ${maybeCensor(currentNode.y)} ${maybeCensor(currentNode.z)} calculated implausible cost ${actionCost}`
          )
        }
        // check destination after verifying it's not COST_INF -- some movements return COST_INF without adjusting the destination
        if (moves.dynamicXZ && !worldBorder.entirelyContains(res.x, res.z)) { // see issue #218
          continue
        }
        if (!moves.dynamicXZ && (res.x !== newX || res.z !== newZ)) {
          throw new Error(
            `${String(moves)} from ${maybeCensor(currentNode.x)} ${maybeCensor(currentNode.y)} ${maybeCensor(currentNode.z)} ended at x z ${maybeCensor(res.x)} ${maybeCensor(res.z)} instead of ${maybeCensor(newX)} ${maybeCensor(newZ)}`
          )
        }
        if (!moves.dynamicY && res.y !== currentNode.y + moves.yOffset) {
          throw new Error(
            `${String(moves)} from ${maybeCensor(currentNode.x)} ${maybeCensor(currentNode.y)} ${maybeCensor(currentNode.z)} ended at y ${maybeCensor(res.y)} instead of ${maybeCensor(currentNode.y + moves.yOffset)}`
          )
        }
        const hashCode = BetterBlockPos.longHash(res.x, res.y, res.z)
        const neighbor = this.getNodeAtPosition(res.x, res.y, res.z)
        if (isFavoring) {
          // see issue #18
          // favoring only cares where you end up, not where you came from
          // so look it up once per node instead of 22 times
          if (neighbor.favor === 0) {
            neighbor.favor = this.favoring.calculate(hashCode)
          }
          actionCost *= neighbor.favor
        }
        const tentativeCost = currentNode.cost + actionCost
        if (neighbor.cost - tentativeCost > minimumImprovement) {
          neighbor.previous = currentNode
          neighbor.cost = tentativeCost
          neighbor.combinedCost = tentativeCost + neighbor.estimatedCostToGoal
          if (neighbor.isOpen()) {
            openSet.update(neighbor)
          } else {
            openSet.insert(neighbor) // dont double count, dont insert into open set if it's already there
          }
          for (let i = 0; i < AbstractNodeCostSearch.COEFFICIENTS.length; i++) {
            const heuristic = neighbor.estimatedCostToGoal + neighbor.cost * AbstractNodeCostSearch.INVERSE_COEFFICIENTS[i]!
            if (bestHeuristicSoFar[i]! - heuristic > minimumImprovement) {
              bestHeuristicSoFar[i] = heuristic
              this.bestSoFar[i] = neighbor
              if (i === 0) {
                progressDirty = true
              }
              if (failing && this.getDistFromStartSq(neighbor) > AbstractNodeCostSearch.MIN_DIST_PATH * AbstractNodeCostSearch.MIN_DIST_PATH) {
                failing = false
              }
            }
          }
        }
      }
    }
    this.numNodesConsidered = numNodes
    this.numMovementsConsidered = numMovementsConsidered
    if (this.cancelRequested || this.isCancelledExternally()) {
      // Mark cancelRequested so calculate() reports CANCELLATION instead of FAILURE.
      this.cancelRequested = true
      return null
    }
    this.failureReason = timedOut ? 'timeout' : 'exhausted'
    this.logDebug(numMovementsConsidered + ' movements considered')
    this.logDebug('Open set size: ' + openSet.size())
    this.logDebug('PathNode map size: ' + this.mapSize())
    const elapsed = Date.now() - startTime
    this.logDebug(Math.trunc(numNodes * 1.0 / (elapsed / 1000)) + ' nodes per second')
    const result = this.bestSoFarPath(true, numNodes)
    if (result !== null) {
      this.logDebug('Took ' + elapsed + 'ms, ' + numMovementsConsidered + ' movements considered')
    }
    return result
  }
}

function sleepSync (ms: number): void {
  if (ms <= 0) return
  const shared = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(shared, 0, 0, ms)
}
