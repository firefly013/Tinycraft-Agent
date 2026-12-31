import { describe, expect, it } from 'vitest'
import { Rotation } from '../../../src/api/utils/Rotation'

describe('Rotation', () => {
  it('exposes yaw and pitch', () => {
    const rotation = new Rotation(10, -20)
    expect(rotation.getYaw()).toBe(10)
    expect(rotation.getPitch()).toBe(-20)
  })

  it('rejects NaN and infinite values', () => {
    expect(() => new Rotation(NaN, 0)).toThrow()
    expect(() => new Rotation(0, NaN)).toThrow()
    expect(() => new Rotation(Infinity, 0)).toThrow()
    expect(() => new Rotation(0, -Infinity)).toThrow()
  })

  it('withYaw and withPitch replace one component', () => {
    const rotation = new Rotation(10, 20)
    const yaw = rotation.withYaw(30)
    expect(yaw.getYaw()).toBe(30)
    expect(yaw.getPitch()).toBe(20)
    const pitch = rotation.withPitch(-30)
    expect(pitch.getYaw()).toBe(10)
    expect(pitch.getPitch()).toBe(-30)
  })

  it('clamp clamps pitch to [-90, 90] and keeps yaw', () => {
    expect(new Rotation(45, 120).clamp().getPitch()).toBe(90)
    expect(new Rotation(45, -120).clamp().getPitch()).toBe(-90)
    expect(new Rotation(45, 30).clamp().getPitch()).toBe(30)
    expect(new Rotation(45, 120).clamp().getYaw()).toBe(45)
  })

  it('normalizeYaw normalizes into [-180, 180]', () => {
    expect(Rotation.normalizeYaw(0)).toBe(0)
    expect(Rotation.normalizeYaw(370)).toBe(10)
    expect(Rotation.normalizeYaw(-370)).toBe(-10)
    expect(Rotation.normalizeYaw(180)).toBe(180)
    expect(Rotation.normalizeYaw(-180)).toBe(-180)
    expect(new Rotation(370, 0).normalize().getYaw()).toBe(10)
    expect(new Rotation(370, 120).normalizeAndClamp().getYaw()).toBe(10)
    expect(new Rotation(370, 120).normalizeAndClamp().getPitch()).toBe(90)
  })

  it('isReallyCloseTo compares both components within 0.01 and handles yaw wrapping', () => {
    const zero = new Rotation(0, 0)
    expect(zero.isReallyCloseTo(new Rotation(0.005, 0.005))).toBe(true)
    expect(zero.isReallyCloseTo(new Rotation(0.02, 0))).toBe(false)
    expect(zero.isReallyCloseTo(new Rotation(0, 0.02))).toBe(false)
    expect(zero.isReallyCloseTo(new Rotation(359.995, 0))).toBe(true)
    expect(new Rotation(180, 0).isReallyCloseTo(new Rotation(-180, 0))).toBe(true)
    expect(zero.yawIsReallyClose(new Rotation(359.995, 90))).toBe(true)
  })

  it('adds and subtracts rotations', () => {
    const a = new Rotation(10, 20)
    const b = new Rotation(5, -10)
    expect(a.add(b).equals(new Rotation(15, 10))).toBe(true)
    expect(a.subtract(b).equals(new Rotation(5, 30))).toBe(true)
  })

  it('equals compares yaw and pitch', () => {
    expect(new Rotation(10, 20).equals(new Rotation(10, 20))).toBe(true)
    expect(new Rotation(10, 20).equals(new Rotation(10.5, 20))).toBe(false)
    expect(new Rotation(10, 20).equals(new Rotation(10, 20.5))).toBe(false)
    expect(new Rotation(10, 20).equals(null as unknown as Rotation)).toBe(false)
  })

  it('yawDistanceFromOffset matches upstream branches', () => {
    expect(Rotation.yawDistanceFromOffset(10, 5)).toBe(5)
    expect(Rotation.yawDistanceFromOffset(100, 110)).toBe(-10)
    // opposite signs but neither beyond +-90: falls through to the plain difference
    expect(Rotation.yawDistanceFromOffset(-10, 10)).toBe(-20)
    // opposite signs and one beyond +-90: wraps the long way around
    expect(Rotation.yawDistanceFromOffset(-10, 100)).toBe(250)
    expect(Rotation.yawDistanceFromOffset(10, -100)).toBe(250)
    expect(Rotation.yawDistanceFromOffset(-100, 10)).toBe(250)
    expect(Rotation.yawDistanceFromOffset(100, -10)).toBe(250)
  })

  it('formats toString like upstream', () => {
    expect(new Rotation(10, 20).toString()).toBe('Yaw: 10, Pitch: 20')
  })
})
