// Bundles a TypeScript worker entry into a temporary ESM module so tests can spawn the real
// worker_threads code path without requiring a prior `npm run build`.

import { build } from 'esbuild'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export interface BundledWorker {
  url: URL
  dir: string
  cleanup: () => void
}

export async function bundleWorker (entry: 'pathWorker' | 'packerWorker'): Promise<BundledWorker> {
  const root = fileURLToPath(new URL('../..', import.meta.url))
  const dir = mkdtempSync(join(tmpdir(), 'baritone-worker-'))
  const outfile = join(dir, `${entry}.mjs`)
  // Keep package dependencies external (as tsup does) and let Node resolve them from the
  // project's node_modules through a symlink placed next to the temp bundle.
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir')
  await build({
    entryPoints: [join(root, 'src', 'worker', `${entry}.ts`)],
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile,
    logLevel: 'silent'
  })
  return {
    url: pathToFileURL(outfile),
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true })
  }
}
