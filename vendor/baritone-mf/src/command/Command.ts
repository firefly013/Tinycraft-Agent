// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/Command.java
// (Helper.HELPER logging/settings access is routed through the per-Baritone command host.)

import { ChatFormatting } from '../api/command/ChatFormatting'
import type { IBaritoneCommandHost } from '../api/command/IBaritoneCommandHost'
import type { ICommand } from '../api/command/ICommand'
import type { IArgConsumer } from '../api/command/argument/IArgConsumer'
import type { IPlayerContext } from '../api/utils/IPlayerContext'

/** Mirrors Java String.split("\n"): trailing empty strings are dropped. */
function splitLines (message: string): string[] {
  const lines = message.split('\n')
  while (lines.length > 1 && lines[lines.length - 1] === '') {
    lines.pop()
  }
  return lines
}

export abstract class Command implements ICommand {
  protected readonly baritone: IBaritoneCommandHost
  protected readonly ctx: IPlayerContext
  protected readonly names: readonly string[]

  protected constructor (baritone: IBaritoneCommandHost, ...names: string[]) {
    this.names = Object.freeze(names.map(name => name.toLowerCase()))
    this.baritone = baritone
    this.ctx = baritone.getPlayerContext()
  }

  getNames (): readonly string[] {
    return this.names
  }

  hiddenFromHelp (): boolean {
    return false
  }

  protected logDirect (message: string, color: ChatFormatting = ChatFormatting.GRAY): void {
    for (const line of splitLines(message)) {
      this.baritone.logDirect(line.replaceAll('\t', '    '), color)
    }
  }

  protected logNotification (message: string, error = false): void {
    if (this.baritone.settings().desktopNotifications.value) {
      this.baritone.logNotification(message, error)
    }
  }

  protected logNotificationDirect (message: string, error = false): void {
    this.baritone.logNotification(message, error)
  }

  protected logDebug (message: string): void {
    if (!this.baritone.settings().chatDebug.value) {
      return
    }
    this.logDirect(message)
  }

  abstract execute(label: string, args: IArgConsumer): void

  abstract tabComplete(label: string, args: IArgConsumer): string[]

  abstract getShortDesc(): string

  abstract getLongDesc(): string[]
}
