// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/calc/Path.java

import { PathBase } from '../../utils/pathing/PathBase'
import { PathNode } from './PathNode'
import { Moves } from '../movement/Moves'
import { CutoffPath } from '../path/CutoffPath'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import type { Goal } from '../../api/pathing/goals/Goal'
import type { IPath } from '../../api/pathing/calc/IPath'
import type { IMovement } from '../../api/pathing/movement/IMovement'
import type { CalculationContext } from '../movement/CalculationContext'
import type { Settings } from '../../api/Settings'

/**
 * A node based implementation of IPath
 *
 * @author leijurv
 */
export class Path extends PathBase {
  /** The start position of this path */
  private readonly start: BetterBlockPos

  /** The end position of this path */
  private readonly end: BetterBlockPos

  /**
   * The blocks on the path. Guaranteed that path.get(0) equals start and
   * path.get(path.size()-1) equals end
   */
  private readonly path: BetterBlockPos[]

  private readonly movementsList: IMovement[] = []

  private readonly nodes: PathNode[]

  private readonly goal: Goal

  private readonly numNodes: number

  private readonly context: CalculationContext

  private verified = false

  constructor (
    realStart: BetterBlockPos,
    start: PathNode,
    end: PathNode,
    numNodes: number,
    goal: Goal,
    context: CalculationContext
  ) {
    super()
    this.end = new BetterBlockPos(end.x, end.y, end.z)
    this.numNodes = numNodes
    this.goal = goal
    this.context = context

    let current: PathNode | null = end
    const tempPath: BetterBlockPos[] = []
    const tempNodes: PathNode[] = []
    while (current !== null) {
      tempNodes.push(current)
      tempPath.push(new BetterBlockPos(current.x, current.y, current.z))
      current = current.previous
    }

    // If the position the player is at is different from the position we told A* to start from,
    // and A* gave us no movements, then add a fake node that will allow a movement to be created
    // that gets us to the single position in the path.
    // See PathingBehavior#createPathfinder and https://github.com/cabaletta/baritone/pull/4519
    const startNodePos = new BetterBlockPos(start.x, start.y, start.z)
    if (!realStart.equals(startNodePos) && start.equals(end)) {
      this.start = realStart
      const fakeNode = new PathNode(realStart.x, realStart.y, realStart.z, goal)
      fakeNode.cost = 0
      tempNodes.push(fakeNode)
      tempPath.push(realStart)
    } else {
      this.start = startNodePos
    }

    // Nodes are traversed last to first so we need to reverse the list
    this.path = tempPath.reverse()
    this.nodes = tempNodes.reverse()
  }

  protected override settings (): Settings | null {
    return this.context.settings
  }

  protected override goalWorld (): CalculationContext['world'] {
    return this.context.world
  }

  getGoal (): Goal {
    return this.goal
  }

  private assembleMovements (): boolean {
    if (this.path.length === 0 || this.movementsList.length !== 0) {
      throw new Error('Path must not be empty')
    }
    for (let i = 0; i < this.path.length - 1; i++) {
      const cost = this.nodes[i + 1]!.cost - this.nodes[i]!.cost
      const move = this.runBackwards(this.path[i]!, this.path[i + 1]!, cost)
      if (move === null) {
        return true
      } else {
        this.movementsList.push(move)
      }
    }
    return false
  }

  private runBackwards (src: BetterBlockPos, dest: BetterBlockPos, cost: number): IMovement | null {
    for (const moves of Moves.values()) {
      const move = moves.apply0(this.context, src)
      if (move.getDest().equals(dest)) {
        // have to calculate the cost at calculation time so we can accurately judge whether a cost increase happened between cached calculation and real execution
        // however, taking into account possible favoring that could skew the node cost, we really want the stricter limit of the two
        // so we take the minimum of the path node cost difference, and the calculated cost
        move.override(Math.min(move.calculateCost(this.context), cost))
        return move
      }
    }
    // this is no longer called from bestPathSoFar, now it's in postprocessing
    if (this.context.settings.chatDebug.value) {
      console.debug('Movement became impossible during calculation ' + String(src) + ' ' + String(dest))
    }
    return null
  }

  override postProcess (): IPath {
    if (this.verified) {
      throw new Error('Path must not be verified twice')
    }
    this.verified = true
    const failed = this.assembleMovements()
    for (const move of this.movementsList) {
      // Movement base exposes checkLoadedChunk; the IMovement interface does not.
      ;(move as unknown as { checkLoadedChunk(context: CalculationContext): void }).checkLoadedChunk(this.context)
    }

    if (failed) { // at least one movement became impossible during calculation
      const res = new CutoffPath(this, this.movements().length)
      if (res.movements().length !== this.movementsList.length) {
        throw new Error('Path has wrong size after cutoff')
      }
      return res
    }
    // more post processing here
    this.sanityCheck()
    return this
  }

  movements (): IMovement[] {
    if (!this.verified) {
      // edge case note: this is called during verification
      throw new Error('Path not yet verified')
    }
    return this.movementsList
  }

  positions (): BetterBlockPos[] {
    return this.path
  }

  getNumNodesConsidered (): number {
    return this.numNodes
  }

  override getSrc (): BetterBlockPos {
    return this.start
  }

  override getDest (): BetterBlockPos {
    return this.end
  }
}
