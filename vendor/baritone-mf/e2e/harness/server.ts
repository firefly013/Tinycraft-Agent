import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

export type ServerVersion = '1.21.4'

export interface ServerStartOptions {
  version: ServerVersion
  port?: number
  levelType?: string
  properties?: Record<string, string>
}

interface ConsoleWaiter {
  pattern: RegExp
  resolve: (line: string) => void
  reject: (error: Error) => void
}

interface VersionManifest {
  versions: Array<{ id: string; url: string }>
}

interface VersionMetadata {
  downloads: {
    server?: { url: string; sha1?: string }
  }
}

const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'
const RUNTIME_ROOT = fileURLToPath(new URL('../.runtime', import.meta.url))

const activeServers = new Set<ServerHarness>()
let exitHookInstalled = false

function installExitHook(): void {
  if (exitHookInstalled) return
  exitHookInstalled = true
  // Last-resort synchronous kill so no java process survives the node test process.
  process.on('exit', () => {
    for (const server of activeServers) server.killSync()
  })
}

function matchLine(pattern: RegExp, line: string): boolean {
  pattern.lastIndex = 0
  return pattern.test(line)
}

async function fetchChecked(url: string): Promise<Response> {
  let response: Response
  try {
    response = await fetch(url)
  } catch (error) {
    throw new Error(`GET ${url} failed: ${(error as Error).message}`, { cause: error })
  }
  if (!response.ok) {
    throw new Error(`GET ${url} failed: ${response.status} ${response.statusText}`)
  }
  return response
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetchChecked(url)
  return (await response.json()) as T
}

async function ensureServerJar(version: ServerVersion): Promise<string> {
  const dir = join(RUNTIME_ROOT, 'server', version)
  const jarPath = join(dir, 'server.jar')
  if (existsSync(jarPath) && (await stat(jarPath)).size > 0) {
    return jarPath
  }

  await mkdir(dir, { recursive: true })
  const manifest = await fetchJson<VersionManifest>(MANIFEST_URL)
  const entry = manifest.versions.find((candidate) => candidate.id === version)
  if (!entry) {
    throw new Error(`minecraft version ${version} not found in Mojang version manifest`)
  }
  const metadata = await fetchJson<VersionMetadata>(entry.url)
  const download = metadata.downloads.server
  if (!download?.url) {
    throw new Error(`minecraft version ${version} has no server download`)
  }

  const response = await fetchChecked(download.url)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (download.sha1) {
    const actual = createHash('sha1').update(bytes).digest('hex')
    if (actual !== download.sha1) {
      throw new Error(`server.jar sha1 mismatch: expected ${download.sha1}, got ${actual}`)
    }
  }

  const tmpPath = `${jarPath}.tmp`
  try {
    await writeFile(tmpPath, bytes)
    await rename(tmpPath, jarPath)
  } catch (error) {
    await rm(tmpPath, { force: true })
    throw error
  }
  return jarPath
}

async function findFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      if (!address || typeof address === 'string') {
        probe.close()
        reject(new Error('failed to determine a free port'))
        return
      }
      const port = address.port
      probe.close((error) => {
        if (error) reject(error)
        else resolve(port)
      })
    })
  })
}

function buildProperties(options: ServerStartOptions, port: number): Record<string, string> {
  return {
    'online-mode': 'false',
    'enforce-secure-profile': 'false',
    'level-type': options.levelType ?? 'minecraft:flat',
    'spawn-protection': '0',
    'view-distance': '8',
    'simulation-distance': '8',
    difficulty: 'normal',
    ...options.properties,
    'server-port': String(port)
  }
}

function renderProperties(properties: Record<string, string>): string {
  return `${Object.entries(properties)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n')}\n`
}

export class ServerHarness {
  readonly port: number
  readonly version: ServerVersion

  private readonly child: ChildProcess
  private readonly dir: string
  private readonly output: string[] = []
  private readonly waiters = new Set<ConsoleWaiter>()
  private readonly finishHandlers: Array<() => void> = []
  private finished = false
  private stopPromise?: Promise<void>

