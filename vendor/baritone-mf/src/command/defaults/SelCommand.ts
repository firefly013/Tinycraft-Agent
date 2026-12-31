// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/SelCommand.java
// (SelectionRenderer is client-only and omitted; fill/copy/paste construct and hand schematics to
// BuilderProcess, matching upstream.)

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { IArgConsumer } from '../../api/command/argument/IArgConsumer'
import { ArgType } from '../../api/command/argparser/ArgType'
import { CommandInvalidStateException } from '../../api/command/exception/CommandInvalidStateException'
import { CommandInvalidTypeException } from '../../api/command/exception/CommandInvalidTypeException'
import { TabCompleteHelper } from '../../api/command/helpers/TabCompleteHelper'
import type { ISelection } from '../../api/selection/ISelection'
import type { ISelectionManager } from '../../api/selection/ISelectionManager'
import { BetterBlockPos } from '../../api/utils/BetterBlockPos'
import { BlockPos } from '../../api/utils/BlockPos'
import { Direction } from '../../api/utils/Direction'
import { BlockOptionalMeta } from '../../api/utils/BlockOptionalMeta'
import { BlockOptionalMetaLookup } from '../../api/utils/BlockOptionalMetaLookup'
import { CompositeSchematic } from '../../api/schematic/CompositeSchematic'
import { FillSchematic } from '../../api/schematic/FillSchematic'
import { MaskSchematic } from '../../api/schematic/MaskSchematic'
import { ReplaceSchematic } from '../../api/schematic/ReplaceSchematic'
import { ShellSchematic } from '../../api/schematic/ShellSchematic'
import { StaticSchematic } from '../../api/schematic/StaticSchematic'
import { WallsSchematic } from '../../api/schematic/WallsSchematic'
import { CylinderMask } from '../../api/schematic/mask/shape/CylinderMask'
import { SphereMask } from '../../api/schematic/mask/shape/SphereMask'
import type { ISchematic } from '../../api/schematic/ISchematic'
import { BlockStateInterface } from '../../utils/BlockStateInterface'
import { Blocks } from '../../utils/BlockState'
import type { BlockState } from '../../utils/BlockState'
import { ForAxis } from '../datatypes/ForAxis'
import { ForBlockOptionalMeta } from '../datatypes/ForBlockOptionalMeta'
import { ForDirection } from '../datatypes/ForDirection'
import { RelativeBlockPos } from '../datatypes/RelativeBlockPos'
import { Command } from '../Command'
import { requireBuilderProcess } from './buildFileSupport'

class Action {
  static readonly POS1 = new Action(['pos1', 'p1', '1'])
  static readonly POS2 = new Action(['pos2', 'p2', '2'])
  static readonly CLEAR = new Action(['clear', 'c'])
  static readonly UNDO = new Action(['undo', 'u'])
  static readonly SET = new Action(['set', 'fill', 's', 'f'])
  static readonly WALLS = new Action(['walls', 'w'])
  static readonly SHELL = new Action(['shell', 'shl'])
  static readonly SPHERE = new Action(['sphere', 'sph'])
  static readonly HSPHERE = new Action(['hsphere', 'hsph'])
  static readonly CYLINDER = new Action(['cylinder', 'cyl'])
  static readonly HCYLINDER = new Action(['hcylinder', 'hcyl'])
  static readonly CLEARAREA = new Action(['cleararea', 'ca'])
  static readonly REPLACE = new Action(['replace', 'r'])
  static readonly EXPAND = new Action(['expand', 'ex'])
  static readonly COPY = new Action(['copy', 'cp'])
  static readonly PASTE = new Action(['paste', 'p'])
  static readonly CONTRACT = new Action(['contract', 'ct'])
  static readonly SHIFT = new Action(['shift', 'sh'])

  private static readonly VALUES: readonly Action[] = [
    Action.POS1,
    Action.POS2,
    Action.CLEAR,
    Action.UNDO,
    Action.SET,
    Action.WALLS,
    Action.SHELL,
    Action.SPHERE,
    Action.HSPHERE,
    Action.CYLINDER,
    Action.HCYLINDER,
    Action.CLEARAREA,
    Action.REPLACE,
    Action.EXPAND,
    Action.COPY,
    Action.PASTE,
    Action.CONTRACT,
    Action.SHIFT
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

  isFillAction (): boolean {
    return this === Action.SET ||
      this === Action.WALLS ||
      this === Action.SHELL ||
      this === Action.SPHERE ||
      this === Action.HSPHERE ||
      this === Action.CYLINDER ||
      this === Action.HCYLINDER ||
      this === Action.CLEARAREA ||
      this === Action.REPLACE
  }
}

class TransformTarget {
  static readonly ALL = new TransformTarget(selections => selections, ['all', 'a'])
  static readonly NEWEST = new TransformTarget(
    selections => [selections[selections.length - 1]!],
    ['newest', 'n']
  )
  static readonly OLDEST = new TransformTarget(
    selections => [selections[0]!],
    ['oldest', 'o']
  )

