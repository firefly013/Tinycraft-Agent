// Ported from Baritone (LGPL-3.0): src/test/java/baritone/process/elytra/pathfinder/DegenerateRaysTest.java
import { describe, expect, it } from 'vitest'
import { NetherPathfinder, type CacheMiss } from '../../../../src/process/elytra/pathfinder/NetherPathfinder'
import { Raytracer } from '../../../../src/process/elytra/pathfinder/Raytracer'

describe('DegenerateRays', () => {
  const SOLID = NetherPathfinder.CacheMiss.SOLID

  /** Chunk (0, 0) from the game: section 3 (y 48 to 63) all solid, and one block at (5, 70, 5). */
  function world (): NetherPathfinder {
    const ctx = new NetherPathfinder(1, null, NetherPathfinder.Dimension.NETHER, 128)
    const chunk = ctx.allocateAndInsertChunk(0, 0)
    chunk.fillSection(3, true)
    chunk.setBlock(5, 70, 5, true)
    return ctx
  }

  it('aPointInTheAirIsVisibleFromItself', { timeout: 2000 }, () => {
    const ctx = world()
    expect(visible(ctx, SOLID, 3.5, 71.5, 3.5, 3.5, 71.5, 3.5)).toBe(true)
    expect(Raytracer.raytrace(ctx, 3.5, 71.5, 3.5, 3.5, 71.5, 3.5, SOLID)).toBeNull()
  })

  it('aPointInsideABlockIsAHitAtItself', { timeout: 2000 }, () => {
    const ctx = world()
    expect(visible(ctx, SOLID, 5.5, 70.5, 5.5, 5.5, 70.5, 5.5)).toBe(false)
    const hit = Raytracer.raytrace(ctx, 5.25, 70.5, 5.75, 5.25, 70.5, 5.75, SOLID)
    expect(hit).not.toBeNull()
    expect(hit!.x).toBe(5.25)
    expect(hit!.y).toBe(70.5)
    expect(hit!.z).toBe(5.75)
    // a point outside the world is in the air, as a ray there is
    expect(visible(ctx, SOLID, 5.5, 400.0, 5.5, 5.5, 400.0, 5.5)).toBe(true)
  })

  it('aCoordinateThatIsNotFiniteIsRefused', { timeout: 2000 }, () => {
    const ctx = world()
    const bad = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]
    for (const v of bad) {
      for (let axis = 0; axis < 6; axis++) {
        const p = [3.5, 71.5, 3.5, 8.5, 71.5, 8.5]
        p[axis] = v
        expect(() => visible(ctx, SOLID, p[0]!, p[1]!, p[2]!, p[3]!, p[4]!, p[5]!), `accepted ${v} at ${axis}`).toThrow()
      }
    }
    // both ends infinite: the length is NaN rather than infinite
    expect(() => visible(ctx, SOLID, Number.POSITIVE_INFINITY, 71.5, 3.5, Number.POSITIVE_INFINITY, 71.5, 8.5)).toThrow()
  })

  it('aRayEndingOnAVoxelCornerInTheAirAnswersLikeOneEndingJustInside', { timeout: 5000 }, () => {
    // Every node of a flight path is a corner inside its air cube, like (8, 68, 8) here, four
    // blocks above the solid section and clear of the block at (5, 70, 5).
    const ctx = world()
    let checked = 0
    for (let ox = 0.3; ox < 16; ox += 1.7) {
      for (let oz = 0.7; oz < 16; oz += 1.9) {
        for (let oy = 40.2; oy < 100; oy += 4.9) {
          const exact = visible(ctx, SOLID, ox, oy, oz, 8.0, 68.0, 8.0)
          const nudge = 1e-6
          const inside = visible(ctx, SOLID, ox, oy, oz,
            8.0 + (ox < 8.0 ? -nudge : nudge), 68.0 + (oy < 68.0 ? -nudge : nudge), 8.0 + (oz < 8.0 ? -nudge : nudge))
          expect(exact, `from ${ox}, ${oy}, ${oz}`).toBe(inside)
          checked++
        }
      }
    }
    expect(checked).toBeGreaterThan(500)
  })

  it('aRayEndingOnACornerOfASolidBlockAnswers', { timeout: 5000 }, () => {
    // (8, 64, 8) is on the solid section's top face. Whether a ray that ends there grazes the
    // section is a tie that rounding settles either way; what matters is that it answers.
    // The native library sometimes stepped into a node the ray never entered and exited.
    const ctx = world()
    let blocked = 0
    let clear = 0
    for (let ox = 0.3; ox < 16; ox += 1.7) {
      for (let oz = 0.7; oz < 16; oz += 1.9) {
        for (let oy = 64.2; oy < 100; oy += 4.9) {
          if (visible(ctx, SOLID, ox, oy, oz, 8.0, 64.0, 8.0)) clear++
          else blocked++
        }
      }
    }
    expect(clear > 0 && clear + blocked > 300, `some answers of each kind: ${clear} clear, ${blocked} blocked`).toBe(true)
  })

  it('aPointAmongOtherRaysIsAnsweredLikeAnyOther', { timeout: 2000 }, () => {
    const ctx = world()
    // a point, a ray through the block, a clear ray
    expect(Raytracer.raytrace(ctx, 3.5, 71.5, 3.5, 3.5, 71.5, 3.5, SOLID)).toBeNull()
    expect(Raytracer.raytrace(ctx, 2.5, 70.5, 5.5, 8.5, 70.5, 5.5, SOLID)).not.toBeNull()
    expect(Raytracer.raytrace(ctx, 2.5, 75.5, 2.5, 8.5, 75.5, 8.5, SOLID)).toBeNull()
  })

  /** Whether the ray reaches its end: the pathfinder's old isVisible, one ray at a time now. */
  function visible (ctx: NetherPathfinder, mode: CacheMiss, x1: number, y1: number, z1: number, x2: number, y2: number, z2: number): boolean {
    return Raytracer.raytrace(ctx, x1, y1, z1, x2, y2, z2, mode) === null
  }
})
