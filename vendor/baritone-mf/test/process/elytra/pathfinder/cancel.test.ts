// Ported from Baritone (LGPL-3.0): src/test/java/baritone/process/elytra/pathfinder/CancelTest.java
import { describe, expect, it } from 'vitest'
import { NetherPathfinder } from '../../../../src/process/elytra/pathfinder/NetherPathfinder'
import { PathSegment } from '../../../../src/process/elytra/pathfinder/PathSegment'
import * as Oracle from './oracle'

describe('Cancel', () => {
  const NETHER = NetherPathfinder.Dimension.NETHER

  function context (): NetherPathfinder {
    return new NetherPathfinder(Oracle.SEED, null, NETHER, 128)
  }

  /**
   * The search PathFindTest uses to fill half a second: real terrain, far enough away that it
   * cannot arrive. Left alone it returns an unfinished segment once the primary timeout is up,
   * so "returned null quickly" means cancelled and nothing else.
   */
  function longSearch (ctx: NetherPathfinder): PathSegment | null {
    return ctx.pathFind(0, 50, 0, 100_000, 50, 0, true, false, 0, false, 1.0)
  }

  /** A few hundred blocks through known-empty chunks, which finishes in well under a second. */
  function shortSearch (ctx: NetherPathfinder): PathSegment | null {
    return ctx.pathFind(0, 60, 0, 500, 60, 0, true, false, 10_000, true, 8.0)
  }

  it('aCancelThatArrivesBeforeTheSearchStartsStillStopsIt', { timeout: 60_000 }, () => {
    // This is the cancel destroy() sends. It can land while a search is still queued behind the
    // pathfinder's lock: clearing the flag as a search started used to drop it, and that search
    // then ran on with the context already torn down, holding the lock the game thread wants.
    const ctx = context()
    expect(ctx.cancel(), 'nothing has asked it to stop yet').toBe(false)

    const t0 = Date.now()
    const segment = longSearch(ctx)
    const ms = Date.now() - t0

    expect(segment, 'a cancelled search has no path').toBeNull()
    expect(ms, `gave up at once rather than running the search out, took ${ms} ms`).toBeLessThan(400)
  })

  it('aCancelAppliesToOneSearchAndNotTheNext', { timeout: 60_000 }, () => {
    // The search that was cancelled clears the flag on its way out, so the next one starts
    // clean. Without that, one cancel would kill every later search on the same context.
    const ctx = context()
    ctx.cancel()
    expect(longSearch(ctx), 'the first search after the cancel is the one it stops').toBeNull()

    const segment = shortSearch(ctx)
    expect(segment, 'the search after a cancelled one runs normally').not.toBeNull()
    expect(segment!.finished).toBe(true)
  })

  it('aSearchThatFinishesLeavesTheFlagClear', { timeout: 60_000 }, () => {
    const ctx = context()
    expect(shortSearch(ctx)).not.toBeNull()
    // getAndSet reports what it replaced, so a false here says the flag was down
    expect(ctx.cancel(), 'a completed search did not leave the flag set').toBe(false)
  })
})