  private static readonly VALUES: readonly TransformTarget[] = [
    TransformTarget.ALL,
    TransformTarget.NEWEST,
    TransformTarget.OLDEST
  ]

  readonly names: readonly string[]
  private readonly transformFn: (selections: ISelection[]) => ISelection[]

  private constructor (transform: (selections: ISelection[]) => ISelection[], names: readonly string[]) {
    this.transformFn = transform
    this.names = names
  }

  transform (selections: ISelection[]): ISelection[] {
    return this.transformFn(selections)
  }

  static getByName (name: string): TransformTarget | null {
    for (const target of TransformTarget.VALUES) {
      for (const alias of target.names) {
        if (alias.toLowerCase() === name.toLowerCase()) {
          return target
        }
      }
    }
    return null
  }

  static getAllNames (): string[] {
    const names = new Set<string>()
    for (const target of TransformTarget.VALUES) {
      for (const alias of target.names) {
        names.add(alias)
      }
    }
    return [...names]
  }
}

export class SelCommand extends Command {
  private readonly manager: ISelectionManager
  private pos1: BetterBlockPos | null = null
  private clipboard: CompositeSchematic | null = null
  private clipboardOffset: BlockPos | null = null

  constructor (baritone: IBaritoneCommandHost) {
    super(baritone, 'sel', 'selection', 's')
    this.manager = baritone.getSelectionManager()
  }

