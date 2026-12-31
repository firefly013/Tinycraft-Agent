// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/GcCommand.java

import v8 from 'node:v8'
import vm from 'node:vm'
import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { Command } from '../Command'

let exposedGc: (() => void) | null = null

/**
 * Node.js has no global System.gc(). V8's manual collector is available as globalThis.gc when
 * the process was started with --expose-gc, and can be exposed on demand through V8 flags.
 */
function callSystemGc (): void {
  const globalGc = (globalThis as typeof globalThis & { gc?: () => void }).gc
  if (typeof globalGc === 'function') {
    globalGc()
    return
  }
  if (exposedGc === null) {
    v8.setFlagsFromString('--expose_gc')
    exposedGc = vm.runInNewContext('gc') as () => void
  }
  exposedGc()
}

export class GcCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'gc')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(0)
    callSystemGc()
    this.logDirect('ok called System.gc()')
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Call System.gc()'
  }

  getLongDesc (): string[] {
    return [
      'Calls System.gc().',
      '',
      'Usage:',
      '> gc'
    ]
  }
}
