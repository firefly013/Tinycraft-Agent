// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/ExecutionControlCommands.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import { DEFAULT_PRIORITY, type IBaritoneProcess } from '../../api/process/IBaritoneProcess'
import { PathingCommand } from '../../api/process/PathingCommand'
import { PathingCommandType } from '../../api/process/PathingCommandType'
import { Command } from '../Command'

interface PausedState {
  paused: boolean
}

class PauseProcess implements IBaritoneProcess {
  constructor (
    private readonly baritone: IBaritoneCommandHost,
    private readonly state: PausedState
  ) {}

  isActive (): boolean {
    return this.state.paused
  }

  onTick (_calcFailed: boolean, _isSafeToCancel: boolean): PathingCommand {
    this.baritone.getInputOverrideHandler().clearAllKeys()
    return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE)
  }

  isTemporary (): boolean {
    return true
  }

  onLostControl (): void {}

  priority (): number {
    return DEFAULT_PRIORITY + 1
  }

  displayName (): string {
    return this.isActive() ? this.displayName0() : 'INACTIVE'
  }

  displayName0 (): string {
    return 'Pause/Resume Commands'
  }
}

class PauseCommand extends Command {
  constructor (baritone: IBaritoneCommandHost, private readonly state: PausedState) {
    super(baritone, 'pause', 'p', 'paws')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(0)
    if (this.state.paused) {
      throw new CommandInvalidStateException('Already paused')
    }
    this.state.paused = true
    this.logDirect('Paused')
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Pauses Baritone until you use resume'
  }

  getLongDesc (): string[] {
    return [
      'The pause command tells Baritone to temporarily stop whatever it\'s doing.',
      '',
      'This can be used to pause pathing, building, following, whatever. A single use of the resume command will start it right back up again!',
      '',
      'Usage:',
      '> pause'
    ]
  }
}

class ResumeCommand extends Command {
  constructor (baritone: IBaritoneCommandHost, private readonly state: PausedState) {
    super(baritone, 'resume', 'r', 'unpause', 'unpaws')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(0)
    const builderProcess = this.baritone.getBuilderProcess?.()
    if (!this.state.paused && !(builderProcess?.isPaused() ?? false)) {
      throw new CommandInvalidStateException('Not paused')
    }
    builderProcess?.resume()
    this.state.paused = false
    this.logDirect('Resumed')
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Resumes Baritone after a pause'
  }

  getLongDesc (): string[] {
    return [
      'The resume command tells Baritone to resume whatever it was doing when you last used pause.',
      '',
      'Usage:',
      '> resume'
    ]
  }
}

class PausedCommand extends Command {
  constructor (baritone: IBaritoneCommandHost, private readonly state: PausedState) {
    super(baritone, 'paused')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(0)
    this.logDirect(`Baritone is ${this.state.paused ? '' : 'not '}paused`)
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Tells you if Baritone is paused'
  }

  getLongDesc (): string[] {
    return [
      'The paused command tells you if Baritone is currently paused by use of the pause command.',
      '',
      'Usage:',
      '> paused'
    ]
  }
}

class CancelCommand extends Command {
  constructor (baritone: IBaritoneCommandHost, private readonly state: PausedState) {
    super(baritone, 'cancel', 'c', 'stop')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(0)
    if (this.state.paused) {
      this.state.paused = false
    }
    this.baritone.getPathingBehavior().cancelEverything()
    this.logDirect('ok canceled')
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Cancel what Baritone is currently doing'
  }

  getLongDesc (): string[] {
    return [
      'The cancel command tells Baritone to stop whatever it\'s currently doing.',
      '',
      'Usage:',
      '> cancel'
    ]
  }
}

/**
 * Contains the pause, resume, and paused commands.
 */
export class ExecutionControlCommands {
  readonly pauseCommand: Command
  readonly resumeCommand: Command
  readonly pausedCommand: Command
  readonly cancelCommand: Command

  constructor (baritone: IBaritoneCommandHost) {
    const state: PausedState = { paused: false }
    baritone.getPathingControlManager().registerProcess(new PauseProcess(baritone, state))
    this.pauseCommand = new PauseCommand(baritone, state)
    this.resumeCommand = new ResumeCommand(baritone, state)
    this.pausedCommand = new PausedCommand(baritone, state)
    this.cancelCommand = new CancelCommand(baritone, state)
  }
}