  execute (_label: string, args: IArgConsumer): void {
    const action = Action.getByName(args.getString())
    if (action === null) {
      throw new CommandInvalidTypeException(args.consumed(), 'an action')
    }
    if (action === Action.POS1 || action === Action.POS2) {
      if (action === Action.POS2 && this.pos1 === null) {
        throw new CommandInvalidStateException('Set pos1 first before using pos2')
      }
      const playerPos = this.ctx.viewerPos()
      const pos = args.hasAny()
        ? args.getDatatypePost(RelativeBlockPos.INSTANCE, playerPos)
        : playerPos
      args.requireMax(0)
      if (action === Action.POS1) {
        this.pos1 = pos
        this.logDirect('Position 1 has been set')
      } else {
        this.manager.addSelection(this.pos1!, pos)
        this.pos1 = null
        this.logDirect('Selection added')
      }
    } else if (action === Action.CLEAR) {
      args.requireMax(0)
      this.pos1 = null
      this.logDirect(`Removed ${this.manager.removeAllSelections().length} selections`)
    } else if (action === Action.UNDO) {
      args.requireMax(0)
      if (this.pos1 !== null) {
        this.pos1 = null
        this.logDirect('Undid pos1')
      } else {
        const selections = this.manager.getSelections()
        if (selections.length < 1) {
          throw new CommandInvalidStateException('Nothing to undo!')
        }
        this.pos1 = this.manager.removeSelection(selections[selections.length - 1]!).pos1()
        this.logDirect('Undid pos2')
      }
    } else if (action.isFillAction()) {
      let type: BlockOptionalMeta = action === Action.CLEARAREA
        ? new BlockOptionalMeta(Blocks.AIR)
        : args.getDatatypeFor(ForBlockOptionalMeta.INSTANCE)
      let replaces: BlockOptionalMetaLookup | null = null
      let alignment: Direction.Axis = Direction.Axis.Y
      if (action === Action.REPLACE) {
        args.requireMin(1)
        const replacesList: BlockOptionalMeta[] = [type]
        while (args.has(2)) {
          replacesList.push(args.getDatatypeFor(ForBlockOptionalMeta.INSTANCE))
        }
        type = args.getDatatypeFor(ForBlockOptionalMeta.INSTANCE)
        replaces = new BlockOptionalMetaLookup(replacesList)
      } else if (action === Action.CYLINDER || action === Action.HCYLINDER) {
        args.requireMax(1)
        alignment = args.hasAny() ? args.getDatatypeFor(ForAxis.INSTANCE) : Direction.Axis.Y
      } else {
        args.requireMax(0)
      }
      const selections = this.manager.getSelections()
      if (selections.length === 0) {
        throw new CommandInvalidStateException('No selections')
      }
      let origin = selections[0]!.min()
      const composite = new CompositeSchematic(0, 0, 0)
      for (const selection of selections) {
        const min = selection.min()
        origin = new BetterBlockPos(
          Math.min(origin.x, min.x),
          Math.min(origin.y, min.y),
          Math.min(origin.z, min.z)
        )
      }
      for (const selection of selections) {
        const size = selection.size()
        const min = selection.min()
        const create = (fill: ISchematic): ISchematic => {
          const w = fill.widthX()
          const h = fill.heightY()
          const l = fill.lengthZ()
          switch (action) {
            case Action.WALLS:
              return new WallsSchematic(fill)
            case Action.SHELL:
              return new ShellSchematic(fill)
            case Action.REPLACE:
              return new ReplaceSchematic(fill, replaces!)
            case Action.SPHERE:
              return MaskSchematic.create(fill, new SphereMask(w, h, l, true).compute())
            case Action.HSPHERE:
              return MaskSchematic.create(fill, new SphereMask(w, h, l, false).compute())
            case Action.CYLINDER:
              return MaskSchematic.create(fill, new CylinderMask(w, h, l, true, alignment).compute())
            case Action.HCYLINDER:
              return MaskSchematic.create(fill, new CylinderMask(w, h, l, false, alignment).compute())
            default:
              // Silent fail
              return fill
          }
        }
        const schematic = create(new FillSchematic(size.getX(), size.getY(), size.getZ(), type))
        composite.put(schematic, min.x - origin.x, min.y - origin.y, min.z - origin.z)
      }
      requireBuilderProcess(this.baritone).build('Fill', composite, origin)
      this.logDirect('Filling now')
    } else if (action === Action.COPY) {
      const playerPos = this.ctx.viewerPos()
      const pos = args.hasAny()
        ? args.getDatatypePost(RelativeBlockPos.INSTANCE, playerPos)
        : playerPos
      args.requireMax(0)
      const selections = this.manager.getSelections()
      if (selections.length < 1) {
        throw new CommandInvalidStateException('No selections')
      }
      const bsi = new BlockStateInterface(this.ctx.world(), this.ctx.worldData(), {
        useTheRealWorld: !this.baritone.settings().pathThroughCachedOnly.value,
        worldBorder: this.ctx.world().getWorldBorder?.()
      })
      let origin = selections[0]!.min()
      const composite = new CompositeSchematic(0, 0, 0)
      for (const selection of selections) {
        const min = selection.min()
        origin = new BetterBlockPos(
          Math.min(origin.x, min.x),
          Math.min(origin.y, min.y),
          Math.min(origin.z, min.z)
        )
      }
      for (const selection of selections) {
        const size = selection.size()
        const min = selection.min()
        const blockstates: BlockState[][][] = new Array(size.getX())
        for (let x = 0; x < size.getX(); x++) {
          blockstates[x] = new Array(size.getZ())
          for (let z = 0; z < size.getZ(); z++) {
            blockstates[x]![z] = new Array<BlockState>(size.getY())
            for (let y = 0; y < size.getY(); y++) {
              blockstates[x]![z]![y] = bsi.get0(min.x + x, min.y + y, min.z + z)
            }
          }
        }
        const schematic = new StaticSchematic(blockstates)
        composite.put(schematic, min.x - origin.x, min.y - origin.y, min.z - origin.z)
      }
      this.clipboard = composite
      this.clipboardOffset = origin.subtract(pos)
      this.logDirect('Selection copied')
    } else if (action === Action.PASTE) {
      const playerPos = this.ctx.viewerPos()
      const pos = args.hasAny()
        ? args.getDatatypePost(RelativeBlockPos.INSTANCE, playerPos)
        : playerPos
      args.requireMax(0)
      if (this.clipboard === null) {
        throw new CommandInvalidStateException('You need to copy a selection first')
      }
      requireBuilderProcess(this.baritone).build(
        'Paste',
        this.clipboard,
        pos.offset(this.clipboardOffset!)
      )
      this.logDirect('Building now')
    } else if (action === Action.EXPAND || action === Action.CONTRACT || action === Action.SHIFT) {
      args.requireExactly(3)
      const transformTarget = TransformTarget.getByName(args.getString())
      if (transformTarget === null) {
        throw new CommandInvalidStateException('Invalid transform type')
      }
      const direction: Direction = args.getDatatypeFor(ForDirection.INSTANCE)
      const blocks = args.getAs(ArgType.Integer)
      let selections = this.manager.getSelections()
      if (selections.length < 1) {
        throw new CommandInvalidStateException('No selections found')
      }
      selections = transformTarget.transform(selections)
      for (const selection of selections) {
        if (action === Action.EXPAND) {
          this.manager.expand(selection, direction, blocks)
        } else if (action === Action.CONTRACT) {
          this.manager.contract(selection, direction, blocks)
        } else {
          this.manager.shift(selection, direction, blocks)
        }
      }
      this.logDirect(`Transformed ${selections.length} selections`)
    }
  }

