// Ported from Baritone (LGPL-3.0): src/main/java/baritone/pathing/path/SplicedPath.java

import { PathBase } from '../../utils/pathing/PathBase'
import type { IPath } from '../../api/pathing/calc/IPath'
import type { Goal } from '../../api/pathing/goals/Goal'
import type { IMovement } from '../../api/pathing/movement/IMovement'
import type { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import type { Settings } from '../../api/Settings'

function posKey (pos: BetterBlockPos): string {
  return `${pos.x},${pos.y},${pos.z}`
}

export class SplicedPath extends PathBase {
  private readonly path: BetterBlockPos[]

  private readonly movementsList: IMovement[]

  private readonly numNodes: number

  private readonly goal: Goal

  private readonly settingsProvider: () => Settings | null

  private constructor (
    path: BetterBlockPos[],
    movements: IMovement[],
    numNodesConsidered: number,
    goal: Goal,
    settingsProvider: () => Settings | null
  ) {
    super()
    this.path = path
    this.movementsList = movements
    this.numNodes = numNodesConsidered
    this.goal = goal
    this.settingsProvider = settingsProvider
    this.sanityCheck()
  }

  protected override settings (): Settings | null {
    return this.settingsProvider()
  }

  getGoal (): Goal {
    return this.goal
  }

  movements (): IMovement[] {
    return this.movementsList
  }

  positions (): BetterBlockPos[] {
    return this.path
  }

  getNumNodesConsidered (): number {
    return this.numNodes
  }

  override length (): number {
    return this.path.length
  }

  /** Upstream Optional<SplicedPath> becomes SplicedPath | null. */
  static trySplice (first: IPath | null, second: IPath | null, allowOverlapCutoff: boolean): SplicedPath | null {
    if (second === null || first === null) {
      return null
    }
    if (!first.getDest().equals(second.getSrc())) {
      return null
    }
    const secondPos = new Set<string>()
    for (const pos of second.positions()) {
      secondPos.add(posKey(pos))
    }
    let firstPositionInSecond = -1
    for (let i = 0; i < first.length() - 1; i++) { // overlap in the very last element is fine (and required) so only go up to first.length() - 1
      if (secondPos.has(posKey(first.positions()[i]!))) {
        firstPositionInSecond = i
        break
      }
    }
    if (firstPositionInSecond !== -1) {
      if (!allowOverlapCutoff) {
        return null
      }
    } else {
      firstPositionInSecond = first.length() - 1
    }
    const sharedKey = posKey(first.positions()[firstPositionInSecond]!)
    const positionInSecond = second.positions().findIndex(pos => posKey(pos) === sharedKey)
    if (!allowOverlapCutoff && positionInSecond !== 0) {
      throw new Error('Paths to be spliced are overlapping incorrectly')
    }
    const positions: BetterBlockPos[] = []
    const movements: IMovement[] = []
    positions.push(...first.positions().slice(0, firstPositionInSecond + 1))
    movements.push(...first.movements().slice(0, firstPositionInSecond))

    positions.push(...second.positions().slice(positionInSecond + 1, second.length()))
    movements.push(...second.movements().slice(positionInSecond, second.length() - 1))
    const settingsProvider = () => (first as unknown as { settings?: () => Settings | null }).settings?.() ?? null
    return new SplicedPath(
      positions,
      movements,
      first.getNumNodesConsidered() + second.getNumNodesConsidered(),
      first.getGoal(),
      settingsProvider
    )
  }
}
