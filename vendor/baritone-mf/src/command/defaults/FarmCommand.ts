// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/FarmCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { ArgType } from '../../api/command/argparser/ArgType'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import type { IWaypoint } from '../../api/cache/IWaypoint'
import type { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import { ForWaypoints } from '../datatypes/ForWaypoints'
import { Command } from '../Command'

export class FarmCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'farm')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(2)
    let range = 0
    let origin: BetterBlockPos | null = null
    // range
    if (args.has(1)) {
      range = args.getAs(ArgType.Integer)
    }
    // waypoint
    if (args.has(1)) {
      const waypoints = args.getDatatypeFor(ForWaypoints.INSTANCE)
      let waypoint: IWaypoint | null = null
      switch (waypoints.length) {
        case 0:
          throw new CommandInvalidStateException('No waypoints found')
        case 1:
          waypoint = waypoints[0]!
          break
        default:
          throw new CommandInvalidStateException('Multiple waypoints were found')
      }
      origin = waypoint.getLocation()
    }
    const farmProcess = this.baritone.getFarmProcess?.()
    if (farmProcess === undefined) {
      throw new CommandInvalidStateException('FarmProcess is not available')
    }
    farmProcess.farm(range, origin)
    this.logDirect('Farming')
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Farm nearby crops'
  }

  getLongDesc (): string[] {
    return [
      'The farm command starts farming nearby plants. It harvests mature crops and plants new ones.',
      '',
      'Usage:',
      '> farm - farms every crop it can find.',
      '> farm <range> - farm crops within range from the starting position.',
      '> farm <range> <waypoint> - farm crops within range from waypoint.'
    ]
  }
}