  tabComplete (_label: string, args: IArgConsumer): string[] {
    if (args.hasExactlyOne()) {
      return new TabCompleteHelper()
        .append(Action.getAllNames())
        .filterPrefix(args.getString())
        .sortAlphabetically()
        .stream()
    } else {
      const action = Action.getByName(args.getString())
      if (action !== null) {
        if (action === Action.POS1 || action === Action.POS2) {
          if (args.hasAtMost(3)) {
            return args.tabCompleteDatatype(RelativeBlockPos.INSTANCE)
          }
        } else if (action.isFillAction()) {
          if (args.hasExactlyOne() || action === Action.REPLACE) {
            while (args.has(2)) {
              args.get()
            }
            return args.tabCompleteDatatype(ForBlockOptionalMeta.INSTANCE)
          } else if (args.hasExactly(2) && (action === Action.CYLINDER || action === Action.HCYLINDER)) {
            args.get()
            return args.tabCompleteDatatype(ForAxis.INSTANCE)
          }
        } else if (action === Action.EXPAND || action === Action.CONTRACT || action === Action.SHIFT) {
          if (args.hasExactlyOne()) {
            return new TabCompleteHelper()
              .append(TransformTarget.getAllNames())
              .filterPrefix(args.getString())
              .sortAlphabetically()
              .stream()
          } else {
            const target = TransformTarget.getByName(args.getString())
            if (target !== null && args.hasExactlyOne()) {
              return args.tabCompleteDatatype(ForDirection.INSTANCE)
            }
          }
        }
      }
    }
    return []
  }

  getShortDesc (): string {
    return 'WorldEdit-like commands'
  }

  getLongDesc (): string[] {
    return [
      'The sel command allows you to manipulate Baritone\'s selections, similarly to WorldEdit.',
      '',
      'Using these selections, you can clear areas, fill them with blocks, or something else.',
      '',
      'The expand/contract/shift commands use a kind of selector to choose which selections to target. Supported ones are a/all, n/newest, and o/oldest.',
      '',
      'Usage:',
      '> sel pos1/p1/1 - Set position 1 to your current position.',
      '> sel pos1/p1/1 <x> <y> <z> - Set position 1 to a relative position.',
      '> sel pos2/p2/2 - Set position 2 to your current position.',
      '> sel pos2/p2/2 <x> <y> <z> - Set position 2 to a relative position.',
      '',
      '> sel clear/c - Clear the selection.',
      '> sel undo/u - Undo the last action (setting positions, creating selections, etc.)',
      '> sel set/fill/s/f [block] - Completely fill all selections with a block.',
      '> sel walls/w [block] - Fill in the walls of the selection with a specified block.',
      '> sel shell/shl [block] - The same as walls, but fills in a ceiling and floor too.',
      '> sel sphere/sph [block] - Fills the selection with a sphere bounded by the sides.',
      '> sel hsphere/hsph [block] - The same as sphere, but hollow.',
      '> sel cylinder/cyl [block] <axis> - Fills the selection with a cylinder bounded by the sides, oriented about the given axis. (default=y)',
      '> sel hcylinder/hcyl [block] <axis> - The same as cylinder, but hollow.',
      '> sel cleararea/ca - Basically \'set air\'.',
      '> sel replace/r <blocks...> <with> - Replaces blocks with another block.',
      '> sel copy/cp <x> <y> <z> - Copy the selected area relative to the specified or your position.',
      '> sel paste/p <x> <y> <z> - Build the copied area relative to the specified or your position.',
      '',
      '> sel expand <target> <direction> <blocks> - Expand the targets.',
      '> sel contract <target> <direction> <blocks> - Contract the targets.',
      '> sel shift <target> <direction> <blocks> - Shift the targets (does not resize).'
    ]
  }
}
