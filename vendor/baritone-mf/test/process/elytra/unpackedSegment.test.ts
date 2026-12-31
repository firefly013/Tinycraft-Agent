// Ported from Baritone (LGPL-3.0): src/test/java/baritone/process/elytra/UnpackedSegmentTest.java
import { describe, expect, it } from 'vitest'
import { BetterBlockPos } from '../../../src/api/utils/BetterBlockPos'
import { UnpackedSegment } from '../../../src/process/elytra/UnpackedSegment'

// one letter per spot on a line, so the test reads like the comment in collect
function path (letters: string): BetterBlockPos[] {
  return [...letters].map(c => new BetterBlockPos(c.charCodeAt(0) - 'A'.charCodeAt(0), 64, 0))
}

function collect (letters: string): BetterBlockPos[] {
  return new UnpackedSegment(path(letters), true).collect()
}

function letters (positions: BetterBlockPos[]): string {
  return positions.map(p => String.fromCharCode('A'.charCodeAt(0) + p.x)).join('')
}

describe('UnpackedSegment', () => {
  it('keeps the end after a loop', () => {
    expect(letters(collect('ABCBDC'))).toBe('ABDC')
    expect(collect('ABCBDC')).toEqual(path('ABDC'))
  })

  it('cuts loops', () => {
    expect(letters(collect('ABCDBE'))).toBe('ABE')
    expect(letters(collect('ABCA'))).toBe('A')
    expect(letters(collect('ABACBCD'))).toBe('ACD') // loop inside what's left after a loop
  })

  it('leaves straight paths alone', () => {
    expect(letters(collect('ABCDEF'))).toBe('ABCDEF')
    expect(collect('')).toEqual([])
  })

  it('works across append', () => {
    const seg = new UnpackedSegment(path('ABC'), false).append(path('BDC'), true)
    expect(letters(seg.collect())).toBe('ABDC')
    expect(seg.isFinished()).toBe(true)
  })

  it('supports prepend and preserves finished flag', () => {
    const seg = new UnpackedSegment(path('CDE'), true).prepend(path('ABC'))
    expect(letters(seg.collect())).toBe('ABCDE')
    expect(seg.isFinished()).toBe(true)
  })
})
