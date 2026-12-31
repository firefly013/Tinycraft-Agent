// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/FollowCommand.java

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import { entityEquals } from '../../utils/EntityUtils'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import type { EnumLike } from '../../api/command/argument/ICommandArgument'
import type { IDatatypeFor } from '../../api/command/datatypes/IDatatypeFor'
import { CommandErrorMessageException } from '../../api/command/exception/CommandErrorMessageException'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import { TabCompleteHelper } from '../../api/command/helpers/TabCompleteHelper'
import type { EntityLike } from '../../api/utils/EntityLike'
import { EntityClassById, EntityType, isLivingEntityTypeKey } from '../datatypes/EntityClassById'
import { NearbyPlayer, isPlayerEntity } from '../datatypes/NearbyPlayer'
import { Command } from '../Command'

interface FollowGroupMember {
  readonly name: 'ENTITIES' | 'PLAYERS'
  readonly filter: (entity: EntityLike) => boolean
}

interface FollowListMember {
  readonly datatype: IDatatypeFor<EntityType | EntityLike | null>
}

// Mirrors the private FollowGroup / FollowList enums: getEnum matches the constant name
// case-insensitively and uses the `name` property as the expected-type error label.
const FollowGroup = {
  name: 'FollowGroup',
  ENTITIES: {
    name: 'ENTITIES',
    filter: (entity: EntityLike) => {
      if (isPlayerEntity(entity)) {
        return true
      }
      const explicit = entity.isLiving?.()
      if (explicit !== undefined) {
        return explicit
      }
      const type = entity.getType?.()
      return type !== undefined && isLivingEntityTypeKey(type) === true
    }
  },
  PLAYERS: {
    name: 'PLAYERS',
    filter: (entity: EntityLike) => isPlayerEntity(entity)
  }
} as unknown as EnumLike<FollowGroupMember>

const FollowList = {
  name: 'FollowList',
  ENTITY: {
    datatype: EntityClassById.INSTANCE
  },
  PLAYER: {
    datatype: NearbyPlayer.INSTANCE
  }
} as unknown as EnumLike<FollowListMember>

export class NoEntitiesException extends CommandErrorMessageException {
  constructor () {
    super('No valid entities in range!')
  }
}

export class FollowCommand extends Command {
  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'follow')
  }

  execute (_label: string, args: IArgConsumer): void {
    args.requireMin(1)
    let group: FollowGroupMember | null = null
    const entities: EntityLike[] = []
    const classes: EntityType[] = []
    if (args.hasExactlyOne()) {
      group = args.getEnum(FollowGroup)
      this.requireFollowProcess().follow(group.filter)
    } else {
      args.requireMin(2)
      const list = args.getEnum(FollowList)
      while (args.hasAny()) {
        const gotten = args.getDatatypeFor(list.datatype)
        if (gotten instanceof EntityType) {
          classes.push(gotten)
        } else if (gotten !== null) {
          entities.push(gotten)
        }
      }
      this.requireFollowProcess().follow(
        classes.length === 0
          // Adapters may hand out fresh wrappers per entities() call; compare entity identity
          // (upstream List.contains on live Entity instances == same entity) rather than by wrapper.
          ? entity => entities.some(target => entityEquals(entity, target))
          : entity => classes.some(candidate => entity.getType?.() === candidate.toString())
      )
    }
    if (group !== null) {
      this.logDirect(`Following all ${group.name.toLowerCase()}`)
    } else if (classes.length === 0) {
      if (entities.length === 0) {
        throw new NoEntitiesException()
      }
      this.logDirect('Following these entities:')
      for (const entity of entities) {
        this.logDirect(String(entity))
      }
    } else {
      this.logDirect('Following these types of entities:')
      for (const type of classes) {
        this.logDirect(type.toString())
      }
    }
  }

  tabComplete (_label: string, args: IArgConsumer): string[] {
    if (args.hasExactlyOne()) {
      return new TabCompleteHelper()
        .append('entities', 'players')
        .append('entity', 'player')
        .filterPrefix(args.getString())
        .stream()
    }
    let followType: IDatatypeFor<EntityType | EntityLike | null>
    try {
      followType = args.getEnum(FollowList).datatype
    } catch (e) {
      if (e instanceof TypeError) {
        return []
      }
      throw e
    }
    while (args.has(2)) {
      if (args.peekDatatypeOrNull(followType) === null) {
        return []
      }
      args.get()
    }
    return args.tabCompleteDatatype(followType)
  }

  private requireFollowProcess () {
    const process = this.baritone.getFollowProcess?.()
    if (process === undefined) {
      throw new CommandInvalidStateException('FollowProcess is not available')
    }
    return process
  }

  getShortDesc (): string {
    return 'Follow entity things'
  }

  getLongDesc (): string[] {
    return [
      'The follow command tells Baritone to follow certain kinds of entities.',
      '',
      'Usage:',
      '> follow entities - Follows all entities.',
      '> follow entity <entity1> <entity2> <...> - Follow certain entities (for example \'skeleton\', \'horse\' etc.)',
      '> follow players - Follow players',
      '> follow player <username1> <username2> <...> - Follow certain players'
    ]
  }
}
