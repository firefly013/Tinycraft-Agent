// Logging sink replacing upstream Baritone's chat/desktop-notification output.

export type LogLevel = 'direct' | 'notification' | 'error' | 'debug'

export interface LogRecord {
  level: LogLevel
  message: string
}

export type LoggerListener = (record: LogRecord) => void

export type LoggerSink = (level: LogLevel, message: string) => void

export const defaultLoggerSink: LoggerSink = (level, message) => {
  if (level === 'error') {
    console.error(message)
  } else if (level === 'debug') {
    console.debug(message)
  } else {
    console.log(message)
  }
}

/**
 * Fans log records out to listeners (for `baritone.on('log', ...)`) and a sink.
 * Upstream's logDebug gating on chatDebug happens in the Baritone facade.
 */
export class BaritoneLogger {
  private readonly listeners = new Set<LoggerListener>()
  private readonly sink: LoggerSink

  constructor (sink?: LoggerSink) {
    this.sink = sink ?? defaultLoggerSink
  }

  onLog (listener: LoggerListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  emit (level: LogLevel, message: string): void {
    const record: LogRecord = { level, message }
    for (const listener of this.listeners) {
      listener(record)
    }
    this.sink(level, message)
  }

  direct (message: string): void {
    this.emit('direct', message)
  }

  notification (message: string, error: boolean = false): void {
    this.emit(error ? 'error' : 'notification', message)
  }

  debug (message: string): void {
    this.emit('debug', message)
  }
}
