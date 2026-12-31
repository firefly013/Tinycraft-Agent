// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/SurfaceCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { GoalBlock } from '../../api/pathing/goals/GoalBlock'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import type { IPlayerContext } from '../../api/utils/IPlayerContext'
import { dimensionSeaLevel, type DimensionInfo } from '../../cache/DimensionInfo'
import { Command } from '../Command'

function resolveSeaLevel (ctx: IPlayerContext): number {
  const world = ctx.world()
  if (typeof world.getSeaLevel === 'function') {
    return world.getSeaLevel()
  }
  const data = ctx.worldData() as unknown as { dimension?: DimensionInfo }
  if (data !== null && data !== undefined && data.dimension !== undefined) {
    return dimensionSeaLevel(data.dimension.name)
  }
  throw new Error(
    'Cannot determine world sea level: WorldLike.getSeaLevel() and WorldData.dimension are both unavailable'
  )
}

export class SurfaceCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'surface', 'top')
  }

  execute (_label: string, _args: IArgConsumer): void {
    const playerPos = this.ctx.playerFeet()
    const surfaceLevel = resolveSeaLevel(this.ctx)
    const maxY = this.ctx.world().getMaxY()

    // Ensure this command will not run if you are above the surface level and the block above you is air
    // As this would imply that your are already on the open surface
    if (playerPos.getY() > surfaceLevel && this.ctx.world().getBlockState(playerPos.above()).isAir()) {
      this.logDirect('Already at surface')
      return
    }

    const startingYPos = Math.max(playerPos.getY(), surfaceLevel)

    for (let currentIteratedY = startingYPos; currentIteratedY <= maxY; currentIteratedY++) {
      const newPos = new BetterBlockPos(playerPos.getX(), currentIteratedY, playerPos.getZ())

      if (!this.ctx.world().getBlockState(newPos).isAir() && newPos.getY() > playerPos.getY()) {
        const goal = new GoalBlock(newPos.above())
        this.logDirect(`Going to: ${goal.toString()}`)
        this.baritone.getCustomGoalProcess().setGoalAndPath(goal)
        return
      }
    }
    this.logDirect('No higher location found')
  }

  tabComplete (_label: string, _args: IArgConsumer): string[] {
    return []
  }

  getShortDesc (): string {
    return 'Used to get out of caves, mines, ...'
  }

  getLongDesc (): string[] {
    return [
      'The surface/top command tells Baritone to head towards the closest surface-like area.',
      '',
      'This can be the surface or the highest available air space, depending on circumstances.',
      '',
      'Usage:',
      '> surface - Used to get out of caves, mines, ...',
      '> top - Used to get out of caves, mines, ...'
    ]
  }
}
