// Ported from Baritone (LGPL-3.0): src/test/java/baritone/process/elytra/pathfinder/RaytraceTest.java
import { describe, expect, it } from 'vitest'
import { NetherPathfinder, type CacheMiss } from '../../../../src/process/elytra/pathfinder/NetherPathfinder'
import { Raytracer } from '../../../../src/process/elytra/pathfinder/Raytracer'
import * as Oracle from './oracle'

describe('Raytracer', () => {
  it('everyOracleRayAgreesWithTheNativeRaytracer', () => {
    const rays = Oracle.rays()
    expect(rays.length).toBe(4000)
    const ctx = Oracle.generatedWorld(16)
    let wrongHit = 0
    let wrongWhere = 0
    for (const r of rays) {
      const hit = Raytracer.raytrace(ctx, r.from[0], r.from[1], r.from[2], r.to[0], r.to[1], r.to[2], NetherPathfinder.CacheMiss.SOLID)
      if ((hit !== null) !== r.hit) {
        wrongHit++
      } else if (hit !== null && (hit.x !== r.where[0] || hit.y !== r.where[1] || hit.z !== r.where[2])) {
        wrongWhere++
      }
    }
    expect(wrongHit, 'rays that hit where the native raytracer missed, or the other way round').toBe(0)
    expect(wrongWhere, "hits at a different position than the native raytracer's").toBe(0)
  })

  it('nothingToHitInAirMode', () => {
    const ctx = new NetherPathfinder(1, null, NetherPathfinder.Dimension.NETHER, 128)
    expect(visible(ctx, NetherPathfinder.CacheMiss.AIR, 0.5, 64.5, 0.5, 300.5, 20.5, -200.5)).toBe(true)
  })

  it('unknownChunksAreWallsInSolidMode', () => {
    const ctx = new NetherPathfinder(1, null, NetherPathfinder.Dimension.NETHER, 128)
    const hit = Raytracer.raytrace(ctx, 0.5, 64.5, 0.5, 30.5, 64.5, 0.5, NetherPathfinder.CacheMiss.SOLID)
    expect(hit).not.toBeNull()
    // the origin is inside the solid, so the hit is the origin
    expect(hit!.x).toBe(0.5)
    expect(hit!.y).toBe(64.5)
    expect(hit!.z).toBe(0.5)
  })

  it('hitsTheFaceOfABlock', () => {
    const ctx = new NetherPathfinder(1, null, NetherPathfinder.Dimension.NETHER, 128)
    const chunk = ctx.allocateAndInsertChunk(0, 0)
    chunk.setBlock(8, 64, 8, true)
    let hit = Raytracer.raytrace(ctx, 2.5, 64.5, 8.5, 14.5, 64.5, 8.5, NetherPathfinder.CacheMiss.AIR)
    expect(hit).not.toBeNull()
    expect(Math.abs(hit!.x - 8.0)).toBeLessThanOrEqual(1e-9)
    expect(Math.abs(hit!.y - 64.5)).toBeLessThanOrEqual(1e-9)
    expect(Math.abs(hit!.z - 8.5)).toBeLessThanOrEqual(1e-9)
    // and from the other side
    hit = Raytracer.raytrace(ctx, 14.5, 64.5, 8.5, 2.5, 64.5, 8.5, NetherPathfinder.CacheMiss.AIR)
    expect(hit).not.toBeNull()
    expect(Math.abs(hit!.x - 9.0)).toBeLessThanOrEqual(1e-9)
    // a ray that stops short of it
    expect(visible(ctx, NetherPathfinder.CacheMiss.AIR, 2.5, 64.5, 8.5, 7.5, 64.5, 8.5)).toBe(true)
    // a ray past it in another row
    expect(visible(ctx, NetherPathfinder.CacheMiss.AIR, 2.5, 64.5, 9.5, 14.5, 64.5, 9.5)).toBe(true)
  })

  it('crossesChunkAndSlabBoundaries', () => {
    const ctx = new NetherPathfinder(1, null, NetherPathfinder.Dimension.NETHER, 128)
    ctx.allocateAndInsertChunk(0, 0)
    ctx.allocateAndInsertChunk(1, 0)
    ctx.allocateAndInsertChunk(2, 0).setBlock(3, 70, 4, true)
    expect(visible(ctx, NetherPathfinder.CacheMiss.AIR, 1.5, 40.5, 4.5, 34.5, 70.5, 4.5)).toBe(true)
    expect(visible(ctx, NetherPathfinder.CacheMiss.AIR, 1.5, 40.5, 4.5, 36.5, 70.5, 4.5)).toBe(false)
    expect(visible(ctx, NetherPathfinder.CacheMiss.AIR, 36.5, 70.5, 4.5, 1.5, 40.5, 4.5)).toBe(false)
  })

  it('theRayThatEndedTheNativeProcessTerminates', () => {
    // nether-pathfinder issue 23: an end exactly on a chunk corner
    const ctx = new NetherPathfinder(1, null, NetherPathfinder.Dimension.NETHER, 128)
    expect(visible(ctx, NetherPathfinder.CacheMiss.AIR, 386.7112215521066, 137.40911926818373, 7.0554159455922285, 416.0, 142.0, 0.0)).toBe(true)
    expect(visible(ctx, NetherPathfinder.CacheMiss.SOLID, 386.7112215521066, 137.40911926818373, 7.0554159455922285, 416.0, 142.0, 0.0)).toBe(false)
  })

  it('eachRayAnswersOnItsOwn', () => {
    const ctx = new NetherPathfinder(1, null, NetherPathfinder.Dimension.NETHER, 128)
    ctx.allocateAndInsertChunk(0, 0).setBlock(8, 64, 8, true)
    // through the block, past it in another row, and stopping short of it
    expect(visible(ctx, NetherPathfinder.CacheMiss.AIR, 2.5, 64.5, 8.5, 14.5, 64.5, 8.5)).toBe(false)
    expect(visible(ctx, NetherPathfinder.CacheMiss.AIR, 2.5, 64.5, 9.5, 14.5, 64.5, 9.5)).toBe(true)
    expect(visible(ctx, NetherPathfinder.CacheMiss.AIR, 2.5, 64.5, 8.5, 7.5, 64.5, 8.5)).toBe(true)
  })
})

/** Whether the ray reaches its end: the pathfinder's old isVisible, one ray at a time now. */
function visible (ctx: NetherPathfinder, mode: CacheMiss, x1: number, y1: number, z1: number, x2: number, y2: number, z2: number): boolean {
  return Raytracer.raytrace(ctx, x1, y1, z1, x2, y2, z2, mode) === null
}
