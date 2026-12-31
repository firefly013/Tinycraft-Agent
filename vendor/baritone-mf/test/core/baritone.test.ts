import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PathEvent } from '../../src/api/event/events/PathEvent'
import { createBaritonePlugin, getBaritone } from '../../src/mineflayer/plugin'
import type { SearchOutcome } from '../../src/worker/pathWorkerClient'
import type { BlockCoord, PathStepDescriptor } from '../../src/worker/protocol'
import { asBot, createFakeBot, FakePathWorker, type FakeBot } from '../mineflayer/fakeBot'

let dirs: string[] = []
let bots: FakeBot[] = []

afterEach(() => {
  for (const bot of bots) {
    if (bot.baritone !== undefined) {
      bot.emit('end', 'cleanup')
    }
  }
  bots = []
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true })
  }
  dirs = []
})

function tempDir (): string {
  const dir = mkdtempSync(join(tmpdir(), 'baritone-core-'))
  dirs.push(dir)
  return dir
}

const flush = async (): Promise<void> => {
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => process.nextTick(resolve))
}

interface Harness {
  bot: FakeBot
  baritone: ReturnType<typeof getBaritone>
  worker: FakePathWorker
  events: PathEvent[]
  logs: Array<{ level: string; message: string }>
}

function setup (options: { settingsText?: string } = {}): Harness {
  const dir = tempDir()
  if (options.settingsText !== undefined) {
    writeFileSync(join(dir, 'settings.txt'), options.settingsText, 'utf8')
  }
  const bot = createFakeBot({ loadedChunks: [] })
  bots.push(bot)
  const logs: Array<{ level: string; message: string }> = []
  createBaritonePlugin({ dataDir: dir, logger: (level, message) => logs.push({ level, message }) })(asBot(bot), {} as never)
  const baritone = getBaritone(asBot(bot))
  const events: PathEvent[] = []
  baritone.getGameEventHandler().registerEventListener({
    onPathEvent: (event) => events.push(event)
  })
  const worker = new FakePathWorker()
  baritone.pathWorker = worker as unknown as typeof baritone.pathWorker
  // Load the origin chunk after replacing the worker so no real worker thread is spawned.
  bot.addChunk(0, 0)
  return { bot, baritone, worker, events, logs }
}

function eastStep (x: number, y = 100, z = 0, cost = 1): PathStepDescriptor {
  return { move: 'TRAVERSE_EAST', kind: 'TRAVERSE', src: [x, y, z], dest: [x + 1, y, z], cost, calculatedWhileLoaded: true }
}

function success (positions: BlockCoord[], steps: PathStepDescriptor[]): SearchOutcome {
  return { status: 'success', positions, steps, numNodesConsidered: 2 }
}

