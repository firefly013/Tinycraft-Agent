import { describe, expect, it } from 'vitest'
import { GoalBlock } from '../../src/api/pathing/goals/GoalBlock'
import { handleSearchRequest } from '../../src/worker/pathWorker'
import {
  makeContextSnapshot,
  makeSearchMessage,
  makeWorkerState
} from './pathWorkerFixtures'

describe('search failure semantics', () => {
  it('marks a proven exhausted search as failureReason exhausted', () => {
    const state = makeWorkerState([[0, 0]], () => null)
    const result = handleSearchRequest(
      makeSearchMessage(1, [5, 64, 5], new GoalBlock(9, 64, 5), {
        context: makeContextSnapshot(),
        primaryTimeoutMS: 5000,
        failureTimeoutMS: 5000
      }),
      state
    )
    expect(result.status).toBe('failure')
    expect(result.failureReason).toBe('exhausted')
  })

  it('marks a search that stopped on failureTimeoutMS as failureReason timeout', () => {
    const state = makeWorkerState([[-1, -1], [-1, 0], [0, -1], [0, 0]])
    // failureTimeoutMS=0 makes the first time check exit while the open set is still populated.
    const result = handleSearchRequest(
      makeSearchMessage(2, [0, 64, 0], new GoalBlock(10, 64, 0), {
        context: makeContextSnapshot(),
        primaryTimeoutMS: 0,
        failureTimeoutMS: 0
      }),
      state
    )
    expect(result.status).toBe('failure')
    expect(result.failureReason).toBe('timeout')
  })
})