  private constructor(port: number, version: ServerVersion, child: ChildProcess, dir: string) {
    this.port = port
    this.version = version
    this.child = child
    this.dir = dir

    activeServers.add(this)
    installExitHook()

    for (const stream of [child.stdout, child.stderr]) {
      if (!stream) continue
      const lines = createInterface({ input: stream, crlfDelay: Infinity })
      lines.on('line', (line) => this.handleLine(line))
    }

    child.once('error', (error) => {
      this.output.push(`[spawn error] ${error.message}`)
      this.markFinished(error)
    })
    child.once('exit', (code, signal) => {
      this.output.push(`[exit] code=${code} signal=${signal}`)
      this.markFinished()
    })
    child.stdin?.on('error', (error) => {
      // EPIPE after the server dies is reported through the exit handler; record it for the log tail.
      this.output.push(`[stdin error] ${error.message}`)
    })
  }

  static async start(options: ServerStartOptions): Promise<ServerHarness> {
    const jarPath = await ensureServerJar(options.version)
    const dir = dirname(jarPath)
    const port = options.port ?? (await findFreePort())
    const properties = buildProperties(options, port)

    const levelName = properties['level-name'] ?? 'world'
    for (const world of [levelName, `${levelName}_nether`, `${levelName}_the_end`]) {
      await rm(join(dir, world), { recursive: true, force: true })
    }
    await writeFile(join(dir, 'eula.txt'), 'eula=true\n')
    await writeFile(join(dir, 'server.properties'), renderProperties(properties))

    const child = spawn('java', ['-Xms512M', '-Xmx1G', '-jar', 'server.jar', 'nogui'], {
      cwd: dir,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    const server = new ServerHarness(port, options.version, child, dir)
    try {
      await server.waitForConsoleLine(/Done \(/)
    } catch (error) {
      await server.stop()
      throw error
    }
    return server
  }

  get isRunning(): boolean {
    return !this.finished
  }

  sendCommand(command: string): void {
    if (this.finished) {
      throw new Error('server is not running')
    }
    const stdin = this.child.stdin
    if (!stdin || stdin.destroyed) {
      throw new Error('server stdin is not writable')
    }
    stdin.write(`${command}\n`)
  }

  waitForConsoleLine(pattern: RegExp): Promise<string> {
    for (const line of this.output) {
      if (matchLine(pattern, line)) return Promise.resolve(line)
    }
    if (this.finished) {
      return Promise.reject(this.withLogTail(new Error(`server exited before console line matched ${pattern}`)))
    }
    return new Promise<string>((resolve, reject) => {
      this.waiters.add({ pattern, resolve, reject })
    })
  }

  stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise
    if (this.finished) return Promise.resolve()
    this.stopPromise = new Promise<void>((resolve) => {
      this.finishHandlers.push(resolve)
      const stdin = this.child.stdin
      if (!stdin || stdin.destroyed) {
        this.child.kill('SIGKILL')
        return
      }
      stdin.write('stop\n', (error) => {
        if (error) {
          this.output.push(`[stop write error] ${error.message}`)
          this.child.kill('SIGKILL')
        }
      })
    })
    return this.stopPromise
  }

  /** Synchronous best-effort kill; only used from the process exit hook where async work is impossible. */
  killSync(): void {
    if (this.finished) return
    try {
      this.child.kill('SIGKILL')
    } catch {
      // Process already gone; nothing left to clean up in the exit hook.
    }
  }

  private handleLine(line: string): void {
    this.output.push(line)
    for (const waiter of [...this.waiters]) {
      if (matchLine(waiter.pattern, line)) {
        this.waiters.delete(waiter)
        waiter.resolve(line)
      }
    }
  }

  private markFinished(error?: Error): void {
    if (this.finished) return
    this.finished = true
    activeServers.delete(this)

    const reason = this.withLogTail(error ?? new Error('server process exited before matching console line'))
    const waiters = [...this.waiters]
    this.waiters.clear()
    for (const waiter of waiters) waiter.reject(reason)

    const handlers = this.finishHandlers.splice(0)
    for (const handler of handlers) handler()
  }

  private withLogTail(error: Error): Error {
    const tail = this.output.slice(-40).join('\n')
    return new Error(
      `${error.message}\n--- server output (last 40 lines, full log: ${join(this.dir, 'logs', 'latest.log')}) ---\n${tail}`,
      { cause: error }
    )
  }
}
