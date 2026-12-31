import { describe, expect, it } from 'vitest'
import { IPath } from '../../../src/api/pathing/calc/IPath'
import { SplicedPath } from '../../../src/pathing/path/SplicedPath'
import { BetterBlockPos } from '../../../src/api/utils/BetterBlockPos'
import { GoalBlock } from '../../../src/api/pathing/goals/GoalBlock'
import { Settings } from '../../../src/api/Settings'
import type { IMovement } from '../../../src/api/pathing/movement/IMovement'
import type { MovementStatus } from '../../../src/api/pathing/movement/MovementStatus'
import type { Goal } from '../../../src/api/pathing/goals/Goal'

function movement (src: BetterBlockPos, dest: BetterBlockPos): IMovement {
  return {
    getCost: () => 1,
    update: () => ({} as MovementStatus),
    reset: () => {},
    resetBlockCache: () => {},
    safeToCancel: () => true,
    calculatedWhileLoaded: () => true,
    getSrc: () => src,
    getDest: () => dest,
    getDirection: () => dest
  } as unknown as IMovement
}

class FakePath extends IPath {
  private readonly positionsList: BetterBlockPos[]
  private readonly movementsList: IMovement[]
  private readonly goal: Goal
  private readonly settingsInstance = new Settings()

  constructor (coords: [number, number, number][]) {
    super()
    this.positionsList = coords.map(([x, y, z]) => new BetterBlockPos(x, y, z))
    this.movementsList = []
    for (let i = 0; i < this.positionsList.length - 1; i++) {
      this.movementsList.push(movement(this.positionsList[i]!, this.positionsList[i + 1]!))
    }
    this.goal = new GoalBlock(0, 64, 0)
  }

  settings (): Settings {
    return this.settingsInstance
  }

  movements (): IMovement[] { return this.movementsList }
  positions (): BetterBlockPos[] { return this.positionsList }
  getGoal (): Goal { return this.goal }
  getNumNodesConsidered (): number { return 7 }
}

describe('SplicedPath.trySplice', () => {
  const a = new FakePath([[0, 64, 0], [1, 64, 0], [2, 64, 0]])
  const b = new FakePath([[2, 64, 0], [3, 64, 0], [4, 64, 0]])

  it('splices two paths sharing an endpoint', () => {
    const spliced = SplicedPath.trySplice(a, b, false)!
    expect(spliced).not.toBeNull()
    expect(spliced.positions().map(p => p.x)).toEqual([0, 1, 2, 3, 4])
    expect(spliced.movements()).toHaveLength(4)
    expect(spliced.getNumNodesConsidered()).toBe(14)
    expect(spliced.getGoal()).toBe(a.getGoal())
  })

  it('refuses paths that do not meet', () => {
    const c = new FakePath([[3, 64, 0], [4, 64, 0]])
    expect(SplicedPath.trySplice(a, c, false)).toBeNull()
    expect(SplicedPath.trySplice(null, b, false)).toBeNull()
  })

  it('cuts the overlap when allowed', () => {
    const first = new FakePath([[0, 64, 0], [1, 64, 0], [2, 64, 0]])
    const second = new FakePath([[2, 64, 0], [1, 64, 0], [3, 64, 0]])
    expect(SplicedPath.trySplice(first, second, false)).toBeNull()
    const spliced = SplicedPath.trySplice(first, second, true)!
    expect(spliced.positions().map(p => p.x)).toEqual([0, 1, 3])
    expect(spliced.movements()).toHaveLength(2)
  })
})
