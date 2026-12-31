// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/WaypointsCommand.java
// (Upstream clickable/hover chat components have no headless equivalent; their visible text is logged.)

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { ArgType } from '../../api/command/argparser/ArgType'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import { CommandInvalidTypeException } from '../../api/command/exception/CommandInvalidTypeException'
import { FORCE_COMMAND_PREFIX } from '../../api/command/IBaritoneChatControl'
import { Paginator } from '../../api/command/helpers/Paginator'
import { TabCompleteHelper } from '../../api/command/helpers/TabCompleteHelper'
import type { IWaypoint, WaypointTag } from '../../api/cache/IWaypoint'
import { WaypointTag as WaypointTagClass } from '../../api/cache/IWaypoint'
import type { IWorldData } from '../../api/cache/IWorldData'
import { Waypoint } from '../../api/cache/Waypoint'
import type { Goal } from '../../api/pathing/goals/Goal'
import { GoalBlock } from '../../api/pathing/goals/GoalBlock'
import type { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import { ForWaypoints } from '../datatypes/ForWaypoints'
import { RelativeBlockPos } from '../datatypes/RelativeBlockPos'
import { Command } from '../Command'

function renderWaypoint (waypoint: IWaypoint): string {
  const name = waypoint.getName()
  const nameText = name.length > 0 ? name : '<empty>'
  return `${waypoint.getTag().name} ${nameText} @ ${new Date(waypoint.getCreationTimestamp()).toString()}`
}

class Action {
  static readonly LIST = new Action(['list', 'get', 'l'])
  static readonly CLEAR = new Action(['clear', 'c'])
  static readonly SAVE = new Action(['save', 's'])
  static readonly INFO = new Action(['info', 'show', 'i'])
  static readonly DELETE = new Action(['delete', 'd'])
  static readonly RESTORE = new Action(['restore'])
  static readonly GOAL = new Action(['goal', 'g'])
  static readonly GOTO = new Action(['goto'])

  private static readonly VALUES: readonly Action[] = [
    Action.LIST,
    Action.CLEAR,
    Action.SAVE,
    Action.INFO,
    Action.DELETE,
    Action.RESTORE,
    Action.GOAL,
    Action.GOTO
  ]

  readonly names: readonly string[]

  private constructor (names: readonly string[]) {
    this.names = names
  }

  static getByName (name: string): Action | null {
    for (const action of Action.VALUES) {
      for (const alias of action.names) {
        if (alias.toLowerCase() === name.toLowerCase()) {
          return action
        }
      }
    }
    return null
  }

  static getAllNames (): string[] {
    const names = new Set<string>()
    for (const action of Action.VALUES) {
      for (const alias of action.names) {
        names.add(alias)
      }
    }
    return [...names]
  }
}

export class WaypointsCommand extends Command {
  private readonly deletedWaypoints = new Map<IWorldData, IWaypoint[]>()

  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'waypoints', 'waypoint', 'wp')
  }

  private currentWorld (): IWorldData {
    const world = this.baritone.getWorldProvider().getCurrentWorld()
    if (world === null) {
      throw new CommandInvalidStateException('No world is loaded')
    }
    return world
  }

  private pushDeleted (waypoint: IWaypoint): void {
    const world = this.currentWorld()
    let list = this.deletedWaypoints.get(world)
    if (list === undefined) {
      list = []
      this.deletedWaypoints.set(world, list)
    }
    list.push(waypoint)
  }

  execute (label: string, args: IArgConsumer): void {
    const action = args.hasAny() ? Action.getByName(args.getString()) : Action.LIST
    if (action === null) {
      throw new CommandInvalidTypeException(args.consumed(), 'an action')
    }
    const transform = (waypoint: IWaypoint): string => renderWaypoint(waypoint)
    if (action === Action.LIST) {
      let tag: WaypointTag | null = args.hasAny() ? WaypointTagClass.getByName(args.peekString()) : null
      if (tag !== null) {
        args.get()
      }
      const waypoints = tag !== null
        ? ForWaypoints.getWaypointsByTag(this.baritone, tag)
        : ForWaypoints.getWaypoints(this.baritone)
      if (waypoints.length > 0) {
        args.requireMax(1)
        Paginator.paginate(
          args,
          waypoints,
          () => this.logDirect(
            tag !== null
              ? `All waypoints by tag ${tag.name}:`
              : 'All waypoints:'
          ),
          transform,
          `${FORCE_COMMAND_PREFIX}${label} ${action.names[0]!}${tag !== null ? ` ${tag.getName()}` : ''}`,
          (message, color) => this.logDirect(message, color)
        )
      } else {
        args.requireMax(0)
        throw new CommandInvalidStateException(
          tag !== null
            ? 'No waypoints found by that tag'
            : 'No waypoints found'
        )
      }
    } else if (action === Action.SAVE) {
      let tag = args.hasAny() ? WaypointTagClass.getByName(args.peekString()) : null
      if (tag === null) {
        tag = WaypointTagClass.USER
      } else {
        args.get()
      }
      const name = (args.hasExactlyOne() || args.hasExactly(4)) ? args.getString() : ''
      const pos: BetterBlockPos = args.hasAny()
        ? args.getDatatypePost(RelativeBlockPos.INSTANCE, this.ctx.playerFeet())
        : this.ctx.playerFeet()
      args.requireMax(0)
      const waypoint = new Waypoint(name, tag, pos)
      ForWaypoints.waypoints(this.baritone).addWaypoint(waypoint)
      this.logDirect(`Waypoint added: ${renderWaypoint(waypoint)}`)
    } else if (action === Action.CLEAR) {
      args.requireMax(1)
      const name = args.getString()
      const tag = WaypointTagClass.getByName(name)
      if (tag === null) {
        throw new CommandInvalidStateException(`Invalid tag, "${name}"`)
      }
      const waypoints = ForWaypoints.getWaypointsByTag(this.baritone, tag)
      for (const waypoint of waypoints) {
        ForWaypoints.waypoints(this.baritone).removeWaypoint(waypoint)
      }
      let deleted = this.deletedWaypoints.get(this.currentWorld())
      if (deleted === undefined) {
        deleted = []
        this.deletedWaypoints.set(this.currentWorld(), deleted)
      }
      deleted.push(...waypoints)
      this.logDirect(`Cleared ${waypoints.length} waypoints, click to restore them`)
    } else if (action === Action.RESTORE) {
      let waypoints: IWaypoint[] = []
      const currentWorld = this.currentWorld()
      const deleted = this.deletedWaypoints.get(currentWorld) ?? []
      if (args.peekString() === '@') {
        args.get()
        // no args.requireMin(1) because if the user clears an empty tag there is nothing to restore
        while (args.hasAny()) {
          const timestamp = args.getAs(ArgType.Long)
          for (const waypoint of deleted) {
            if (waypoint.getCreationTimestamp() === timestamp) {
              waypoints.push(waypoint)
              break
            }
          }
        }
      } else {
        args.requireExactly(1)
        const size = deleted.length
        const amount = Math.min(size, args.getAs(ArgType.Integer))
        waypoints = deleted.slice(size - amount, size)
      }
      for (const waypoint of waypoints) {
        ForWaypoints.waypoints(this.baritone).addWaypoint(waypoint)
      }
      if (this.deletedWaypoints.has(currentWorld)) {
        const remaining = deleted.filter(waypoint => !waypoints.includes(waypoint))
        this.deletedWaypoints.set(currentWorld, remaining)
      }
      this.logDirect(`Restored ${waypoints.length} waypoints`)
    } else {
      const waypoints = args.getDatatypeFor(ForWaypoints.INSTANCE)
      let waypoint: IWaypoint | null = null
      if (args.hasAny() && args.peekString() === '@') {
        args.requireExactly(2)
        args.get()
        const timestamp = args.getAs(ArgType.Long)
        for (const candidate of waypoints) {
          if (candidate.getCreationTimestamp() === timestamp) {
            waypoint = candidate
            break
          }
        }
        if (waypoint === null) {
          throw new CommandInvalidStateException('Timestamp was specified but no waypoint was found')
        }
      } else {
        if (waypoints.length === 0) {
          throw new CommandInvalidStateException('No waypoints found')
        }
        if (waypoints.length === 1) {
          waypoint = waypoints[0]!
        }
      }
      if (waypoint === null) {
        args.requireMax(1)
        Paginator.paginate(
          args,
          waypoints,
          () => this.logDirect('Multiple waypoints were found:'),
          transform,
          `${FORCE_COMMAND_PREFIX}${label} ${action.names[0]!} ${args.consumedString()}`,
          (message, color) => this.logDirect(message, color)
        )
      } else {
        if (action === Action.INFO) {
          this.logDirect(transform(waypoint))
          this.logDirect(`Position: ${waypoint.getLocation().toString()}`)
          this.logDirect('Click to delete this waypoint')
          this.logDirect('Click to set goal to this waypoint')
          this.logDirect('Click to show a command to recreate this waypoint')
          this.logDirect('Click to return to the waypoints list')
        } else if (action === Action.DELETE) {
          ForWaypoints.waypoints(this.baritone).removeWaypoint(waypoint)
          this.pushDeleted(waypoint)
          this.logDirect('That waypoint has successfully been deleted, click to restore it')
        } else if (action === Action.GOAL) {
          const goal: Goal = new GoalBlock(waypoint.getLocation())
          this.baritone.getCustomGoalProcess().setGoal(goal)
          this.logDirect(`Goal: ${goal.toString()}`)
        } else if (action === Action.GOTO) {
          const goal: Goal = new GoalBlock(waypoint.getLocation())
          this.baritone.getCustomGoalProcess().setGoalAndPath(goal)
          this.logDirect(`Going to: ${goal.toString()}`)
        }
      }
    }
  }

  tabComplete (_label: string, args: IArgConsumer): string[] {
    if (args.hasAny()) {
      if (args.hasExactlyOne()) {
        return new TabCompleteHelper()
          .append(Action.getAllNames())
          .sortAlphabetically()
          .filterPrefix(args.getString())
          .stream()
      } else {
        const action = Action.getByName(args.getString())
        if (args.hasExactlyOne()) {
          if (action === Action.LIST || action === Action.SAVE || action === Action.CLEAR) {
            return new TabCompleteHelper()
              .append(WaypointTagClass.getAllNames())
              .sortAlphabetically()
              .filterPrefix(args.getString())
              .stream()
          } else if (action === Action.RESTORE) {
            return []
          } else {
            return args.tabCompleteDatatype(ForWaypoints.INSTANCE)
          }
        } else if (args.has(3) && action === Action.SAVE) {
          args.get()
          args.get()
          return args.tabCompleteDatatype(RelativeBlockPos.INSTANCE)
        }
      }
    }
    return []
  }

  getShortDesc (): string {
    return 'Manage waypoints'
  }

  getLongDesc (): string[] {
    return [
      'The waypoint command allows you to manage Baritone\'s waypoints.',
      '',
      'Waypoints can be used to mark positions for later. Waypoints are each given a tag and an optional name.',
      '',
      'Note that the info, delete, and goal commands let you specify a waypoint by tag. If there is more than one waypoint with a certain tag, then they will let you select which waypoint you mean.',
      '',
      'Missing arguments for the save command use the USER tag, creating an unnamed waypoint and your current position as defaults.',
      '',
      'Usage:',
      '> wp [l/list] - List all waypoints.',
      '> wp <l/list> <tag> - List all waypoints by tag.',
      '> wp <s/save> - Save an unnamed USER waypoint at your current position',
      '> wp <s/save> [tag] [name] [pos] - Save a waypoint with the specified tag, name and position.',
      '> wp <i/info/show> <tag/name> - Show info on a waypoint by tag or name.',
      '> wp <d/delete> <tag/name> - Delete a waypoint by tag or name.',
      '> wp <restore> <n> - Restore the last n deleted waypoints.',
      '> wp <c/clear> <tag> - Delete all waypoints with the specified tag.',
      '> wp <g/goal> <tag/name> - Set a goal to a waypoint by tag or name.',
      '> wp <goto> <tag/name> - Set a goal to a waypoint by tag or name and start pathing.'
    ]
  }
}
