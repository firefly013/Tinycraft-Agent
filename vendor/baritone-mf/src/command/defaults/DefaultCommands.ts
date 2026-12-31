// Ported from Baritone (LGPL-3.0): src/main/java/baritone/command/defaults/DefaultCommands.java
// (subset: commands whose processes/behaviors exist in this port; upstream registration order)

import type { IBaritoneCommandHost } from '../../api/command/IBaritoneCommandHost'
import type { ICommand } from '../../api/command/ICommand'
import { AxisCommand } from './AxisCommand'
import { BlacklistCommand } from './BlacklistCommand'
import { BuildCommand } from './BuildCommand'
import { ClickCommand } from './ClickCommand'
import { ComeCommand } from './ComeCommand'
import { CommandAlias } from './CommandAlias'
import { ElytraCommand } from './ElytraCommand'
import { ETACommand } from './ETACommand'
import { ExecutionControlCommands } from './ExecutionControlCommands'
import { ExploreCommand } from './ExploreCommand'
import { ExploreFilterCommand } from './ExploreFilterCommand'
import { FarmCommand } from './FarmCommand'
import { FindCommand } from './FindCommand'
import { FollowCommand } from './FollowCommand'
import { ForceCancelCommand } from './ForceCancelCommand'
import { GcCommand } from './GcCommand'
import { GoalCommand } from './GoalCommand'
import { GotoCommand } from './GotoCommand'
import { HelpCommand } from './HelpCommand'
import { InvertCommand } from './InvertCommand'
import { LitematicaCommand } from './LitematicaCommand'
import { MineCommand } from './MineCommand'
import { PathCommand } from './PathCommand'
import { PickupCommand } from './PickupCommand'
import { ProcCommand } from './ProcCommand'
import { ReloadAllCommand } from './ReloadAllCommand'
import { RenderCommand } from './RenderCommand'
import { RepackCommand } from './RepackCommand'
import { SaveAllCommand } from './SaveAllCommand'
import { SelCommand } from './SelCommand'
import { SetCommand } from './SetCommand'
import { SurfaceCommand } from './SurfaceCommand'
import { ThisWayCommand } from './ThisWayCommand'
import { TunnelCommand } from './TunnelCommand'
import { VersionCommand } from './VersionCommand'
import { WaypointsCommand } from './WaypointsCommand'

export class DefaultCommands {
  private constructor () {}

  static createAll (baritone: IBaritoneCommandHost): ICommand[] {
    const commands: ICommand[] = [
      new HelpCommand(baritone),
      new SetCommand(baritone),
      new CommandAlias(
        baritone,
        ['modified', 'mod', 'baritone', 'modifiedsettings'],
        'List modified settings',
        'set modified'
      ),
      new CommandAlias(baritone, 'reset', 'Reset all settings or just one', 'set reset'),
      new GoalCommand(baritone),
      new GotoCommand(baritone),
      new PathCommand(baritone),
      new ProcCommand(baritone),
      new ETACommand(baritone),
      new VersionCommand(baritone),
      new RepackCommand(baritone),
      new BuildCommand(baritone),
      // new SchematicaCommand(baritone), // commented out upstream
      new LitematicaCommand(baritone),
      new ComeCommand(baritone),
      new AxisCommand(baritone),
      new ForceCancelCommand(baritone),
      new GcCommand(baritone),
      new InvertCommand(baritone),
      new TunnelCommand(baritone),
      new RenderCommand(baritone),
      new FarmCommand(baritone),
      new FollowCommand(baritone),
      new PickupCommand(baritone),
      new ExploreFilterCommand(baritone),
      new ReloadAllCommand(baritone),
      new SaveAllCommand(baritone),
      new ExploreCommand(baritone),
      new BlacklistCommand(baritone),
      new FindCommand(baritone),
      new MineCommand(baritone),
      new ClickCommand(baritone),
      new SurfaceCommand(baritone),
      new ThisWayCommand(baritone),
      new WaypointsCommand(baritone),
      new CommandAlias(baritone, 'sethome', 'Sets your home waypoint', 'waypoints save home'),
      new CommandAlias(baritone, 'home', 'Path to your home waypoint', 'waypoints goto home'),
      new SelCommand(baritone),
      new ElytraCommand(baritone)
    ]
    const prc = new ExecutionControlCommands(baritone)
    commands.push(prc.pauseCommand, prc.resumeCommand, prc.pausedCommand, prc.cancelCommand)
    return commands
  }
}
