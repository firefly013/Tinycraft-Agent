// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/PickupCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import type { ItemLike } from '../../api/utils/PlayerLike'
import { ItemById, type ItemDef } from '../datatypes/ItemById'
import { Command } from '../Command'

function normalizeItemName (name: string): string {
  return name.startsWith('minecraft:') ? name.slice('minecraft:'.length) : name
}

function stackMatchesAny (stack: ItemLike, collecting: ReadonlySet<ItemDef>): boolean {
  const name = normalizeItemName(stack.name)
  for (const item of collecting) {
    if (item.name === name) {
      return true
    }
  }
  return false
}

export class PickupCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'pickup')
  }

  execute (_label: string, args: IArgConsumer): void {
    const collecting = new Set<ItemDef>()
    while (args.hasAny()) {
      collecting.add(args.getDatatypeFor(ItemById.INSTANCE))
    }
    const followProcess = this.baritone.getFollowProcess?.()
    if (followProcess === undefined) {
      throw new CommandInvalidStateException('FollowProcess is not available')
    }
    if (collecting.size === 0) {
      followProcess.pickup(() => true)
      this.logDirect('Picking up all items')
    } else {
      followProcess.pickup(stack => stackMatchesAny(stack, collecting))
      this.logDirect('Picking up these items:')
      for (const item of collecting) {
        this.logDirect(`minecraft:${item.name}`)
      }
    }
  }

  tabComplete (_label: string, args: IArgConsumer): string[] {
    while (args.has(2)) {
      if (args.peekDatatypeOrNull(ItemById.INSTANCE) === null) {
        return []
      }
      args.get()
    }
    return args.tabCompleteDatatype(ItemById.INSTANCE)
  }

  getShortDesc (): string {
    return 'Pickup items'
  }

  getLongDesc (): string[] {
    return [
      'Usage:',
      '> pickup - Pickup anything',
      '> pickup <item1> <item2> <...> - Pickup certain items'
    ]
  }
}
