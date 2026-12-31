// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/ETACommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import { Command } from '../Command'

function toJavaInt (value: number): number {
  if (Number.isNaN(value)) {
    return 0
  }
  if (value <= -2147483648) {
    return -2147483648
  }
  if (value >= 2147483647) {
    return 2147483647
  }
  return Math.trunc(value)
}

export class ETACommand extends Command {
  // we just assume tps is 20, it isn't worth the effort that is needed to calculate it exactly
  private static readonly UNITS = ['seconds', 'minutes', 'hours', 'days', 'weeks']
  private static readonly TICKS_PER_UNIT = [20, 1200, 72000, 1728000, 12096000]

  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'eta')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(0)
    const pathingControlManager = this.baritone.getPathingControlManager()
    const process = pathingControlManager.mostRecentInControl()
    if (process === null) {
      throw new CommandInvalidStateException('No process in control')
    }
    const pathingBehavior = this.baritone.getPathingBehavior()

    const ticksRemainingInSegment = pathingBehavior.ticksRemainingInSegment() ?? Number.NaN
    const ticksRemainingInGoal = pathingBehavior.estimatedTicksToGoal() ?? Number.NaN

    this.logDirect(
      `Next segment: ${ETACommand.formatTime(ticksRemainingInSegment)}\n` +
      `        Goal: ${ETACommand.formatTime(ticksRemainingInGoal)}`
    )

    if (Number.isFinite(ticksRemainingInGoal) && ticksRemainingInGoal >= 24192000) {
      this.logDirect("Please don't do this to me.")
    }
  }

  private static formatTime (ticks: number): string {
    if (!Number.isFinite(ticks)) {
      return `${ticks}` // NaN, +Infinity and -Infinity don't need units
    }
    const intTicks = toJavaInt(ticks)
    for (let i = ETACommand.UNITS.length - 1; i >= 0; i--) {
      const value = Math.trunc(intTicks / ETACommand.TICKS_PER_UNIT[i]!)
      if (value >= 2) {
        return `${value} ${ETACommand.UNITS[i]} (${ticks.toFixed(0)} ticks)`
      }
    }
    return `${ticks.toFixed(0)} ticks`
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'View the current ETA'
  }

  getLongDesc (): string[] {
    return [
      'The ETA command provides information about the estimated time until the next segment.',
      'and the goal',
      '',
      'Be aware that the ETA to your goal is really unprecise',
      '',
      'Usage:',
      '> eta - View ETA, if present'
    ]
  }
}
