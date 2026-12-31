// Ported from Baritone (LGPL-3.0): src/test/java/baritone/process/elytra/ElytraHitboxTest.java
import { describe, expect, it } from 'vitest'
import { AABB } from '../../../src/api/utils/AABB'

/**
 * Tests for AABB collision volume behavior in elytra flight simulation.
 * Verifies that expandTowards produces correct swept volumes for all
 * motion vector directions, preventing both tunneling (#5049) and
 * hitbox collapse (#5047).
 */
describe('ElytraHitbox', () => {
  it('expands swept volume with positive motion vectors', () => {
    const hitbox = new AABB(0, 0, 0, 0.6, 1.8, 0.6)
    const expanded = hitbox.expandTowards(2, 0, 3)

    expect(expanded.minX).toBeLessThanOrEqual(hitbox.minX)
    expect(expanded.maxX).toBeGreaterThanOrEqual(hitbox.maxX + 2)
    expect(expanded.minZ).toBeLessThanOrEqual(hitbox.minZ)
    expect(expanded.maxZ).toBeGreaterThanOrEqual(hitbox.maxZ + 3)
    expect(expanded.minY).toBe(hitbox.minY)
    expect(expanded.maxY).toBe(hitbox.maxY)
    expect(expanded.minX).toBeLessThan(expanded.maxX)
    expect(expanded.minY).toBeLessThan(expanded.maxY)
    expect(expanded.minZ).toBeLessThan(expanded.maxZ)
  })

  it('extends only the moving axis for zero motion on other axes', () => {
    const hitbox = new AABB(0, 0, 0, 0.6, 1.8, 0.6)
    const expanded = hitbox.expandTowards(2, 0, 0)

    expect(expanded.maxX).toBeGreaterThanOrEqual(hitbox.maxX + 2)
    expect(expanded.minY).toBe(hitbox.minY)
    expect(expanded.maxY).toBe(hitbox.maxY)
    expect(expanded.minZ).toBe(hitbox.minZ)
    expect(expanded.maxZ).toBe(hitbox.maxZ)
    expect(expanded.minX).toBeLessThan(expanded.maxX)
    expect(expanded.minY).toBeLessThan(expanded.maxY)
    expect(expanded.minZ).toBeLessThan(expanded.maxZ)
  })

  it('handles negative motion vectors without collapsing (#5047)', () => {
    const hitbox = new AABB(5, 10, 5, 5.6, 11.8, 5.6)
    const expanded = hitbox.expandTowards(-2, -1, -3)

    expect(expanded.minX).toBeLessThan(hitbox.minX)
    expect(expanded.minY).toBeLessThan(hitbox.minY)
    expect(expanded.minZ).toBeLessThan(hitbox.minZ)
    expect(expanded.minX).toBeLessThan(expanded.maxX)
    expect(expanded.minY).toBeLessThan(expanded.maxY)
    expect(expanded.minZ).toBeLessThan(expanded.maxZ)
  })

  it('handles mixed positive/negative motion', () => {
    const hitbox = new AABB(0, 5, 0, 0.6, 6.8, 0.6)
    const expanded = hitbox.expandTowards(2, -1, 0)

    expect(expanded.maxX).toBeGreaterThanOrEqual(hitbox.maxX + 2)
    expect(expanded.minY).toBeLessThan(hitbox.minY)
    expect(expanded.minZ).toBe(hitbox.minZ)
    expect(expanded.maxZ).toBe(hitbox.maxZ)
    expect(expanded.minX).toBeLessThan(expanded.maxX)
    expect(expanded.minY).toBeLessThan(expanded.maxY)
    expect(expanded.minZ).toBeLessThan(expanded.maxZ)
  })

  it('produces valid AABBs with the inflate(0.01) safety padding for all directions', () => {
    const hitbox = new AABB(0, 0, 0, 0.6, 1.8, 0.6)

    const posMotion = hitbox.expandTowards(2, 0, 3).inflate(0.01)
    expect(posMotion.minX).toBeLessThan(posMotion.maxX)
    expect(posMotion.minY).toBeLessThan(posMotion.maxY)
    expect(posMotion.minZ).toBeLessThan(posMotion.maxZ)

    const negMotion = hitbox.expandTowards(-2, -1, -3).inflate(0.01)
    expect(negMotion.minX).toBeLessThan(negMotion.maxX)
    expect(negMotion.minY).toBeLessThan(negMotion.maxY)
    expect(negMotion.minZ).toBeLessThan(negMotion.maxZ)

    const zeroMotion = hitbox.expandTowards(0, 0, 0).inflate(0.01)
    expect(zeroMotion.minX).toBeLessThan(zeroMotion.maxX)
    expect(zeroMotion.minY).toBeLessThan(zeroMotion.maxY)
    expect(zeroMotion.minZ).toBeLessThan(zeroMotion.maxZ)
  })

  it('supports inflate(dx, dy, dz) and move', () => {
    const hitbox = new AABB(0, 0, 0, 0.6, 1.8, 0.6)
    const inflated = hitbox.inflate(1, 2, 3)
    expect([inflated.minX, inflated.minY, inflated.minZ, inflated.maxX, inflated.maxY, inflated.maxZ])
      .toEqual([-1, -2, -3, 1.6, 3.8, 3.6])
    const moved = hitbox.move(1, 2, 3)
    expect([moved.minX, moved.minY, moved.minZ, moved.maxX, moved.maxY, moved.maxZ])
      .toEqual([1, 2, 3, 1.6, 3.8, 3.6])
    expect(hitbox.equals(new AABB(0, 0, 0, 0.6, 1.8, 0.6))).toBe(true)
    expect(hitbox.equals(moved)).toBe(false)
  })
})