describe('Baritone core + command execution', () => {
  it('runs goto through the command manager and reaches the goal with a worker-provided path', async () => {
    const h = setup()
    const logRecords: Array<{ level: string; message: string }> = []
    h.baritone.on('log', record => logRecords.push(record as { level: string; message: string }))

    const command = h.baritone.getCommandManager().execute('goto 1 100 0')
    expect(command?.getNames()).toContain('goto')
    expect(h.baritone.getCustomGoalProcess().getGoal()?.toString()).toBe('GoalBlock{x=1,y=100,z=0}')
    expect(h.logs).toContainEqual({ level: 'direct', message: 'Going to: GoalBlock{x=1,y=100,z=0}' })
    expect(logRecords).toContainEqual({ level: 'direct', message: 'Going to: GoalBlock{x=1,y=100,z=0}' })

    h.bot.emit('physicsTick')
    expect(h.events).toContain(PathEvent.CALC_STARTED)
    expect(h.worker.requests).toHaveLength(1)
    expect(h.worker.requests[0]!.start).toEqual({ x: 0, y: 100, z: 0 })
    expect(h.baritone.getPathingBehavior().getInProgress()).not.toBeNull()

    h.worker.resolve(0, success([[0, 100, 0], [1, 100, 0]], [eastStep(0)]))
    await flush()
    expect(h.baritone.getPathingBehavior().getInProgress()).toBeNull()
    expect(h.baritone.getPathingBehavior().getCurrent()).not.toBeNull()

    h.bot.emit('physicsTick')
    expect(h.events).toContain(PathEvent.CALC_FINISHED_NOW_EXECUTING)
    expect(h.baritone.getPathingBehavior().isPathing()).toBe(true)

    // Reaching the goal block stops pathing. Upstream 1.21.4 CustomGoalProcess notices arrival in
    // preTick (feet and pathStart both in goal), clears the goal and cancels the cancellable
    // segment, so the terminal event here is CANCELED rather than PathingBehavior's AT_GOAL
    // (AT_GOAL is emitted when PathExecutor finishes inside tickPath; see PathingBehavior tests).
    h.bot.entity.position.set(1.5, 100, 0.5)
    h.bot.emit('physicsTick')
    expect(h.events).toContain(PathEvent.CANCELED)
    expect(h.events).not.toContain(PathEvent.CALC_FAILED)
    expect(h.baritone.getPathingBehavior().isPathing()).toBe(false)
    expect(h.baritone.getPathingBehavior().getCurrent()).toBeNull()
    expect(h.baritone.getPathingBehavior().getGoal()).toBeNull()
    await flush()
  })

  it('dispatches CALC_FAILED + CANCELED and resets the goal when the worker reports failure', async () => {
    const h = setup()
    h.baritone.getCommandManager().execute('goto 1 100 0')
    h.bot.emit('physicsTick')
    expect(h.worker.requests).toHaveLength(1)

    h.worker.resolve(0, { status: 'failure', positions: null, steps: null, numNodesConsidered: 4 })
    await flush()
    expect(h.baritone.getPathingBehavior().getInProgress()).toBeNull()

    h.bot.emit('physicsTick')
    expect(h.events).toContain(PathEvent.CALC_FAILED)
    expect(h.events).toContain(PathEvent.CANCELED)
    expect(h.events).not.toContain(PathEvent.AT_GOAL)
    expect(h.baritone.getPathingBehavior().getGoal()).toBeNull()
    expect(h.baritone.getPathingBehavior().getCurrent()).toBeNull()
    expect(h.baritone.getPathingBehavior().isPathing()).toBe(false)
    expect(h.baritone.getCustomGoalProcess().isActive()).toBe(false)
    await flush()
  })

  it('treats a search timeout as retryable and keeps the goal active (no CALC_FAILED)', async () => {
    const h = setup()
    h.baritone.getCommandManager().execute('goto 1 100 0')
    h.bot.emit('physicsTick')
    expect(h.worker.requests).toHaveLength(1)
    const timedOutEpoch = h.baritone.getPathingBehavior().getGoalEpoch()

    h.worker.resolve(0, {
      status: 'failure',
      positions: null,
      steps: null,
      numNodesConsidered: 2,
      failureReason: 'timeout'
    })
    await flush()
    expect(h.baritone.getPathingBehavior().getLastCalcFailureReason()).toBe('timeout')
    expect(h.baritone.getPathingBehavior().getLastCalcFailureEpoch()).toBe(timedOutEpoch)
    expect(h.baritone.getPathingBehavior().calcTimedOutLastTick()).toBe(true)

    h.bot.emit('physicsTick')
    expect(h.events).not.toContain(PathEvent.CALC_FAILED)
    expect(h.baritone.getCustomGoalProcess().isActive()).toBe(true)
    expect(h.baritone.getPathingBehavior().getGoal()?.toString()).toBe('GoalBlock{x=1,y=100,z=0}')
    expect(h.worker.requests).toHaveLength(2)
    // The automatic retry starts a fresh search within the same goal-session epoch: previous
    // timeout state was cleared but the epoch captured for this goto stays valid.
    expect(h.baritone.getPathingBehavior().getGoalEpoch()).toBe(timedOutEpoch)
    expect(h.baritone.getPathingBehavior().getLastCalcFailureReason()).toBeNull()
    expect(h.baritone.getPathingBehavior().getLastCalcFailureEpoch()).toBe(0)
    await flush()
  })

  it('stops the goal process on a worker exception and does not retry the failing search every tick', async () => {
    const h = setup()
    h.baritone.getCommandManager().execute('goto 1 100 0')
    h.bot.emit('physicsTick')
    expect(h.worker.requests).toHaveLength(1)
    const epoch = h.baritone.getPathingBehavior().getGoalEpoch()

    h.worker.resolve(0, {
      status: 'exception',
      positions: null,
      steps: null,
      numNodesConsidered: 0,
      error: 'worker exploded'
    })
    await flush()
    expect(h.baritone.getPathingBehavior().getLastCalcFailureReason()).toBe('exception')
    expect(h.baritone.getPathingBehavior().getLastCalcError()).toBe('worker exploded')
    expect(h.baritone.getPathingBehavior().getLastCalcFailureEpoch()).toBe(epoch)

    h.bot.emit('physicsTick')
    expect(h.events).toContain(PathEvent.CALC_FAILED)
    expect(h.events).toContain(PathEvent.CANCELED)
    expect(h.baritone.getCustomGoalProcess().isActive()).toBe(false)
    expect(h.baritone.getPathingBehavior().getGoal()).toBeNull()
    expect(h.baritone.getPathingBehavior().getCurrent()).toBeNull()

    // The goal process lost control: further ticks must not start a fresh search for the same goal.
    const requestsAfter = h.worker.requests.length
    h.bot.emit('physicsTick')
    h.bot.emit('physicsTick')
    expect(h.worker.requests).toHaveLength(requestsAfter)
    await flush()
  })

  it('starts a new goto immediately after an old failure without inheriting queued CALC_FAILED or failure state', async () => {
    const h = setup()
    h.baritone.getCommandManager().execute('goto 1 100 0')
    h.bot.emit('physicsTick')
    expect(h.worker.requests).toHaveLength(1)
    const oldEpoch = h.baritone.getPathingBehavior().getGoalEpoch()

    h.worker.resolve(0, {
      status: 'failure',
      positions: null,
      steps: null,
      numNodesConsidered: 4,
      failureReason: 'exhausted'
    })
    await flush()
    expect(h.baritone.getPathingBehavior().getLastCalcFailureReason()).toBe('exhausted')
    expect(h.baritone.getPathingBehavior().getLastCalcFailureEpoch()).toBe(oldEpoch)

    // New goto before the queued old CALC_FAILED is dispatched: epoch advances, stale failure
    // state is cleared, and the old event is dropped.
    h.baritone.getCommandManager().execute('goto 2 100 0')
    const newEpoch = h.baritone.getPathingBehavior().getGoalEpoch()
    expect(newEpoch).toBeGreaterThan(oldEpoch)
    expect(h.baritone.getPathingBehavior().getLastCalcFailureReason()).toBeNull()
    expect(h.baritone.getPathingBehavior().getLastCalcError()).toBeNull()
    expect(h.baritone.getPathingBehavior().getLastCalcFailureEpoch()).toBe(0)
    expect(h.baritone.getPathingBehavior().calcFailedLastTick()).toBe(false)

    h.bot.emit('physicsTick')
    expect(h.events).not.toContain(PathEvent.CALC_FAILED)
    expect(h.baritone.getCustomGoalProcess().isActive()).toBe(true)
    expect(h.baritone.getCustomGoalProcess().getGoal()?.toString()).toBe('GoalBlock{x=2,y=100,z=0}')
    expect(h.worker.requests).toHaveLength(2)

    // A failure of the new search is attributed to the new epoch and does stop the process.
    h.worker.resolve(1, {
      status: 'failure',
      positions: null,
      steps: null,
      numNodesConsidered: 4,
      failureReason: 'exhausted'
    })
    await flush()
    expect(h.baritone.getPathingBehavior().getLastCalcFailureReason()).toBe('exhausted')
    expect(h.baritone.getPathingBehavior().getLastCalcFailureEpoch()).toBe(newEpoch)
    h.bot.emit('physicsTick')
    expect(h.events).toContain(PathEvent.CALC_FAILED)
    expect(h.baritone.getCustomGoalProcess().isActive()).toBe(false)
    await flush()
  })

  it('resolves relative goto coordinates from the player feet', () => {
    const h = setup()
    const command = h.baritone.getCommandManager().execute('goto ~ ~1 ~')
    expect(command?.getNames()).toContain('goto')
    expect(h.logs).toContainEqual({ level: 'direct', message: 'Going to: GoalBlock{x=0,y=101,z=0}' })
  })

  it('supports cancel/forcecancel commands and starting a new goal afterwards', async () => {
    const h = setup()
    h.baritone.getCommandManager().execute('goto 1 100 0')
    h.bot.emit('physicsTick')
    expect(h.worker.requests).toHaveLength(1)

    h.baritone.getCommandManager().execute('forcecancel')
    expect(h.baritone.getPathingBehavior().getInProgress()).toBeNull()
    expect(h.baritone.getPathingBehavior().isPathing()).toBe(false)

    // Old search result is stale and ignored.
    h.worker.resolve(0, success([[0, 100, 0], [1, 100, 0]], [eastStep(0)]))
    await flush()
    expect(h.baritone.getPathingBehavior().getCurrent()).toBeNull()

    h.baritone.getCommandManager().execute('goto 1 100 0')
    h.bot.emit('physicsTick')
    expect(h.worker.requests).toHaveLength(2)
    h.worker.resolve(1, success([[0, 100, 0], [1, 100, 0]], [eastStep(0)]))
    await flush()
    expect(h.baritone.getPathingBehavior().getCurrent()).not.toBeNull()
    await flush()
  })

  it('loads settings from <dataDir>/settings.txt, logs through bot.baritone log events, and saves modified settings', () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'settings.txt'), 'allowParkour true\nchatDebug true\n', 'utf8')
    const bot = createFakeBot({ loadedChunks: [] })
    bots.push(bot)
    const logs: Array<{ level: string; message: string }> = []
    createBaritonePlugin({ dataDir: dir, logger: (level, message) => logs.push({ level, message }) })(asBot(bot), {} as never)
    const baritone = getBaritone(asBot(bot))
    const events: Array<{ level: string; message: string }> = []
    baritone.on('log', record => events.push(record as { level: string; message: string }))

    expect(baritone.settings().allowParkour.value).toBe(true)
    expect(baritone.settings().chatDebug.value).toBe(true)
    expect(baritone.settingsFile()).toBe(join(dir, 'settings.txt'))
    expect(baritone.settingsFile('other.txt')).toBe(join(dir, 'other.txt'))

    baritone.logDebug('debug message')
    expect(events).toContainEqual({ level: 'direct', message: 'debug message' })
    expect(logs).toContainEqual({ level: 'direct', message: 'debug message' })

    baritone.settings().chatDebug.value = false
    baritone.logDebug('suppressed')
    expect(events).not.toContainEqual({ level: 'direct', message: 'suppressed' })

    baritone.logNotification('notify', true)
    expect(events).toContainEqual({ level: 'error', message: 'notify' })

    baritone.settings().allowSprint.value = false
    const saveResult = baritone.getCommandManager().execute('set save')
    expect(saveResult?.getNames()).toContain('set')
    expect(events).toContainEqual({ level: 'direct', message: 'Settings saved' })
    const saved = readFileSync(join(dir, 'settings.txt'), 'utf8')
    expect(saved).toContain('allowParkour true')
    expect(saved).toContain('allowSprint false')
    expect(saved).not.toContain('allowBreak ') // untouched defaults are not written

    // Change in memory, then reload from the saved file through the `set load` command.
    baritone.settings().allowParkour.value = false
    baritone.settings().allowSprint.value = true
    baritone.getCommandManager().execute('set load')
    expect(baritone.settings().allowParkour.value).toBe(true)
    expect(baritone.settings().allowSprint.value).toBe(false)

    // executeCommand convenience wraps CommandManager execution.
    const cmd = baritone.executeCommand('goto 2 100 3')
    expect(cmd?.getNames()).toContain('goto')
    expect(events).toContainEqual({ level: 'direct', message: 'Going to: GoalBlock{x=2,y=100,z=3}' })
  })
})
