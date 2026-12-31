import { describe, expect, it } from 'vitest'
import { resolveWorkerEntry, VERSION } from '../src/index'

describe('scaffold', () => {
  it('exports the package version', () => {
    expect(VERSION).toBe('0.1.0')
  })

  it('resolves worker entries to bundled .mjs files', () => {
    expect(resolveWorkerEntry('pathWorker').pathname.endsWith('/worker/pathWorker.mjs')).toBe(true)
    expect(resolveWorkerEntry('packerWorker').pathname.endsWith('/worker/packerWorker.mjs')).toBe(true)
  })
})
