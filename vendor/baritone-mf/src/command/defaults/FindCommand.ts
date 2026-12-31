// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/FindCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { TabCompleteHelper } from '../../api/command/helpers/TabCompleteHelper'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import type { BlockDef } from '../../utils/BlockState'
import { CachedChunk } from '../../cache/CachedChunk'
import { BlockById } from '../datatypes/BlockById'
import { Command } from '../Command'

// java.lang.Integer.MAX_VALUE, as used by upstream getLocationsOf.
const JAVA_INT_MAX = 2147483647

export class FindCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'find')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMin(1)
    const toFind: BlockDef[] = []
    while (args.hasAny()) {
      toFind.push(args.getDatatypeFor(BlockById.INSTANCE))
    }
    const origin = this.ctx.playerFeet()
    const cachedWorld = this.ctx.worldData().getCachedWorld()
    const positions: BetterBlockPos[] = []
    for (const block of toFind) {
      for (const pos of cachedWorld.getLocationsOf(
        block.name,
        JAVA_INT_MAX,
        origin.x,
        origin.z, // this was origin.y, so it searched around (x, your height) instead of where you are
        4
      )) {
        positions.push(new BetterBlockPos(pos))
      }
    }
    if (positions.length > 0) {
      // Upstream logs clickable/hoverable Components; the headless logger keeps the visible text.
      for (const pos of positions) {
        this.logDirect(pos.toString())
      }
    } else {
      this.logDirect('No positions known, are you sure the blocks are cached?')
    }
  }

  tabComplete (_label: string, args: IArgConsumer): string[] {
    return new TabCompleteHelper()
      .append([...CachedChunk.BLOCKS_TO_KEEP_TRACK_OF].map(block => `minecraft:${block.name}`))
      .filterPrefixNamespaced(args.getString())
      .sortAlphabetically()
      .stream()
  }

  getShortDesc (): string {
    return 'Find positions of a certain block'
  }

  getLongDesc (): string[] {
    return [
      'The find command searches through Baritone\'s cache and attempts to find the location of the block.',
      'Tab completion will suggest only cached blocks and uncached blocks can not be found.',
      '',
      'Usage:',
      '> find <block> [...] - Try finding the listed blocks'
    ]
  }
}
