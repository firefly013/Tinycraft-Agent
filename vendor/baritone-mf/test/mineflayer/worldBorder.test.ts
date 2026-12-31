import { describe, expect, it } from 'vitest'
import { WorldBorderTracker } from '../../src/mineflayer/worldBorder'
import { BaritoneLogger } from '../../src/mineflayer/logger'
import { resolveOptions } from '../../src/mineflayer/options'

describe('WorldBorderTracker', () => {
  it('defaults to the vanilla border and computes bounds from center and size', () => {
    let now = 0
    const tracker = new WorldBorderTracker(() => now)
    expect(tracker.getMinX()).toBeCloseTo(-14999992)
    expect(tracker.getMaxZ()).toBeCloseTo(14999992)

    tracker.setCenter(100, -50)
    tracker.setSize(200)
    expect(tracker.getMinX()).toBe(0)
    expect(tracker.getMaxX()).toBe(200)
    expect(tracker.getMinZ()).toBe(-150)
    expect(tracker.getMaxZ()).toBe(50)
  })

  it('interpolates a lerp size over time', () => {
    let now = 1000
    const tracker = new WorldBorderTracker(() => now)
    tracker.setCenter(0, 0)
    tracker.setSizeBetween(100, 200, 1000)
    expect(tracker.getSize()).toBeCloseTo(100)
    now = 1500
    expect(tracker.getSize()).toBeCloseTo(150)
    now = 2000
    expect(tracker.getSize()).toBeCloseTo(200)
    expect(tracker.getMinX()).toBeCloseTo(-100)
    expect(tracker.getMaxX()).toBeCloseTo(100)
    // after the lerp completes the size stays at the target
    now = 5000
    expect(tracker.getSize()).toBeCloseTo(200)
  })

  it('handles initialize, center, size packets via attach', () => {
    const handlers = new Map<string, (p: any) => void>()
    const bot = {
      _client: {
        on: (event: string, cb: (p: any) => void) => handlers.set(event, cb)
      }
    }
    let now = 0
    const tracker = new WorldBorderTracker(() => now)
    tracker.attach(bot)
    handlers.get('initialize_world_border')!({ x: 10, z: 20, oldDiameter: 1000, newDiameter: 3000, speed: 100 })
    expect(tracker.getCenterX()).toBe(10)
    expect(tracker.getCenterZ()).toBe(20)
    expect(tracker.getSize()).toBeCloseTo(1000)
    now = 50
    expect(tracker.getSize()).toBeCloseTo(2000)
    handlers.get('world_border_center')!({ x: -5, z: 7 })
    expect(tracker.getMinX()).toBeCloseTo(-5 - tracker.getSize() / 2)
    handlers.get('world_border_size')!({ diameter: 400 })
    expect(tracker.getSize()).toBe(400)
    expect(tracker.getMaxZ()).toBeCloseTo(7 + 200)
  })
})

describe('BaritoneLogger', () => {
  it('fans records out to listeners and the sink', () => {
    const sinkRecords: [string, string][] = []
    const logger = new BaritoneLogger((level, message) => sinkRecords.push([level, message]))
    const seen: string[] = []
    const off = logger.onLog(r => seen.push(`${r.level}:${r.message}`))
    logger.direct('hi')
    logger.notification('done')
    logger.notification('boom', true)
    off()
    logger.debug('after-off')
    expect(seen).toEqual(['direct:hi', 'notification:done', 'error:boom'])
    expect(sinkRecords).toEqual([
      ['direct', 'hi'],
      ['notification', 'done'],
      ['error', 'boom'],
      ['debug', 'after-off']
    ])
  })
})

describe('resolveOptions', () => {
  it('resolves defaults', () => {
    const opts = resolveOptions()
    expect(opts.dataDir.endsWith('/baritone')).toBe(true)
    expect(opts.chatControl).toBe(false)
    expect(opts.workerSetupModule).toBeUndefined()
  })
})
