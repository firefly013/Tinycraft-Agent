// Test helper: an in-process fake of the elytra worker_threads Worker.
import {
  createElytraWorkerState,
  handleElytraWorkerMessage,
  type ElytraWorkerState
} from '../../../src/process/elytra/elytraWorker'
import type { ElytraWorkerLike } from '../../../src/process/elytra/elytraWorkerClient'
import type {
  ElytraWorkerInitData,
  ElytraWorkerToMainMessage,
  MainToElytraWorkerMessage
} from '../../../src/process/elytra/elytraProtocol'

export interface FakeElytraWorkerFactory {
  createWorker: (data: ElytraWorkerInitData) => ElytraWorkerLike
  readonly posted: MainToElytraWorkerMessage[]
  initData: () => ElytraWorkerInitData | null
  terminated: () => boolean
}

export type FakeElytraMessageHandler = (
  message: MainToElytraWorkerMessage,
  emit: (message: ElytraWorkerToMainMessage) => void,
  data: ElytraWorkerInitData
) => void

export function inlineElytraHandler (
  data: ElytraWorkerInitData,
  emit: (message: ElytraWorkerToMainMessage) => void
): (message: MainToElytraWorkerMessage) => void {
  const state: ElytraWorkerState = createElytraWorkerState(data)
  state.post = emit
  return message => {
    handleElytraWorkerMessage(message, state)
  }
}

export function createFakeElytraWorkerFactory (
  makeHandler: (data: ElytraWorkerInitData, emit: (message: ElytraWorkerToMainMessage) => void) => (message: MainToElytraWorkerMessage) => void =
    inlineElytraHandler
): FakeElytraWorkerFactory {
  const posted: MainToElytraWorkerMessage[] = []
  let initData: ElytraWorkerInitData | null = null
  let anyTerminated = false

  const createWorker = (data: ElytraWorkerInitData): ElytraWorkerLike => {
    initData = data
    let terminated = false
    const listeners = new Map<string, Array<(arg: unknown) => void>>()
    const emit = (message: ElytraWorkerToMainMessage): void => {
      for (const listener of listeners.get('message') ?? []) {
        listener(message)
      }
    }
    const handler = makeHandler(data, emit)
    const queue: MainToElytraWorkerMessage[] = []
    let scheduled = false
    let worker: ElytraWorkerLike
    const drain = (): void => {
      scheduled = false
      while (queue.length > 0 && !terminated) {
        handler(queue.shift()!)
      }
    }
    worker = {
      postMessage: (value: unknown) => {
        const message = value as MainToElytraWorkerMessage
        posted.push(message)
        queue.push(message)
        if (!scheduled) {
          scheduled = true
          queueMicrotask(drain)
        }
      },
      on: (event: 'message' | 'error' | 'exit', listener: (arg: any) => void) => {
        const list = listeners.get(event) ?? []
        list.push(listener as (arg: unknown) => void)
        listeners.set(event, list)
        return worker
      },
      terminate: () => {
        terminated = true
        anyTerminated = true
        return Promise.resolve(0)
      }
    } as unknown as ElytraWorkerLike
    return worker
  }

  return {
    createWorker,
    posted,
    initData: () => initData,
    terminated: () => anyTerminated
  }
}
