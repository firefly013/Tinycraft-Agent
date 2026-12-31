// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/TunnelCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { ArgType } from '../../api/command/argparser/ArgType'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import { GoalStrictDirection } from '../../api/pathing/goals/GoalStrictDirection'
import { BlockPos } from '../../api/utils/BlockPos'
import { Direction } from '../../api/utils/Direction'
import { Command } from '../Command'
import { requireBuilderProcess } from './buildFileSupport'

export class TunnelCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'tunnel')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMax(3)
    if (args.hasExactly(3)) {
      let cont = true
      let height = args.getAs(ArgType.Integer)
      let width = args.getAs(ArgType.Integer)
      const depth = args.getAs(ArgType.Integer)

      if (width < 1 || height < 2 || depth < 1 || height > this.ctx.world().getHeight()) {
        this.logDirect('Width and depth must at least be 1 block; Height must at least be 2 blocks, and cannot be greater than the build limit.')
        cont = false
      }

      if (cont) {
        height--
        width--
        let corner1: BlockPos
        let corner2: BlockPos
        const facing = Direction.fromYRot(this.ctx.player().getYRot())
        const feet = this.ctx.playerFeet()
        const addition = (width % 2 === 0) ? 0 : 1
        switch (facing) {
          case Direction.EAST:
            corner1 = new BlockPos(feet.x, feet.y, feet.z - Math.trunc(width / 2))
            corner2 = new BlockPos(feet.x + depth, feet.y + height, feet.z + Math.trunc(width / 2) + addition)
            break
          case Direction.WEST:
            corner1 = new BlockPos(feet.x, feet.y, feet.z + Math.trunc(width / 2) + addition)
            corner2 = new BlockPos(feet.x - depth, feet.y + height, feet.z - Math.trunc(width / 2))
            break
          case Direction.NORTH:
            corner1 = new BlockPos(feet.x - Math.trunc(width / 2), feet.y, feet.z)
            corner2 = new BlockPos(feet.x + Math.trunc(width / 2) + addition, feet.y + height, feet.z - depth)
            break
          case Direction.SOUTH:
            corner1 = new BlockPos(feet.x + Math.trunc(width / 2) + addition, feet.y, feet.z)
            corner2 = new BlockPos(feet.x - Math.trunc(width / 2), feet.y + height, feet.z + depth)
            break
          default:
            throw new CommandInvalidStateException(`Unexpected value: ${facing.toString()}`)
        }
        this.logDirect(`Creating a tunnel ${height + 1} block(s) high, ${width + 1} block(s) wide, and ${depth} block(s) deep`)
        requireBuilderProcess(this.baritone).clearArea(corner1, corner2)
      }
    } else {
      const goal = new GoalStrictDirection(
        this.ctx.playerFeet(),
        Direction.fromYRot(this.ctx.player().getYRot())
      )
      this.baritone.getCustomGoalProcess().setGoalAndPath(goal)
      this.logDirect(`Goal: ${goal.toString()}`)
    }
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Set a goal to tunnel in your current direction'
  }

  getLongDesc (): string[] {
    return [
      "The tunnel command sets a goal that tells Baritone to mine completely straight in the direction that you're facing.",
      '',
      'Usage:',
      '> tunnel - No arguments, mines in a 1x2 radius.',
      '> tunnel <height> <width> <depth> - Tunnels in a user defined height, width and depth.'
    ]
  }
}
