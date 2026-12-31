import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export type WorkerName = 'pathWorker' | 'packerWorker' | 'elytraWorker'

/**
 * Locate a bundled worker entry (always emitted as ESM `.mjs` next to the
 * dual CJS/ESM main entry). Works from both build formats.
 */
export function resolveWorkerEntry (name: WorkerName): URL {
  const metaUrl = (import.meta as { url?: string }).url
  if (metaUrl) {
    return new URL(`./worker/${name}.mjs`, metaUrl)
  }
  // CommonJS build: import.meta.url is not available, use __dirname.
  return pathToFileURL(join(__dirname, 'worker', `${name}.mjs`))
}
