// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/pathing/calc/IPathingControlManager.java

import type { IBaritoneProcess } from '../../process/IBaritoneProcess'
import type { PathingCommand } from '../../process/PathingCommand'

export interface IPathingControlManager {
  registerProcess(process: IBaritoneProcess): void
  mostRecentInControl(): IBaritoneProcess | null
  mostRecentCommand(): PathingCommand | null
}
