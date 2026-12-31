import type { Bot } from 'mineflayer'
import type { Vec3 } from 'vec3'

export const POLL_INTERVAL_MS = 50
export const DEFAULT_TIMEOUT_MS = 15_000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Races a promise against a timer. The timer is always cleared, and the source promise's later
 * rejection (if any) is consumed so it cannot surface as an unhandled rejection.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error(`${label} timed out after ${ms}ms`))
    }, ms)
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

/**
 * Polls `predicate` until it returns a truthy value, then resolves with that value.
 * Throws after `timeoutMs` (defaults are intentionally explicit at call sites where timing matters).
 * Errors thrown by the predicate propagate immediately instead of being retried.
 */
export async function waitFor<T>(
  predicate: () => T | false | null | undefined | Promise<T | false | null | undefined>,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  intervalMs: number = POLL_INTERVAL_MS
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await predicate()
    if (value) return value
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error(`waitFor timed out after ${timeoutMs}ms`)
    await sleep(Math.min(intervalMs, remaining))
  }
}

/**
 * Waits until the block at `pos` is loaded in the bot's world and, when `expectedName` is given,
 * its block name matches. Resolves with the block name; rejects with the last observed name on timeout.
 */
export async function waitForBlockName(
  bot: Bot,
  pos: Vec3,
  expectedName?: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<string> {
  const check = (): string | false => {
    const block = bot.blockAt(pos)
    if (!block) return false
    if (expectedName !== undefined && block.name !== expectedName) return false
    return block.name
  }
  try {
    return await waitFor(check, timeoutMs)
  } catch (error) {
    const current = bot.blockAt(pos)
    const actual = current ? current.name : 'unloaded'
    const wanted = expectedName === undefined ? 'any block' : `'${expectedName}'`
    throw new Error(
      `waitForBlockName at (${pos.x}, ${pos.y}, ${pos.z}) expected ${wanted}, last saw '${actual}': ${(error as Error).message}`
    )
  }
}

/** Waits until the bot reports it is standing on ground. */
export async function waitUntilGrounded(bot: Bot, timeoutMs: number = DEFAULT_TIMEOUT_MS): Promise<void> {
  try {
    await waitFor(() => bot.entity.onGround, timeoutMs)
  } catch (error) {
    const pos = bot.entity.position
    throw new Error(
      `waitUntilGrounded at (${pos.x.toFixed(2)}, ${pos.y.toFixed(2)}, ${pos.z.toFixed(2)}) failed: ${(error as Error).message}`
    )
  }
}

/**
 * True when the bot's feet position lies inside block cell (x, y, z), widened by `eps` on every
 * side to tolerate floating point drift at block boundaries.
 */
export function isWithinBlock(bot: Bot, x: number, y: number, z: number, eps: number = 0.1): boolean {
  const pos = bot.entity.position
  return (
    pos.x >= x - eps &&
    pos.x <= x + 1 + eps &&
    pos.y >= y - eps &&
    pos.y <= y + 1 + eps &&
    pos.z >= z - eps &&
    pos.z <= z + 1 + eps
  )
}

/**
 * Waits until the chunk containing (x, z) and its `radiusChunks` neighbours on every side are loaded
 * in the bot's world.
 */
export async function waitForChunksAround(
  bot: Bot,
  x: number,
  z: number,
  radiusChunks: number = 1,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<void> {
  const centerX = Math.floor(x / 16)
  const centerZ = Math.floor(z / 16)
  const check = (): boolean => {
    for (let dx = -radiusChunks; dx <= radiusChunks; dx++) {
      for (let dz = -radiusChunks; dz <= radiusChunks; dz++) {
        if (!bot.world.getColumn(centerX + dx, centerZ + dz)) return false
      }
    }
    return true
  }
  try {
    await waitFor(check, timeoutMs)
  } catch (error) {
    throw new Error(
      `waitForChunksAround (${x}, ${z}) radius ${radiusChunks} failed: ${(error as Error).message}`
    )
  }
}
